import { describe, it, expect } from "vitest";
import {
  AppSettingConflictError,
  mutateAppSetting,
  nextUpdatedAt,
  type AppSettingsClient,
} from "@/lib/appSettingsCas";

type Row = { key: string; value: unknown; updated_at: string };

/**
 * In-memory stand-in for `supabaseAdmin.from("app_settings")` with the same
 * semantics the helper relies on: a filtered UPDATE only touches rows that still
 * match every `eq`, an INSERT of an existing key fails with 23505. Every call
 * yields to the event loop, so concurrent callers really interleave.
 */
function fakeClient(initial: Row[] = [], hooks: { beforeUpdate?: () => void } = {}) {
  const rows = new Map<string, Row>(initial.map((r) => [r.key, { ...r }]));
  const stats = { reads: 0, updates: 0, conflicts: 0 };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  const client: AppSettingsClient = {
    from() {
      return {
        select() {
          const filters: Record<string, unknown> = {};
          const q = {
            eq(col: string, val: unknown) {
              filters[col] = val;
              return q;
            },
            async maybeSingle() {
              await tick();
              stats.reads++;
              const row = rows.get(String(filters.key));
              return { data: row ? { value: structuredClone(row.value), updated_at: row.updated_at } : null, error: null };
            },
          };
          return q;
        },
        insert(payload: Row) {
          return {
            async select() {
              await tick();
              if (rows.has(payload.key)) return { data: null, error: { code: "23505", message: "duplicate key" } };
              rows.set(payload.key, { ...payload, value: structuredClone(payload.value) });
              return { data: [{ key: payload.key }], error: null };
            },
          };
        },
        update(patch: { value: unknown; updated_at: string }) {
          const filters: Record<string, unknown> = {};
          const q = {
            eq(col: string, val: unknown) {
              filters[col] = val;
              return q;
            },
            async select() {
              await tick();
              hooks.beforeUpdate?.();
              stats.updates++;
              const row = rows.get(String(filters.key));
              if (!row || row.updated_at !== filters.updated_at) {
                stats.conflicts++;
                return { data: [], error: null };
              }
              rows.set(row.key, { key: row.key, value: structuredClone(patch.value), updated_at: patch.updated_at });
              return { data: [{ key: row.key }], error: null };
            },
          };
          return q;
        },
      };
    },
  };
  return { client, rows, stats };
}

describe("app_settings compare-and-swap (mutateAppSetting)", () => {
  it("creates the row when it does not exist", async () => {
    const { client, rows } = fakeClient();
    const res = await mutateAppSetting<string[]>(client, "k", (cur) => [...(cur || []), "a"]);
    expect(res).toEqual({ value: ["a"], written: true });
    expect(rows.get("k")?.value).toEqual(["a"]);
  });

  it("leaves the row untouched when the mutator returns undefined", async () => {
    const { client, rows, stats } = fakeClient([{ key: "k", value: ["x"], updated_at: "2026-12-01T00:00:00.000Z" }]);
    const res = await mutateAppSetting<string[]>(client, "k", () => undefined);
    expect(res).toEqual({ value: ["x"], written: false });
    expect(stats.updates).toBe(0);
    expect(rows.get("k")?.updated_at).toBe("2026-12-01T00:00:00.000Z");
  });

  it("concurrent writers to one document never lose each other's updates", async () => {
    // Before the fix every writer did read -> modify -> upsert, so N parallel
    // registrations kept only the last one.
    const { client, rows, stats } = fakeClient([{ key: "telegram_users_registry", value: [], updated_at: "2026-12-01T00:00:00.000Z" }]);
    const ids = Array.from({ length: 6 }, (_, i) => 1000 + i);
    await Promise.all(
      ids.map((id) =>
        mutateAppSetting<Array<{ telegram_user_id: number }>>(client, "telegram_users_registry", (cur) => [
          ...(cur || []),
          { telegram_user_id: id },
        ], { maxAttempts: 20 })
      )
    );
    const stored = (rows.get("telegram_users_registry")?.value as Array<{ telegram_user_id: number }>).map((u) => u.telegram_user_id);
    expect(stored.sort()).toEqual(ids);
    expect(stats.conflicts).toBeGreaterThan(0); // the race really happened and was retried
  });

  it("two parallel first inserts both land (unique-key conflict is retried as an update)", async () => {
    const { client, rows } = fakeClient();
    await Promise.all([
      mutateAppSetting<Record<string, string[]>>(client, "fav", (cur) => ({ ...(cur || {}), tg_1: ["p1"] })),
      mutateAppSetting<Record<string, string[]>>(client, "fav", (cur) => ({ ...(cur || {}), tg_2: ["p2"] })),
    ]);
    expect(rows.get("fav")?.value).toEqual({ tg_1: ["p1"], tg_2: ["p2"] });
  });

  it("re-applies the change on fresh data when another writer slipped in", async () => {
    let interfered = false;
    const state = fakeClient([{ key: "k", value: { blocked: false, phone: null }, updated_at: "2026-12-01T00:00:00.000Z" }], {
      beforeUpdate() {
        if (interfered) return;
        interfered = true;
        // An admin block lands between our read and our write.
        const row = state.rows.get("k")!;
        state.rows.set("k", { key: "k", value: { ...(row.value as object), blocked: true }, updated_at: "2026-12-01T00:00:01.000Z" });
      },
    });
    await mutateAppSetting<{ blocked: boolean; phone: string | null }>(state.client, "k", (cur) => ({
      ...(cur as { blocked: boolean; phone: string | null }),
      phone: "+998901234567",
    }));
    expect(state.rows.get("k")?.value).toEqual({ blocked: true, phone: "+998901234567" });
  });

  it("gives up with a clear error instead of overwriting when contention never ends", async () => {
    let n = 0;
    const state = fakeClient([{ key: "k", value: 0, updated_at: "2026-12-01T00:00:00.000Z" }], {
      beforeUpdate() {
        n++;
        state.rows.set("k", { key: "k", value: -1, updated_at: new Date(Date.UTC(2026, 11, 2, 0, 0, n)).toISOString() });
      },
    });
    await expect(mutateAppSetting<number>(state.client, "k", (cur) => (cur as number) + 1, { maxAttempts: 3 })).rejects.toBeInstanceOf(
      AppSettingConflictError
    );
    expect(state.rows.get("k")?.value).toBe(-1);
  });

  it("the new stamp is always later than the one read, even within the same millisecond", () => {
    const now = Date.parse("2026-12-04T10:00:00.000Z");
    expect(nextUpdatedAt("2026-12-04T10:00:00.000Z", now)).toBe("2026-12-04T10:00:00.001Z");
    expect(nextUpdatedAt("2026-12-04 10:00:00.0005+00", now)).toBe("2026-12-04T10:00:00.001Z");
    expect(nextUpdatedAt("2026-12-04T09:00:00.000Z", now)).toBe("2026-12-04T10:00:00.000Z");
    expect(nextUpdatedAt(null, now)).toBe("2026-12-04T10:00:00.000Z");
  });
});
