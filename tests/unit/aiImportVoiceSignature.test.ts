import { describe, expect, it } from "vitest";
import { verifyVoiceSignature, voiceSignature } from "@/lib/aiImport/voiceSignature";

describe("the worker's signed «voice notes are transcribed» call", () => {
  const key = "test-key-not-a-secret";
  const now = 1_800_000_000_000;
  const ts = now / 1000;
  it("accepts the worker's signature", () => {
    expect(verifyVoiceSignature(42, ts, voiceSignature(42, ts, key), key, now)).toBe(true);
  });
  it("refuses another user, an old call, a wrong key or no key", () => {
    const sig = voiceSignature(42, ts, key);
    expect(verifyVoiceSignature(43, ts, sig, key, now)).toBe(false);
    expect(verifyVoiceSignature(42, ts, sig, key, now + 10 * 60_000)).toBe(false);
    expect(verifyVoiceSignature(42, ts, voiceSignature(42, ts, "other"), key, now)).toBe(false);
    expect(verifyVoiceSignature(42, ts, sig, "", now)).toBe(false);
    expect(verifyVoiceSignature(42, ts, "zz", key, now)).toBe(false);
  });
  it("is the same HMAC the worker computes", async () => {
    const crypto = await import("node:crypto");
    expect(voiceSignature(7, 100, key)).toBe(crypto.createHmac("sha256", key).update("voice:7:100").digest("hex"));
  });
});
