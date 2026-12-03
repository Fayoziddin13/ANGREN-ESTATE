import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "path";
import { pathToFileURL } from "url";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";

type ConfigFactory = (phase: string) => { headers: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>> };

const configUrl = pathToFileURL(path.resolve(__dirname, "../../next.config.mjs")).href;
const loadConfig = async (): Promise<ConfigFactory> => (await import(/* @vite-ignore */ configUrl)).default;

const PROD_URL = "https://gemozzkmoogjxtdwvepz.supabase.co";
const TEST_URL = "https://lesaumhlzjagrcfvjqqf.supabase.co";
const KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_URL",
  "DATABASE_URL",
  "ALLOW_PRODUCTION_DB_IN_DEV",
  "NODE_ENV",
  "TEST_DATABASE",
  "MOCK_PAYMENTS",
];

describe("next.config.mjs: next dev refuses the production database", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("throws for next dev when the Supabase URL is production", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = PROD_URL;
    const config = await loadConfig();
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).toThrow(/PRODUCTION/);
  });

  it("also catches a production DATABASE_URL", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = TEST_URL;
    process.env.DATABASE_URL = "postgresql://postgres.gemozzkmoogjxtdwvepz:x@pooler.supabase.com:6543/postgres";
    const config = await loadConfig();
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).toThrow(/PRODUCTION/);
  });

  it("allows production in next dev only with the explicit override", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = PROD_URL;
    process.env.ALLOW_PRODUCTION_DB_IN_DEV = "1";
    const config = await loadConfig();
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).not.toThrow();
  });

  it("allows next dev with the test project or with no database", async () => {
    const config = await loadConfig();
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).not.toThrow();
    process.env.NEXT_PUBLIC_SUPABASE_URL = TEST_URL;
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).not.toThrow();
  });

  it("never blocks production builds or the production server (when not in test mode)", async () => {
    const env = process.env as Record<string, string | undefined>;
    env.NODE_ENV = "production";
    env.NEXT_PUBLIC_SUPABASE_URL = PROD_URL;
    const config = await loadConfig();
    expect(() => config(PHASE_PRODUCTION_BUILD)).not.toThrow();
    expect(() => config(PHASE_PRODUCTION_SERVER)).not.toThrow();
  });

  it("always blocks test mode (NODE_ENV=test, TEST_DATABASE=1, MOCK_PAYMENTS=1) on prod, missing/invalid URLs, or mismatches", async () => {
    const env = process.env as Record<string, string | undefined>;
    const config = await loadConfig();

    // Production Project ID is blocked across all phases even with ALLOW_PRODUCTION_DB_IN_DEV=1
    env.NODE_ENV = "test";
    env.NEXT_PUBLIC_SUPABASE_URL = PROD_URL;
    env.ALLOW_PRODUCTION_DB_IN_DEV = "1";
    expect(() => config(PHASE_PRODUCTION_SERVER)).toThrow(/PRODUCTION/);

    env.NODE_ENV = "development";
    env.TEST_DATABASE = "1";
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).toThrow(/PRODUCTION/);

    delete env.TEST_DATABASE;
    env.MOCK_PAYMENTS = "1";
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).toThrow(/PRODUCTION/);

    // Fail-closed when missing, malformed, or non-allowlisted project URL in test mode
    delete env.ALLOW_PRODUCTION_DB_IN_DEV;
    delete env.MOCK_PAYMENTS;
    env.NODE_ENV = "test";
    delete env.NEXT_PUBLIC_SUPABASE_URL;
    expect(() => config(PHASE_PRODUCTION_SERVER)).toThrow(/no allow-listed test/);

    env.NEXT_PUBLIC_SUPABASE_URL = "invalid-url";
    expect(() => config(PHASE_PRODUCTION_SERVER)).toThrow(/no allow-listed test/);

    env.NEXT_PUBLIC_SUPABASE_URL = "https://otherproject12345.supabase.co";
    expect(() => config(PHASE_PRODUCTION_SERVER)).toThrow(/no allow-listed test/);

    // SUPABASE_URL mismatch & invalid DATABASE_URL rejected in test mode
    env.NEXT_PUBLIC_SUPABASE_URL = TEST_URL;
    env.SUPABASE_URL = "https://otherproject12345.supabase.co";
    expect(() => config(PHASE_PRODUCTION_SERVER)).toThrow(/mismatches/);

    delete env.SUPABASE_URL;
    env.DATABASE_URL = "postgresql://postgres.otherproject12345:x@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres";
    expect(() => config(PHASE_PRODUCTION_SERVER)).toThrow(/DATABASE_URL/);

    // Valid test configuration (including empty override SUPABASE_URL="" & DATABASE_URL="") passes
    env.SUPABASE_URL = "";
    env.DATABASE_URL = "";
    expect(() => config(PHASE_PRODUCTION_SERVER)).not.toThrow();

    // Development mode also catches SUPABASE_URL mismatch
    env.NODE_ENV = "development";
    env.SUPABASE_URL = "https://otherproject12345.supabase.co";
    expect(() => config(PHASE_DEVELOPMENT_SERVER)).toThrow(/mismatches/);
  });

  it("keeps the production CSP Supabase hosts unchanged", async () => {
    const config = await loadConfig();
    const rules = await config(PHASE_PRODUCTION_SERVER).headers();
    const csp = rules[0].headers.find((h) => h.key === "Content-Security-Policy")?.value || "";
    expect(csp).toContain("https://gemozzkmoogjxtdwvepz.supabase.co");
    expect(csp).toContain("wss://gemozzkmoogjxtdwvepz.supabase.co");
    // The module is first evaluated with the production URL (first test) or with no URL
    // at all, so no other Supabase project may appear in the policy.
    expect(csp.match(/[a-z0-9]{20}\.supabase\.co/g)?.every((h) => h.startsWith("gemozzkmoogjxtdwvepz"))).toBe(true);
  });
});
