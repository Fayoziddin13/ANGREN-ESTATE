type Table = Record<string, any>[];
export const db: { tables: Record<string, Table>; fail: Set<string>; writes: string[] } = { tables: {}, fail: new Set(), writes: [] };

/** In-memory Supabase: the few PostgREST calls the admin libraries make, over plain arrays (pages of at most 1000 rows). */
export function from(table: string) {
  const rows = () => (db.tables[table] ||= []);
  const filters: ((r: any) => boolean)[] = [];
  let mode: "select" | "insert" | "update" = "select";
  let payload: any;
  let range: [number, number] = [0, 999];
  let order: { col: string; asc: boolean } | null = null;
  const cond = (text: string): ((r: any) => boolean) => {
    const [, col, op, val] = text.match(/^(\w+)\.(gte|in)\.(.*)$/)!;
    return op === "gte" ? (r) => r[col] >= val : (r) => val.slice(1, -1).split(",").includes(r[col]);
  };
  const run = async () => {
    await new Promise((r) => setTimeout(r, 0));
    if (db.fail.has(table)) return { data: null, error: { message: "boom" } };
    if (mode === "insert") {
      if (payload.key && rows().some((r) => r.key === payload.key)) return { data: null, error: { code: "23505", message: "duplicate" } };
      rows().push(structuredClone(payload));
      db.writes.push(`${table}:${payload.key ?? payload.id}`);
      return { data: [payload], error: null };
    }
    const hit = rows().filter((r) => filters.every((f) => f(r)));
    if (mode === "update") {
      hit.forEach((r) => Object.assign(r, structuredClone(payload)));
      hit.forEach((r) => db.writes.push(`${table}:${r.key ?? r.id}`));
      return { data: structuredClone(hit), error: null };
    }
    if (order) hit.sort((a, b) => (a[order!.col] < b[order!.col] ? -1 : 1) * (order!.asc ? 1 : -1));
    return { data: structuredClone(hit.slice(range[0], Math.min(range[1], range[0] + 999) + 1)), error: null };
  };
  const q: any = {
    select: () => q,
    insert: (v: any) => ((mode = "insert"), (payload = v), q),
    update: (v: any) => ((mode = "update"), (payload = v), q),
    eq: (c: string, v: any) => (filters.push((r) => r[c] === v), q),
    gte: (c: string, v: any) => (filters.push((r) => r[c] >= v), q),
    in: (c: string, v: any[]) => (filters.push((r) => v.includes(r[c])), q),
    like: (c: string, v: string) => (filters.push((r) => String(r[c]).startsWith(v.replace("%", ""))), q),
    or: (text: string) => {
      const parts = text.split(/,(?=\w+\.(?:gte|in)\.)/).map(cond);
      filters.push((r) => parts.some((p) => p(r)));
      return q;
    },
    order: (col: string, o?: { ascending?: boolean }) => ((order ||= { col, asc: o?.ascending !== false }), q),
    range: (a: number, b: number) => ((range = [a, b]), q),
    limit: (n: number) => ((range = [0, n - 1]), q),
    maybeSingle: async () => {
      const { data, error } = await run();
      return { data: data?.[0] ?? null, error };
    },
    then: (ok: any, bad: any) => run().then(ok, bad),
  };
  return q;
}
