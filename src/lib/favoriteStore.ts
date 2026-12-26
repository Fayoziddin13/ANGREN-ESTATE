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

const invalidated = new WeakSet<Event>();
const pending = new Map<string, Promise<string[]>>();
function loadFavorites(id: string) {
  const current = pending.get(id);
  if (current) return current;
  const request = getApiAuthHeaders().then(async headers => {
    const res = await fetch("/api/user/favorites", { headers, credentials: "include", cache: "no-store" });
    if (!res.ok) throw new Error("Favorites unavailable");
    const data = await res.json();
    return Array.isArray(data.favorites) ? data.favorites as string[] : [];
  }).finally(() => {
    if (pending.get(id) === request) pending.delete(id);
  });
  pending.set(id, request);
  return request;
}

export function useFavorites() {
  const { user } = useAuth();
  const id = user?.id;
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  useEffect(() => {
    let version = 0;
    setIsLoaded(false);
    setFavoriteIds([]);
    const refresh = async () => {
      const ticket = ++version;
      try {
        const ids = id ? await loadFavorites(String(id)) : readGuestFavoriteIds();
        if (ticket === version) setFavoriteIds(ids);
      } catch {
        // Retain the current list on transient failures.
      } finally {
        if (ticket === version) setIsLoaded(true);
      }
    };
    const onChange = (event: Event) => {
      if (event instanceof StorageEvent && id) return;
      if (id && !invalidated.has(event)) {
        invalidated.add(event);
        pending.delete(String(id));
      }
      void refresh();
    };
    void refresh();
    window.addEventListener(FAVORITES_CHANGED_EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      version++;
      window.removeEventListener(FAVORITES_CHANGED_EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, [id]);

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
    refreshFavorites: notifyFavoritesChanged,
  };
}

export function getStoredFavoriteIds(): string[] {
  return readGuestFavoriteIds();
}
