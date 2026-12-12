/**
 * Starts the cloud worker (.github/workflows/ai-import-worker.yml, free GitHub-hosted runner)
 * as soon as a job is queued, so the video is analysed without the owner's computer.
 *
 * Optional: without AI_IMPORT_GITHUB_TOKEN nothing is called and the job waits for the
 * scheduled cloud run or a worker on the owner's computer. The token needs only the
 * "Actions: read and write" permission on this one repository.
 *
 * Env: AI_IMPORT_GITHUB_TOKEN; AI_IMPORT_GITHUB_REPO ("owner/name", default: the repository
 * Vercel builds from); AI_IMPORT_GITHUB_REF (default "main").
 */

export const WORKFLOW_FILE = "ai-import-worker.yml";

type Env = Record<string, string | undefined>;

export function cloudWorkerConfig(env: Env = process.env): { token: string; repo: string; ref: string } | null {
  const token = (env.AI_IMPORT_GITHUB_TOKEN || "").trim();
  const vercelRepo = env.VERCEL_GIT_REPO_OWNER && env.VERCEL_GIT_REPO_SLUG ? `${env.VERCEL_GIT_REPO_OWNER}/${env.VERCEL_GIT_REPO_SLUG}` : "";
  const repo = (env.AI_IMPORT_GITHUB_REPO || vercelRepo).trim();
  const ref = (env.AI_IMPORT_GITHUB_REF || "main").trim();
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !ref) return null;
  return { token, repo, ref };
}

export type CloudWorkerStart =
  | { started: true }
  | { started: false; reason: "not_configured" | "http_error" | "network_error"; status?: number };

export async function startCloudWorker(fetchImpl: typeof fetch = fetch, env: Env = process.env): Promise<CloudWorkerStart> {
  const cfg = cloudWorkerConfig(env);
  if (!cfg) return { started: false, reason: "not_configured" };
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${cfg.repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "angren-estate-ai-import",
      },
      body: JSON.stringify({ ref: cfg.ref }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return { started: true };
    return { started: false, reason: "http_error", status: res.status };
  } catch {
    return { started: false, reason: "network_error" };
  }
}

type JobLog = (level: "info" | "warn", event: string, message: string) => Promise<void>;

/** Start the cloud worker for a job that was just queued, and note the outcome in the job's log. */
export async function kickCloudWorker(log: JobLog, fetchImpl: typeof fetch = fetch, env: Env = process.env): Promise<CloudWorkerStart> {
  const r = await startCloudWorker(fetchImpl, env);
  if (r.started) {
    await log("info", "worker_started", "cloud analysis started (GitHub Actions)").catch(() => {});
  } else if (r.reason !== "not_configured") {
    const why = r.reason === "http_error" ? `GitHub answered ${r.status}` : "GitHub could not be reached";
    await log("warn", "worker_start_failed", `cloud analysis did not start (${why}); the scheduled run will take it`).catch(() => {});
  }
  return r;
}
