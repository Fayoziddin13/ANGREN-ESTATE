"use client";

import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import { UserProfile } from "@/lib/types";
import { supabase, isSupabaseConfigured, signInWithGoogle, signOut } from "@/lib/supabase";
import { getApiAuthHeaders } from "@/lib/authHeaders";

const GUEST_FAVORITES_STORAGE_KEY = "angren_estate_favorites_v1";

interface AuthContextType {
  user: UserProfile | null;
  loading: boolean;
  isAuthModalOpen: boolean;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  handleGoogleLogin: (customPath?: string) => Promise<void>;
  handleTelegramLogin: (initData: string) => Promise<boolean>;
  handleTelegramWebSession: (loggedInUser: UserProfile) => Promise<void>;
  handleLogout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);

  // Deduplicated merge of guest favorites into authenticated server account
  const migrateGuestFavorites = useCallback(async () => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem(GUEST_FAVORITES_STORAGE_KEY);
      if (!raw) return;
      const guestFavs = JSON.parse(raw);
      if (!Array.isArray(guestFavs) || guestFavs.length === 0) {
        localStorage.removeItem(GUEST_FAVORITES_STORAGE_KEY);
        return;
      }

      const headers = await getApiAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/user/favorites", {
        method: "PUT",
        headers,
        credentials: "include",
        body: JSON.stringify({ property_ids: guestFavs }),
      });

      if (res.ok) {
        localStorage.removeItem(GUEST_FAVORITES_STORAGE_KEY);
        window.dispatchEvent(new Event("angren:favorites-changed"));
      }
    } catch (e) {
      console.warn("[AuthContext] Guest favorites migration warning:", e);
    }
  }, []);

  // Hydrate unified profile (supports Telegram Mini App initData, HttpOnly cookie, & Google Supabase JWT)
  const generation = React.useRef(0);
  const syncUnifiedProfile = useCallback(async () => {
    const revision = ++generation.current;
    try {
      const headers = await getApiAuthHeaders();
      const res = await fetch("/api/user/profile", {
        method: "GET",
        headers,
        credentials: "include",
      });

      if (res.status === 403) {
        await signOut().catch(() => {});
        await fetch("/api/auth/telegram", { method: "DELETE", credentials: "include" }).catch(() => {});
        setUser(null);
        if (typeof window !== "undefined") {
          alert(
            "Hisobingiz ma’muriyat tomonidan bloklangan.\nВаш аккаунт заблокирован администратором."
          );
        }
        return;
      }

      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (revision !== generation.current) return;
        if (data?.profile) {
          setUser(data.profile as UserProfile);
          await migrateGuestFavorites();
          return;
        }
      }

      if (revision === generation.current) setUser(null);
    } catch (err) {
      console.warn("[AuthContext] Unified profile hydration error:", err);
    }
  }, [migrateGuestFavorites]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      localStorage.removeItem("angren_estate_users_v1");
    }

    let mounted = true;
    syncUnifiedProfile().finally(() => {
      if (mounted) setLoading(false);
    });

    if (!isSupabaseConfigured) {
      return () => {
        mounted = false;
      };
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event) => {
      // supabase-js emits INITIAL_SESSION right after subscribing (already covered by the
      // sync above) and TOKEN_REFRESHED hourly (same user): re-syncing on those only
      // doubled /api/user/profile traffic on every page load.
      if (event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") return;
      await syncUnifiedProfile();
      if (mounted) setLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [syncUnifiedProfile]);

  const openAuthModal = () => setIsAuthModalOpen(true);
  const closeAuthModal = () => setIsAuthModalOpen(false);

  const handleGoogleLogin = async (customPath?: string) => {
    try {
      await signInWithGoogle(customPath);
    } catch (err) {
      console.error("[AuthContext] Google sign in error:", err);
    }
  };

  const handleTelegramWebSession = useCallback(async (loggedInUser: UserProfile) => {
    generation.current++;
    setUser(loggedInUser);
    setIsAuthModalOpen(false);
    await migrateGuestFavorites();
  }, [migrateGuestFavorites]);

  const handleTelegramLogin = async (initData: string): Promise<boolean> => {
    try {
      setLoading(true);
      const res = await fetch("/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ initData }),
      });
      const data = await res.json();
      if (data.success && data.user) {
        await handleTelegramWebSession(data.user as UserProfile);
        return true;
      }
      return false;
    } catch (err) {
      console.error("[AuthContext] Telegram sign in error:", err);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await Promise.allSettled([
        signOut(),
        fetch("/api/auth/telegram", { method: "DELETE", credentials: "include" }),
      ]);
    } catch (e) {
      console.warn("[AuthContext] Sign out warning:", e);
    }
    setUser(null);
  };

  const refreshProfile = async () => {
    await syncUnifiedProfile();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthModalOpen,
        openAuthModal,
        closeAuthModal,
        handleGoogleLogin,
        handleTelegramLogin,
        handleTelegramWebSession,
        handleLogout,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
