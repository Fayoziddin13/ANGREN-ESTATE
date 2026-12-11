import { describe, it, expect } from "vitest";
import path from "path";
import { pathToFileURL } from "url";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

type Redirect = { source: string; destination: string; permanent: boolean };
type ConfigFactory = (phase: string) => { redirects: () => Promise<Redirect[]> };

const configUrl = pathToFileURL(path.resolve(__dirname, "../../next.config.mjs")).href;
const loadConfig = async (): Promise<ConfigFactory> => (await import(/* @vite-ignore */ configUrl)).default;

describe("next.config.mjs: language links from the bot", () => {
  it("/uz and /ru open the home page in that language (the site reads ?lang=)", async () => {
    const redirects = await (await loadConfig())(PHASE_PRODUCTION_BUILD).redirects();
    expect(redirects).toContainEqual({ source: "/uz", destination: "/?lang=uz", permanent: false });
    expect(redirects).toContainEqual({ source: "/ru", destination: "/?lang=ru", permanent: false });
    // Only these two exact paths: nothing else on the site is redirected.
    expect(redirects.map((r) => r.source).sort()).toEqual(["/ru", "/uz"]);
  });
});
