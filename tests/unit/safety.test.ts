import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import {
  assertServerDatabaseSafety,
  assertTestDb,
  extractDatabaseUrlRef,
  extractSupabaseRefFromUrl,
  isAllowedTestDb,
  mockPaymentsAllowed,
  pointsAtProductionDb,
  ProductionDatabaseError,
  PRODUCTION_SUPABASE_REF,
  supabaseRef,
  TEST_SUPABASE_REFS,
} from "@/lib/env/safety";

const PROD_URL = `https://${PRODUCTION_SUPABASE_REF}.supabase.co`;
const TEST_URL = `https://${TEST_SUPABASE_REFS[0]}.supabase.co`;
const UNKNOWN_URL = "https://someotherproject1.supabase.co";

describe("production database guard", () => {
  it("detects production in any database variable", () => {
    expect(pointsAtProductionDb({ NEXT_PUBLIC_SUPABASE_URL: PROD_URL })).toBe(true);
    expect(pointsAtProductionDb({ SUPABASE_URL: PROD_URL })).toBe(true);
    expect(
      pointsAtProductionDb({ DATABASE_URL: `postgresql://postgres.${PRODUCTION_SUPABASE_REF}:x@host:6543/postgres` })
    ).toBe(true);
    expect(pointsAtProductionDb({ NEXT_PUBLIC_SUPABASE_URL: PROD_URL.toUpperCase() })).toBe(true);
    expect(pointsAtProductionDb({ NEXT_PUBLIC_SUPABASE_URL: TEST_URL })).toBe(false);
  });

  it("throws for production, even when only DATABASE_URL is production", () => {
    expect(() => assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: PROD_URL })).toThrow(ProductionDatabaseError);
    expect(() =>
      assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: TEST_URL, DATABASE_URL: `db.${PRODUCTION_SUPABASE_REF}.supabase.co` })
    ).toThrow(ProductionDatabaseError);
  });

  it("throws when no database is configured", () => {
    expect(() => assertTestDb("x", {})).toThrow(/no test Supabase project/);
  });

  it("fails closed for a project that is not allow-listed", () => {
    expect(() => assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: UNKNOWN_URL })).toThrow(/not an allow-listed/);
    expect(isAllowedTestDb({ NEXT_PUBLIC_SUPABASE_URL: UNKNOWN_URL })).toBe(false);
  });

  it("passes only for the allow-listed test project", () => {
    expect(() => assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: TEST_URL })).not.toThrow();
    expect(isAllowedTestDb({ NEXT_PUBLIC_SUPABASE_URL: TEST_URL })).toBe(true);
  });

  it("the production project is never on the allow-list", () => {
    expect(TEST_SUPABASE_REFS).not.toContain(PRODUCTION_SUPABASE_REF);
  });

  it("test runs never inherit production variables", () => {
    expect(pointsAtProductionDb(process.env)).toBe(false);
  });

  it("assertServerDatabaseSafety blocks production, missing/invalid config, and mismatches in test mode while distinguishing dev mode", () => {
    for (const testFlags of [
      { NODE_ENV: "test" },
      { NODE_ENV: "production", TEST_DATABASE: "1" },
      { NODE_ENV: "development", TEST_DATABASE: "1" },
      { NODE_ENV: "development", MOCK_PAYMENTS: "1" },
      { NODE_ENV: "production", MOCK_PAYMENTS: "1" },
    ]) {
      expect(() =>
        assertServerDatabaseSafety("startup", {
          ...testFlags,
          NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
          ALLOW_PRODUCTION_DB_IN_DEV: "1",
        })
      ).toThrow(ProductionDatabaseError);

      expect(() => assertServerDatabaseSafety("startup", { ...testFlags })).toThrow(/no test Supabase project/);
      expect(() =>
        assertServerDatabaseSafety("startup", { ...testFlags, NEXT_PUBLIC_SUPABASE_URL: "not-a-url" })
      ).toThrow(/no test Supabase project/);
      expect(() =>
        assertServerDatabaseSafety("startup", { ...testFlags, NEXT_PUBLIC_SUPABASE_URL: UNKNOWN_URL })
      ).toThrow(/not an allow-listed/);
    }

    expect(() => assertServerDatabaseSafety("startup", { NODE_ENV: "development" })).not.toThrow();
    expect(() =>
      assertServerDatabaseSafety("startup", { NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: PROD_URL })
    ).toThrow(ProductionDatabaseError);
    expect(() =>
      assertServerDatabaseSafety("startup", {
        NODE_ENV: "development",
        NEXT_PUBLIC_SUPABASE_URL: PROD_URL,
        ALLOW_PRODUCTION_DB_IN_DEV: "1",
      })
    ).not.toThrow();

    expect(() =>
      assertServerDatabaseSafety("startup", {
        NODE_ENV: "development",
        NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
        DATABASE_URL: `postgresql://postgres.${PRODUCTION_SUPABASE_REF}:x@host:6543/postgres`,
      })
    ).toThrow(ProductionDatabaseError);
    expect(() =>
      assertServerDatabaseSafety("startup", {
        NODE_ENV: "development",
        NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
        SUPABASE_URL: UNKNOWN_URL,
      })
    ).toThrow(/mismatches/);

    expect(() =>
      assertServerDatabaseSafety("startup", {
        NODE_ENV: "test",
        TEST_DATABASE: "1",
        MOCK_PAYMENTS: "1",
        NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
        SUPABASE_URL: "",
        DATABASE_URL: "",
      })
    ).not.toThrow();
  });

  it("extracts project refs from Supabase URLs and DATABASE_URLs and rejects mismatches or invalid URLs", () => {
    expect(extractSupabaseRefFromUrl(TEST_URL)).toBe(TEST_SUPABASE_REFS[0]);
    expect(extractSupabaseRefFromUrl(`https://db.${TEST_SUPABASE_REFS[0]}.supabase.co`)).toBe(TEST_SUPABASE_REFS[0]);
    expect(extractSupabaseRefFromUrl(TEST_URL.toUpperCase())).toBe(TEST_SUPABASE_REFS[0]);
    expect(extractSupabaseRefFromUrl("http://lesaumhlzjagrcfvjqqf.supabase.co")).toBeNull();
    expect(extractSupabaseRefFromUrl("https://db.supabase.co")).toBeNull();
    expect(extractSupabaseRefFromUrl("not-a-url")).toBeNull();
    expect(extractSupabaseRefFromUrl("")).toBeNull();
    expect(supabaseRef({ NEXT_PUBLIC_SUPABASE_URL: `https://db.${TEST_SUPABASE_REFS[0]}.supabase.co` })).toBe(
      TEST_SUPABASE_REFS[0]
    );

    expect(extractDatabaseUrlRef("")).toEqual({ valid: true, ref: null });
    expect(
      extractDatabaseUrlRef(`postgresql://postgres.${TEST_SUPABASE_REFS[0]}:x@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres`)
    ).toEqual({ valid: true, ref: TEST_SUPABASE_REFS[0] });
    expect(extractDatabaseUrlRef(`postgres://postgres:x@db.${PRODUCTION_SUPABASE_REF}.supabase.co:5432/postgres`)).toEqual({
      valid: true,
      ref: PRODUCTION_SUPABASE_REF,
    });
    expect(extractDatabaseUrlRef("not-a-postgres-url")).toEqual({ valid: false, ref: null });

    expect(() =>
      assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: TEST_URL, SUPABASE_URL: UNKNOWN_URL })
    ).toThrow(/mismatches/);
    expect(() =>
      assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: TEST_URL, SUPABASE_URL: "bad-url" })
    ).toThrow(/invalid/);
    expect(() =>
      assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: "", SUPABASE_URL: TEST_URL })
    ).toThrow(/no test Supabase project/);
    expect(isAllowedTestDb({ NEXT_PUBLIC_SUPABASE_URL: TEST_URL, SUPABASE_URL: UNKNOWN_URL })).toBe(false);

    expect(() =>
      assertTestDb("x", {
        NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
        DATABASE_URL: "postgresql://postgres.otherproject12345:x@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres",
      })
    ).toThrow(/does not target allow-listed test project/);
    expect(() =>
      assertTestDb("x", {
        NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
        DATABASE_URL: "postgresql://user:pass@localhost:5432/localdb",
      })
    ).toThrow(/does not target allow-listed test project/);
    expect(() =>
      assertTestDb("x", { NEXT_PUBLIC_SUPABASE_URL: TEST_URL, DATABASE_URL: "bad-db-url" })
    ).toThrow(/invalid/);
    expect(() =>
      assertTestDb("x", {
        NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
        DATABASE_URL: `postgresql://postgres.${TEST_SUPABASE_REFS[0]}:x@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres`,
      })
    ).not.toThrow();
    expect(() =>
      assertTestDb("x", {
        NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
        SUPABASE_URL: "",
        DATABASE_URL: "",
      })
    ).not.toThrow();
  });

  it("proves Next.js @next/env precedence never leaks .env.local production URLs into test or overridden dev runs", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "angren-env-isolation-"));
    try {
      const exampleContent = fs.readFileSync(path.resolve(__dirname, "../../.env.test.example"), "utf8");
      const prodLocal = [
        `NEXT_PUBLIC_SUPABASE_URL=${PROD_URL}`,
        `SUPABASE_URL=${PROD_URL}`,
        `DATABASE_URL=postgresql://postgres.${PRODUCTION_SUPABASE_REF}:synthetic@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres`,
      ].join("\n");
      fs.writeFileSync(path.join(tmpDir, ".env.local"), prodLocal, "utf8");
      fs.writeFileSync(path.join(tmpDir, ".env.test.local"), exampleContent, "utf8");
      fs.writeFileSync(path.join(tmpDir, ".env.development.local"), exampleContent, "utf8");

      const nextEnvPath = path.resolve(__dirname, "../../node_modules/@next/env/dist/index.js");
      const probe = (nodeEnv: "test" | "development", devFlag: boolean) => {
        const cleanEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: nodeEnv };
        for (const k of [
          "NEXT_PUBLIC_SUPABASE_URL",
          "SUPABASE_URL",
          "DATABASE_URL",
          "TEST_DATABASE",
          "MOCK_PAYMENTS",
          "ALLOW_PRODUCTION_DB_IN_DEV",
        ]) {
          delete cleanEnv[k];
        }
        const script = `
          const { loadEnvConfig } = require(${JSON.stringify(nextEnvPath)});
          const res = loadEnvConfig(${JSON.stringify(tmpDir)}, ${devFlag ? "true" : "false"}, { info() {}, error() {} });
          console.log(JSON.stringify({
            files: res.loadedEnvFiles.map((f) => f.path),
            NEXT_PUBLIC_SUPABASE_URL: res.combinedEnv.NEXT_PUBLIC_SUPABASE_URL ?? null,
            SUPABASE_URL: res.combinedEnv.SUPABASE_URL ?? null,
            DATABASE_URL: res.combinedEnv.DATABASE_URL ?? null,
          }));
        `;
        const out = spawnSync(process.execPath, ["-e", script], { env: cleanEnv, encoding: "utf8" });
        expect(out.status).toBe(0);
        return JSON.parse(out.stdout.trim()) as {
          files: string[];
          NEXT_PUBLIC_SUPABASE_URL: string | null;
          SUPABASE_URL: string | null;
          DATABASE_URL: string | null;
        };
      };

      const testResult = probe("test", false);
      expect(testResult.files).toEqual([".env.test.local"]);
      expect(testResult.files).not.toContain(".env.local");
      expect(testResult.NEXT_PUBLIC_SUPABASE_URL).toBe(TEST_URL);
      expect(testResult.SUPABASE_URL).toBe("");
      expect(testResult.DATABASE_URL).toBe("");
      expect(pointsAtProductionDb(testResult as unknown as Record<string, string | undefined>)).toBe(false);
      expect(() =>
        assertServerDatabaseSafety("test-env", {
          NODE_ENV: "test",
          NEXT_PUBLIC_SUPABASE_URL: testResult.NEXT_PUBLIC_SUPABASE_URL ?? undefined,
          SUPABASE_URL: testResult.SUPABASE_URL ?? undefined,
          DATABASE_URL: testResult.DATABASE_URL ?? undefined,
        })
      ).not.toThrow();

      const devResult = probe("development", true);
      expect(devResult.files).toEqual([".env.development.local", ".env.local"]);
      expect(devResult.NEXT_PUBLIC_SUPABASE_URL).toBe(TEST_URL);
      expect(devResult.SUPABASE_URL).toBe("");
      expect(devResult.DATABASE_URL).toBe("");
      expect(pointsAtProductionDb(devResult as unknown as Record<string, string | undefined>)).toBe(false);
      expect(() =>
        assertServerDatabaseSafety("dev-env", {
          NODE_ENV: "development",
          NEXT_PUBLIC_SUPABASE_URL: devResult.NEXT_PUBLIC_SUPABASE_URL ?? undefined,
          SUPABASE_URL: devResult.SUPABASE_URL ?? undefined,
          DATABASE_URL: devResult.DATABASE_URL ?? undefined,
        })
      ).not.toThrow();

      fs.writeFileSync(
        path.join(tmpDir, ".env.development.local"),
        `NEXT_PUBLIC_SUPABASE_URL=${TEST_URL}\nSUPABASE_URL=\n`,
        "utf8"
      );
      const leakedDevResult = probe("development", true);
      expect(leakedDevResult.DATABASE_URL).toContain(PRODUCTION_SUPABASE_REF);
      expect(() =>
        assertServerDatabaseSafety("leaked-dev-env", {
          NODE_ENV: "development",
          NEXT_PUBLIC_SUPABASE_URL: leakedDevResult.NEXT_PUBLIC_SUPABASE_URL ?? undefined,
          SUPABASE_URL: leakedDevResult.SUPABASE_URL ?? undefined,
          DATABASE_URL: leakedDevResult.DATABASE_URL ?? undefined,
        })
      ).toThrow(ProductionDatabaseError);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps server-only secrets and supabaseServer out of 'use client' modules", () => {
    const srcRoot = path.resolve(__dirname, "../../src");
    const walk = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) files.push(...walk(full));
        else if (/\.(ts|tsx|js|jsx|mjs)$/.test(e.name)) files.push(full);
      }
      return files;
    };

    const serverSecrets = [
      "SUPABASE_SERVICE_ROLE_KEY",
      "DATABASE_URL",
      "ADMIN_PASSWORD",
      "ADMIN_JWT_SECRET",
      "TELEGRAM_BOT_TOKEN",
      "TELEGRAM_WEBHOOK_SECRET",
    ];
    const violations: string[] = [];
    for (const file of walk(srcRoot)) {
      const code = fs.readFileSync(file, "utf8");
      if (!/["']use client["']/.test(code)) continue;
      if (/supabaseServer/.test(code)) violations.push(`${file}: imports supabaseServer`);
      for (const key of serverSecrets) {
        if (new RegExp(`process\\.env\\.${key}\\b`).test(code)) {
          violations.push(`${file}: reads process.env.${key}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("mock payments switch", () => {
  const ok = { NODE_ENV: "development", MOCK_PAYMENTS: "1", NEXT_PUBLIC_SUPABASE_URL: TEST_URL };

  it("allowed only locally, opted in, against the test project", () => {
    expect(mockPaymentsAllowed(ok).allowed).toBe(true);
  });
  it("refused in production builds", () => {
    expect(mockPaymentsAllowed({ ...ok, NODE_ENV: "production" }).allowed).toBe(false);
  });
  it("refused on Vercel (production and preview)", () => {
    expect(mockPaymentsAllowed({ ...ok, VERCEL: "1" }).allowed).toBe(false);
    expect(mockPaymentsAllowed({ ...ok, VERCEL_ENV: "preview" }).allowed).toBe(false);
  });
  it("refused without the explicit opt-in", () => {
    expect(mockPaymentsAllowed({ ...ok, MOCK_PAYMENTS: undefined }).allowed).toBe(false);
  });
  it("refused against the production database", () => {
    expect(mockPaymentsAllowed({ ...ok, NEXT_PUBLIC_SUPABASE_URL: PROD_URL }).allowed).toBe(false);
  });
  it("refused against a project that is not allow-listed", () => {
    expect(mockPaymentsAllowed({ ...ok, NEXT_PUBLIC_SUPABASE_URL: UNKNOWN_URL }).allowed).toBe(false);
  });
});
