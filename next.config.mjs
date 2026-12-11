import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

// Telegram Web (web.telegram.org) opens Mini Apps inside an iframe, so public pages
// must allow being framed by Telegram. The admin panel must never be framed.
const TELEGRAM_FRAME_ANCESTORS = "'self' https://web.telegram.org https://*.telegram.org";

// Supabase hosts allowed by the CSP. The production project is always allowed (stored
// image URLs point at it); a different project from NEXT_PUBLIC_SUPABASE_URL (e.g. a
// local test project) is added on top, so production output is unchanged.
const PRODUCTION_SUPABASE_REF = "gemozzkmoogjxtdwvepz";
const PRODUCTION_SUPABASE_HOST = `${PRODUCTION_SUPABASE_REF}.supabase.co`;
const supabaseHosts = (() => {
  const hosts = [PRODUCTION_SUPABASE_HOST];
  try {
    const envHost = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "").host;
    if (envHost && envHost.endsWith(".supabase.co") && !hosts.includes(envHost)) hosts.push(envHost);
  } catch {}
  return hosts;
})();
const SUPABASE_HTTPS = supabaseHosts.map((h) => `https://${h}`).join(" ");
const SUPABASE_WSS = supabaseHosts.map((h) => `wss://${h}`).join(" ");

const buildCsp = (frameAncestors) => `
  default-src 'self';
  script-src 'self' 'unsafe-inline' 'unsafe-eval' https://telegram.org https://api-maps.yandex.ru https://*.yandex.ru https://*.yandex.net https://yastatic.net https://*.yastatic.net;
  worker-src 'self' blob:;
  child-src 'self' blob: https://*.yandex.ru https://*.yastatic.net;
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob: https://*.yandex.ru https://*.yandex.net https://yastatic.net https://*.yastatic.net https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://server.arcgisonline.com https://services.arcgisonline.com https://images.unsplash.com ${SUPABASE_HTTPS} https://*.googleusercontent.com https://t.me https://*.telegram.org;
  connect-src 'self' https://api-maps.yandex.ru https://*.yandex.ru https://*.yandex.net https://yastatic.net https://*.yastatic.net ${SUPABASE_HTTPS} ${SUPABASE_WSS} https://accounts.google.com https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://server.arcgisonline.com https://services.arcgisonline.com https://vitals.vercel-insights.com;
  font-src 'self' data:;
  frame-src 'self' https://accounts.google.com https://*.yandex.ru https://*.yastatic.net;
  frame-ancestors ${frameAncestors};
  object-src 'none';
  base-uri 'self';
`.replace(/\s{2,}/g, ' ').trim();

const adminFrameHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: buildCsp("'none'") },
];

const TEST_SUPABASE_REFS = ["lesaumhlzjagrcfvjqqf"];

function extractSupabaseRef(rawUrl) {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith(".supabase.co")) return null;
    const parts = host.split(".");
    if (parts.length === 3 && parts[1] === "supabase" && parts[2] === "co") {
      return /^[a-z0-9][a-z0-9-]*$/.test(parts[0]) && parts[0] !== "db" ? parts[0] : null;
    }
    if (parts.length === 4 && parts[0] === "db" && parts[2] === "supabase" && parts[3] === "co") {
      return /^[a-z0-9][a-z0-9-]*$/.test(parts[1]) ? parts[1] : null;
    }
    return null;
  } catch {
    return null;
  }
}

function extractDbUrlRef(rawDatabaseUrl) {
  const trimmed = (rawDatabaseUrl || "").trim();
  if (!trimmed) return { valid: true, ref: null };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      return { valid: false, ref: null };
    }
    const host = parsed.hostname.toLowerCase();
    const directMatch = host.match(/^db\.([a-z0-9-]+)\.supabase\.co$/);
    if (directMatch) return { valid: true, ref: directMatch[1] };
    const username = decodeURIComponent(parsed.username || "").toLowerCase();
    const poolerMatch = username.match(/^[a-z0-9_]+\.([a-z0-9-]+)$/);
    if (poolerMatch && (host.endsWith(".supabase.com") || host.endsWith(".supabase.co"))) {
      return { valid: true, ref: poolerMatch[1] };
    }
    return { valid: true, ref: null };
  } catch {
    return { valid: false, ref: null };
  }
}

// `next dev` must not run against the production database: the server uses the
// service-role key, so clicking around locally would write to live data. Put the test
// project keys in .env.development.local (see .env.test.example), or set
// ALLOW_PRODUCTION_DB_IN_DEV=1 to connect to production on purpose.
// In test mode (NODE_ENV=test, TEST_DATABASE=1, MOCK_PAYMENTS=1), startup always fails closed
// unless an allow-listed test project is consistently configured; production is always blocked.
function assertDevServerDatabase(phase, env) {
  const inTestMode = env.NODE_ENV === "test" || env.TEST_DATABASE === "1" || env.MOCK_PAYMENTS === "1";
  const usesProduction = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "DATABASE_URL"].some((key) =>
    (env[key] || "").toLowerCase().includes(PRODUCTION_SUPABASE_REF)
  );
  if (inTestMode) {
    if (usesProduction) {
      throw new Error(
        `[safety] Refusing to start in test mode against the PRODUCTION Supabase project (${PRODUCTION_SUPABASE_REF}). ` +
          "Configure .env.test.local / .env.development.local with the test project (lesaumhlzjagrcfvjqqf)."
      );
    }
    const pubRef = extractSupabaseRef(env.NEXT_PUBLIC_SUPABASE_URL);
    if (!pubRef || !TEST_SUPABASE_REFS.includes(pubRef)) {
      throw new Error(
        "[safety] Refusing to start in test mode: no allow-listed test Supabase project is configured."
      );
    }
    if ((env.SUPABASE_URL || "").trim()) {
      const srvRef = extractSupabaseRef(env.SUPABASE_URL);
      if (!srvRef || srvRef !== pubRef) {
        throw new Error("[safety] Refusing to start in test mode: SUPABASE_URL mismatches NEXT_PUBLIC_SUPABASE_URL.");
      }
    }
    if ((env.DATABASE_URL || "").trim()) {
      const db = extractDbUrlRef(env.DATABASE_URL);
      if (!db.valid || !db.ref || db.ref !== pubRef) {
        throw new Error("[safety] Refusing to start in test mode: DATABASE_URL does not match the test project.");
      }
    }
    return;
  }

  if (phase !== PHASE_DEVELOPMENT_SERVER) return;
  if (env.ALLOW_PRODUCTION_DB_IN_DEV !== "1" && usesProduction) {
    throw new Error(
      `[safety] next dev is configured for the PRODUCTION Supabase project (${PRODUCTION_SUPABASE_REF}). ` +
        "Put the test project keys in .env.development.local (see .env.test.example), " +
        "or set ALLOW_PRODUCTION_DB_IN_DEV=1 if you really mean to use live data."
    );
  }
  if ((env.SUPABASE_URL || "").trim()) {
    const pubRef = extractSupabaseRef(env.NEXT_PUBLIC_SUPABASE_URL);
    const srvRef = extractSupabaseRef(env.SUPABASE_URL);
    if (!srvRef || !pubRef || srvRef !== pubRef) {
      throw new Error("[safety] next dev refused: SUPABASE_URL mismatches NEXT_PUBLIC_SUPABASE_URL.");
    }
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    instrumentationHook: true,
  },
  images: {
    domains: ["images.unsplash.com"],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "X-DNS-Prefetch-Control",
            value: "on",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(self)",
          },
          {
            key: "Content-Security-Policy",
            value: buildCsp(TELEGRAM_FRAME_ANCESTORS),
          },
        ],
      },
      // Later entries override earlier ones for the same header key.
      { source: "/admin", headers: adminFrameHeaders },
      { source: "/admin/:path*", headers: adminFrameHeaders },
    ];
  },
  // The bot's «Перейти на сайт» button (and welcome messages already sent) link to /uz and /ru.
  // The site has no such pages: it reads the language from ?lang=, so send them to the home page.
  async redirects() {
    return [
      { source: "/uz", destination: "/?lang=uz", permanent: false },
      { source: "/ru", destination: "/?lang=ru", permanent: false },
    ];
  },
};

export default function config(phase) {
  assertDevServerDatabase(phase, process.env);
  return nextConfig;
}
