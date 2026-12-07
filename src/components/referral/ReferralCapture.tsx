"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@/context/AuthContext";
import { getApiAuthHeaders } from "@/lib/authHeaders";

const STORAGE_KEY = "angren_ref_code_v1";
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_RE = /^[A-Z0-9]{6,12}$/;

function read(): { code: string; at: number } | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (!v || typeof v.code !== "string" || !CODE_RE.test(v.code) || Date.now() - Number(v.at) > MAX_AGE_MS) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return v;
  } catch {
    return null;
  }
}

function store(code: string) {
  try {
    // The first link wins: a later link does not replace a code that is still waiting.
    if (!read()) localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, at: Date.now() }));
  } catch {}
}

function forget() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

/**
 * Remembers a referral code from a shared link (?ref=CODE on the website, start_param
 * "ref_CODE" in the Telegram Mini App) and, once the visitor is signed in, asks the server
 * to attach the account. The server decides eligibility (new account only, no self /
 * circular / same-phone referral); nothing is credited by visiting or registering.
 */
export function ReferralCapture() {
  const { user } = useAuth();
  const sent = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      const fromUrl = (url.searchParams.get("ref") || "").trim().toUpperCase();
      const startParam = String((window as any).Telegram?.WebApp?.initDataUnsafe?.start_param || "");
      const fromTelegram = /^ref_/i.test(startParam) ? startParam.slice(4).toUpperCase() : "";
      const code = CODE_RE.test(fromUrl) ? fromUrl : CODE_RE.test(fromTelegram) ? fromTelegram : "";
      if (code) store(code);
      if (url.searchParams.has("ref")) {
        url.searchParams.delete("ref");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!user || sent.current) return;
    const pending = read();
    if (!pending) return;
    sent.current = true;
    (async () => {
      try {
        const headers = await getApiAuthHeaders({ "Content-Type": "application/json" });
        const res = await fetch("/api/referrals", {
          method: "POST",
          headers,
          credentials: "include",
          body: JSON.stringify({ code: pending.code }),
        });
        // Any definite answer (attached or not eligible) ends it; a temporary error retries next visit.
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) forget();
      } catch {
        sent.current = false;
      }
    })();
  }, [user]);

  return null;
}
