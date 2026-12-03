import { assertServerDatabaseSafety } from "@/lib/env/safety";

/**
 * Next.js server startup hook: validates Supabase Project ID isolation before
 * serving requests so test/development runtimes can never connect to production.
 */
export async function register() {
  assertServerDatabaseSafety("Next.js server startup", process.env);
}
