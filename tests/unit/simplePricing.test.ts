import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import { previewTotal, validateStickerCodes } from "@/lib/monetization/simplePricing";
import { MonetizationError } from "@/lib/monetization/errors";

const STICKERS = [
  { code: "top", price_uzs: 5000 },
  { code: "arzon", price_uzs: 5000 },
  { code: "srochno_sotiladi", price_uzs: 5000 },
  { code: "vygodno", price_uzs: 5000 },
];

describe("simple pricing — input from the browser", () => {
  it("accepts only a list of sticker codes", () => {
    expect(validateStickerCodes(undefined)).toEqual([]);
    expect(validateStickerCodes(["top", "vygodno"])).toEqual(["top", "vygodno"]);
    expect(() => validateStickerCodes("top")).toThrow(MonetizationError);
    expect(() => validateStickerCodes([{ code: "top", price_uzs: 1 }])).toThrow(MonetizationError);
    expect(() => validateStickerCodes(["TOP; drop table"])).toThrow(MonetizationError);
    expect(() => validateStickerCodes(["top", "top"])).toThrow(/duplicate_sticker/);
    expect(() => validateStickerCodes(Array.from({ length: 21 }, (_, i) => `s${i}x`))).toThrow(MonetizationError);
  });

  it("display total = base + one-off sticker prices (scenarios A–F)", () => {
    expect(previewTotal(0, STICKERS, [])).toBe(0); // A
    expect(previewTotal(0, STICKERS, ["top"])).toBe(5000); // B
    expect(previewTotal(0, STICKERS, ["top", "arzon", "srochno_sotiladi", "vygodno"])).toBe(20000); // C
    expect(previewTotal(20000, STICKERS, [])).toBe(20000); // D
    expect(previewTotal(20000, STICKERS, ["vygodno"])).toBe(25000); // E
    expect(previewTotal(20000, STICKERS, ["top", "arzon", "srochno_sotiladi", "vygodno"])).toBe(40000); // F
  });
});

describe("simple pricing — migration invariants", () => {
  const sql = fs
    .readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261205120000_simple_listing_pricing.sql"), "utf8")
    .replace(/\r\n/g, "\n");

  it("is additive and keeps every function service_role-only", () => {
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bSECURITY\s+DEFINER\b/i);
    const fns = (sql.match(/CREATE OR REPLACE FUNCTION/g) || []).length;
    expect((sql.match(/SET search_path = ''/g) || []).length).toBe(fns);
    // every function except the trigger is executable by service_role only
    expect((sql.match(/TO service_role;/g) || []).length).toBeGreaterThanOrEqual(fns - 1);
    // catalogs cannot be deleted through the API role (deactivate only, history kept)
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE ON public.sticker_types TO service_role;");
  });

  it("seeds the approved prices and the four stickers", () => {
    expect(sql).toMatch(/'first_listing'[^\n]*, 0, true/);
    expect(sql).toMatch(/'next_listing'[^\n]*20000, true/);
    for (const code of ["top", "arzon", "srochno_sotiladi", "vygodno"]) {
      expect(sql).toMatch(new RegExp(`\\('${code}',[^\\n]*5000, true`));
    }
  });

  it("hardening: no catalog deletes, immutable order snapshots, boolean free_first", () => {
    const h = fs
      .readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261205130000_simple_pricing_hardening.sql"), "utf8")
      .replace(/\r\n/g, "\n");
    expect(h).toContain("REVOKE DELETE, TRUNCATE ON public.sticker_types, public.listing_tariffs, public.listing_stickers FROM service_role;");
    for (const t of ["trg_payment_orders_immutable", "trg_payment_order_items_immutable", "trg_listing_submissions_price_immutable"]) {
      expect(h).toContain(`CREATE TRIGGER ${t}`);
    }
    expect(h).toContain("RAISE EXCEPTION 'MON:snapshot_immutable'");
    expect(h).toContain("'free_first', coalesce(v_reason = 'first_listing', false),");
    expect(h).not.toMatch(/\bSECURITY\s+DEFINER\b/i);
    expect(h).not.toMatch(/\b(DROP\s+TABLE|TRUNCATE\s+public|DELETE\s+FROM)\b/i);
  });

  it("decision 2026-12-05: a rejected or cancelled application gives the free right back", () => {
    const trg = sql.slice(sql.indexOf("FUNCTION public.trg_listing_submission_stickers"), sql.indexOf("DROP TRIGGER IF EXISTS trg_listing_submission_stickers"));
    expect(trg).toContain("ELSIF NEW.moderation_status IN ('REJECTED', 'CANCELLED_BY_USER') THEN");
    expect(trg).toContain("SET state = 'released', settled_at = now()");
    // consumed only when the listing is approved
    expect(trg.indexOf("'APPROVED'")).toBeLessThan(trg.indexOf("'released'"));
  });

  it("decision 2026-12-06: no 30-day cap on free applications, everything else unchanged", () => {
    const read = (f: string) =>
      fs.readFileSync(path.resolve(__dirname, `../../supabase/migrations/${f}`), "utf8").replace(/\r\n/g, "\n");
    const fnOf = (s: string) => s.slice(s.indexOf("CREATE OR REPLACE FUNCTION public.mon_price_listing"));
    const prev = fnOf(read("20261205130000_simple_pricing_hardening.sql"));
    const next = fnOf(read("20261206120000_free_listing_no_30day_cap.sql"));
    expect(next).not.toMatch(/free_submissions_per_30_days|v_per30|v_recent|interval '30 days'/);
    expect(next).toContain("IF v_live < v_limit AND NOT v_conflict THEN");
    expect(next).toContain("SET search_path = ''");
    expect(next).toContain("GRANT EXECUTE ON FUNCTION public.mon_price_listing(UUID, TEXT, TEXT[], BOOLEAN) TO service_role;");
    expect(next).not.toMatch(/\b(SECURITY\s+DEFINER|DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i);
    // the only difference from the hardening version is the removed cap
    const strip = (s: string) =>
      s
        .split("\n")
        .filter((l) => !/^\s+v_(per30|recent)\s+INTEGER|interval '30 days'/.test(l))
        .join("\n")
        .replace("SELECT count(*) FILTER (WHERE c.state IN ('reserved', 'consumed')),\n", "SELECT count(*) FILTER (WHERE c.state IN ('reserved', 'consumed'))\n")
        .replace("INTO v_live, v_recent", "INTO v_live")
        .replace("IF v_live < v_limit AND v_recent < v_per30 AND NOT v_conflict THEN", "IF v_live < v_limit AND NOT v_conflict THEN");
    expect(next).toBe(strip(prev));
  });

  it("locks the account for the free right and never prices from client input", () => {
    const submit = sql.slice(sql.indexOf("FUNCTION public.mon_submit_listing_simple"), sql.indexOf("FUNCTION public.mon_ensure_listing_order"));
    expect(submit).toContain("FROM public.customer_accounts WHERE id = p_account_id FOR UPDATE");
    expect(submit).toContain("public.mon_price_listing(p_account_id, p_contact_phone, p_sticker_codes, true)");
    expect(submit).toContain("IF v_total > 0 THEN\n    v_order := public.mon_create_listing_order(v_sub.id);");
    const order = sql.slice(sql.indexOf("FUNCTION public.mon_create_listing_order"), sql.indexOf("FUNCTION public.mon_submit_listing_simple"));
    expect(order).toContain("RAISE EXCEPTION 'MON:payments_closed'");
    expect(order).toContain("payment_snapshot");
  });
});
