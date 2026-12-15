import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db, from } from "../helpers/fakeSupabase";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf-8");
const audits: any[] = [];
let session: any = { username: "boss", role: "admin" };
vi.mock("@/lib/supabaseServer", () => ({
  isSupabaseConfigured: true,
  supabaseAdmin: {
    from: (t: string) => from(t),
    rpc: async (fn: string, args: any) => {
      if (fn === "mon_audit") audits.push(args);
      return { data: null, error: null };
    },
  },
}));
vi.mock("@/lib/admin-auth", () => ({ getAdminSessionServer: async () => session }));

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const order = (n: number, status: string) => ({
  id: id(n), status, account_id: id(9), submission_id: null, promo_code_id: null, service: "listing", plan_snapshot: {},
  base_amount_uzs: 1000, discount_uzs: 0, final_amount_uzs: 1000, created_at: `2026-12-0${n}T10:00:00Z`,
});
const call = async (method: "GET" | "POST" | "DELETE", path: string, body: unknown = {}) => {
  const route = await import("@/app/api/admin/monetization/[...path]/route");
  const u = new URL(`http://localhost/${path}`);
  const req = { nextUrl: u, headers: new Headers(), json: async () => body } as any;
  const res = await route[method](req, { params: { path: u.pathname.slice(1).split("/") } });
  return { status: res.status, json: await res.json() };
};
const list = async (filter = "all") => (await call("GET", `checks?filter=${filter}`)).json.data;
const ids = (d: any) => d.rows.map((r: any) => r.id);

describe("deleting checks in «Чек» (owner request 2026-12-16)", () => {
  beforeEach(() => {
    session = { username: "boss", role: "admin" };
    audits.length = 0;
    db.fail = new Set();
    db.writes = [];
    db.tables = {
      payment_orders: [order(1, "PAID"), order(2, "REJECTED"), order(3, "UNDER_REVIEW"), order(4, "PAID")],
      refunds: [{ id: "r", order_id: id(4), status: "MANUAL_REQUIRED" }],
      payment_receipts: [{ order_id: id(2), created_at: "2026-12-02T10:00:00Z" }],
      listing_submissions: [{ id: id(5), account_id: id(9), billing: "free", payload: {}, created_at: "2026-12-05T10:00:00Z" }],
    };
  });

  it("the check leaves every list and count, the payment record stays", async () => {
    expect((await call("DELETE", `checks/${id(2)}`, { kind: "order" })).status).toBe(200);
    const all = await list();
    expect(ids(all)).toEqual([id(5), id(4), id(3), id(1)]);
    expect(all.counts).toMatchObject({ all: 4, free: 1, PAID: 2, deleted: 1 });
    expect(all.counts.REJECTED).toBeUndefined();
    expect(ids(await list("REJECTED"))).toEqual([]);
    expect(ids(await list("deleted"))).toEqual([id(2)]);
    expect(db.tables.payment_orders).toHaveLength(4);
    expect(db.tables.payment_receipts).toHaveLength(1);
    expect(audits).toMatchObject([{ p_action: "check.deleted", p_actor_id: "boss", p_entity_id: id(2) }]);
  });

  it("restoring brings it back", async () => {
    await call("DELETE", `checks/${id(5)}`, { kind: "free" });
    expect(ids(await list("free"))).toEqual([]);
    expect(ids(await list("deleted"))).toEqual([id(5)]);
    expect((await call("POST", `checks/${id(5)}/restore`, { kind: "free" })).status).toBe(200);
    expect(ids(await list("free"))).toEqual([id(5)]);
    expect((await call("POST", `checks/${id(5)}/restore`, { kind: "free" })).status).toBe(404);
  });

  it("a check that waits for a decision or a refund cannot be deleted", async () => {
    expect(await call("DELETE", `checks/${id(3)}`, { kind: "order" })).toMatchObject({ status: 409, json: { error: "check_undecided" } });
    expect(await call("DELETE", `checks/${id(4)}`, { kind: "order" })).toMatchObject({ status: 409, json: { error: "check_refund_open" } });
    expect((await call("DELETE", `checks/${id(8)}`, { kind: "order" })).status).toBe(404);
    expect(db.writes).toEqual([]);
  });

  it("a new receipt for a deleted check makes it visible again", async () => {
    await call("DELETE", `checks/${id(2)}`, { kind: "order" });
    db.tables.payment_orders[1].status = "RECEIPT_SUBMITTED";
    expect(ids(await list())).toContain(id(2));
    expect(ids(await list("RECEIPT_SUBMITTED"))).toEqual([id(2)]);
    expect((await list()).counts.deleted).toBe(0);
  });

  it("counts stay exact above 1000 rows", async () => {
    db.tables.listing_submissions = Array.from({ length: 1003 }, (_, i) => ({ id: `s${String(i).padStart(5, "0")}`, account_id: id(9), billing: "free", payload: {}, created_at: "2026-12-05T10:00:00Z" }));
    expect((await list("free")).counts.free).toBe(1003);
  });

  it("without an admin session nothing is deleted", async () => {
    session = null;
    expect((await call("DELETE", `checks/${id(1)}`, { kind: "order" })).status).toBe(401);
    expect(db.writes).toEqual([]);
  });
});

describe("realtor card buttons stay inside the card (owner screenshot 2026-12-16)", () => {
  it("the buttons have their own row and wrap", () => {
    expect(read("src/app/admin/realtors/page.tsx")).toContain('grid grid-cols-2 gap-1.5 2xl:flex 2xl:flex-wrap" data-testid="realtor-actions"');
  });
});
