"use client";

import { useState, useEffect, useCallback } from "react";
import { Property } from "./types";
import { useAuth } from "@/context/AuthContext";
import { getApiAuthHeaders } from "@/lib/authHeaders";
import { trackEvent } from "./analytics";

export const GUEST_FAVORITES_STORAGE_KEY = "angren_estate_favorites_v1";
export const FAVORITES_CHANGED_EVENT = "angren:favorites-changed";

export function readGuestFavoriteIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(GUEST_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim() && !seen.has(item.trim())) {
        seen.add(item.trim());
        out.push(item.trim());
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function writeGuestFavoriteIds(ids: string[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(GUEST_FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  } catch {}
}

export function clearGuestFavoriteIds(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(GUEST_FAVORITES_STORAGE_KEY);
  } catch {}
}

function notifyFavoritesChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(FAVORITES_CHANGED_EVENT));
  }
}

export function useFavorites() {
  const { user } = useAuth();
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  const refreshFavorites = useCallback(async () => {
    if (!user) {
      setFavoriteIds(readGuestFavoriteIds());
      setIsLoaded(true);
      return;
    }

    try {
      const headers = await getApiAuthHeaders();
      const res = await fetch("/api/user/favorites", {
        method: "GET",
        headers,
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.favorites)) {
          setFavoriteIds(data.favorites);
        }
      }
    } catch (err) {
      console.warn("[favoriteStore] Error fetching favorites:", err);
    } finally {
      setIsLoaded(true);
    }
  }, [user]);

  useEffect(() => {
    refreshFavorites();

    if (typeof window === "undefined") return;
    const onChanged = () => {
      void refreshFavorites();
    };
    window.addEventListener(FAVORITES_CHANGED_EVENT, onChanged);
    window.addEventListener("storage", onChanged);
    return () => {
      window.removeEventListener(FAVORITES_CHANGED_EVENT, onChanged);
      window.removeEventListener("storage", onChanged);
    };
  }, [refreshFavorites]);

  const isFavorite = useCallback(
    (propertyId: string) => favoriteIds.includes(propertyId),
    [favoriteIds]
  );

  const toggleFavorite = useCallback(
    async (propertyOrId: Property | string) => {
      const id = typeof propertyOrId === "string" ? propertyOrId : propertyOrId.id;
      const alreadySaved = favoriteIds.includes(id);

      const nextFavorites = alreadySaved
        ? favoriteIds.filter((x) => x !== id)
        : [...favoriteIds, id];

      // Optimistic local state update
      setFavoriteIds(nextFavorites);

      // Guest: persist safely in localStorage (auto-merged into account on sign-in)
      if (!user) {
        writeGuestFavoriteIds(nextFavorites);
        trackEvent(alreadySaved ? "favorite_remove" : "favorite_add", { property_id: id, guest: true });
        notifyFavoritesChanged();
        return !alreadySaved;
      }

      // Authenticated user (Telegram OR Google): sync via server API
      try {
        trackEvent(alreadySaved ? "favorite_remove" : "favorite_add", {
          property_id: id,
          user_id: user.id,
        });
        const headers = await getApiAuthHeaders({ "Content-Type": "application/json" });
        const res = await fetch("/api/user/favorites", {
          method: alreadySaved ? "DELETE" : "POST",
          headers,
          credentials: "include",
          body: JSON.stringify({ property_id: id }),
        });

        if (!res.ok) {
          setFavoriteIds(favoriteIds);
          return alreadySaved;
        }
        const data = await res.json().catch(() => null);
        if (Array.isArray(data?.favorites)) {
          setFavoriteIds(data.favorites);
        }
        notifyFavoritesChanged();
        return !alreadySaved;
      } catch (err) {
        console.error("[favoriteStore] Exception syncing favorite:", err);
        setFavoriteIds(favoriteIds);
        return alreadySaved;
      }
    },
    [user, favoriteIds]
  );

  return {
    favoriteIds,
    favoritesCount: favoriteIds.length,
    isFavorite,
    toggleFavorite,
    isLoaded,
    refreshFavorites,
  };
}

export function getStoredFavoriteIds(): string[] {
  return readGuestFavoriteIds();
}
