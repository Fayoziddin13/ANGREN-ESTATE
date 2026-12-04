import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Route dependencies are mocked: this checks the route's decision, not the database.
const linkingReady = { value: false };
const createChallenge = vi.fn(async (params: { purpose: string }) => ({
  challengeId: "11111111-2222-4333-8444-555555555555",
  pollSecret: "secret",
  startParam: `${params.purpose === "telegram_login" ? "login" : "link"}_abc`,
  deepLink: "https://t.me/angrenestate_bot?start=x",
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
}));
const googleUser = vi.fn(async () => ({ id: "99999999-1111-4222-8333-444444444444", email: "a@b.c", fullName: "A" }));

vi.mock("@/lib/monetization/db", () => ({
  hasIdentityLinkingSchema: async () => linkingReady.value,
}));
vi.mock("@/lib/telegramAuthChallenge", () => ({
  createTelegramAuthChallenge: (p: any) => createChallenge(p),
  checkAndConsumeTelegramChallenge: vi.fn(),
}));
vi.mock("@/lib/telegramServer", () => ({ isTelegramUserRegistered: vi.fn() }));
vi.mock("@/lib/customerAuth", () => ({
  attachCustomerSessionCookie: vi.fn(),
  buildUserProfileFromContext: vi.fn(),
  createCustomerSessionToken: vi.fn(),
  fetchAccountSummary: vi.fn(),
  getVerifiedGoogleUser: () => googleUser(),
  isAccountBlocked: () => false,
  resolveCustomerAccountViaRpc: vi.fn(async () => ({ accountId: "0fab0acb-329b-4902-ac5c-8f5299d198a6", status: "active" })),
  resolveVerifiedCustomerContext: vi.fn(async () => ({ accountId: "0fab0acb-329b-4902-ac5c-8f5299d198a6", isBlocked: false })),
}));

import { POST } from "@/app/api/auth/telegram/challenge/route";

function req(body: unknown) {
  return new NextRequest("https://angrenestate.uz/api/auth/telegram/challenge", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

describe("Telegram challenge: Google -> Telegram linking on the Phase 1 schema", () => {
  beforeEach(() => {
    createChallenge.mockClear();
    googleUser.mockClear();
  });

  it("without the linking schema, a link request becomes a plain Telegram login (never a dead-end link)", async () => {
    linkingReady.value = false;
    const res = await POST(req({ purpose: "link_telegram_to_google" }));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.purpose).toBe("telegram_login");
    expect(data.link_unavailable).toBe(true);
    expect(createChallenge).toHaveBeenCalledWith(expect.objectContaining({ purpose: "telegram_login", initiatorAccountId: null }));
    expect(googleUser).not.toHaveBeenCalled();
  });

  it("with the linking schema deployed, the link challenge is created as requested", async () => {
    linkingReady.value = true;
    const res = await POST(req({ purpose: "link_telegram_to_google" }));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.purpose).toBe("link_telegram_to_google");
    expect(data.link_unavailable).toBe(false);
    expect(createChallenge).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "link_telegram_to_google", initiatorAccountId: "0fab0acb-329b-4902-ac5c-8f5299d198a6" })
    );
  });

  it("a plain login request is unaffected", async () => {
    linkingReady.value = false;
    const data = await (await POST(req({ purpose: "telegram_login" }))).json();
    expect(data.purpose).toBe("telegram_login");
    expect(data.link_unavailable).toBe(false);
  });
});
