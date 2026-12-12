import { describe, expect, it } from "vitest";
import { cloudWorkerConfig, kickCloudWorker, startCloudWorker, WORKFLOW_FILE } from "@/lib/aiImport/dispatch";
import fs from "fs";
import path from "path";

const ENV = { AI_IMPORT_GITHUB_TOKEN: "test-token", VERCEL_GIT_REPO_OWNER: "owner", VERCEL_GIT_REPO_SLUG: "repo" };

function fakeFetch(status: number | "throw") {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (status === "throw") throw new Error("offline");
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("starting the cloud worker (GitHub Actions)", () => {
  it("is off without a token, and nothing is called", async () => {
    const f = fakeFetch(204);
    expect(cloudWorkerConfig({})).toBeNull();
    expect(await startCloudWorker(f.impl, { VERCEL_GIT_REPO_OWNER: "o", VERCEL_GIT_REPO_SLUG: "r" })).toEqual({ started: false, reason: "not_configured" });
    expect(f.calls).toHaveLength(0);
  });

  it("starts this repository's workflow on main", async () => {
    const f = fakeFetch(204);
    expect(await startCloudWorker(f.impl, ENV)).toEqual({ started: true });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe(`https://api.github.com/repos/owner/repo/actions/workflows/${WORKFLOW_FILE}/dispatches`);
    expect(f.calls[0].init.method).toBe("POST");
    expect((f.calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
    expect(JSON.parse(String(f.calls[0].init.body))).toEqual({ ref: "main" });
  });

  it("an explicit repository and branch win; a malformed repository turns it off", () => {
    expect(cloudWorkerConfig({ ...ENV, AI_IMPORT_GITHUB_REPO: "me/site", AI_IMPORT_GITHUB_REF: "prod" })).toMatchObject({ repo: "me/site", ref: "prod" });
    expect(cloudWorkerConfig({ AI_IMPORT_GITHUB_TOKEN: "t", AI_IMPORT_GITHUB_REPO: "not a repo" })).toBeNull();
  });

  it("a refusal or a network error is reported, never thrown", async () => {
    expect(await startCloudWorker(fakeFetch(403).impl, ENV)).toEqual({ started: false, reason: "http_error", status: 403 });
    expect(await startCloudWorker(fakeFetch("throw").impl, ENV)).toEqual({ started: false, reason: "network_error" });
  });

  it("writes the outcome to the job's log (nothing when it is not set up)", async () => {
    const logs: string[] = [];
    const log = async (_l: string, event: string) => void logs.push(event);
    await kickCloudWorker(log, fakeFetch(204).impl, ENV);
    await kickCloudWorker(log, fakeFetch(500).impl, ENV);
    await kickCloudWorker(log, fakeFetch(204).impl, {});
    expect(logs).toEqual(["worker_started", "worker_start_failed"]);
  });

  it("the workflow file exists, runs only by hand or on schedule, and reads no other trigger", () => {
    const yml = fs.readFileSync(path.resolve(__dirname, `../../.github/workflows/${WORKFLOW_FILE}`), "utf8").replace(/\r\n/g, "\n");
    expect(yml).toMatch(/^on:\n  workflow_dispatch:\n  schedule:/m);
    expect(yml).not.toMatch(/pull_request|push:/);
    expect(yml).toMatch(/permissions:\n  contents: read/);
    expect(yml).toContain("--once --max-minutes 30");
  });
});
