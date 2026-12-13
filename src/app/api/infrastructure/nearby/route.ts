import { NextRequest, NextResponse } from "next/server";
import {
  getInfrastructureAround,
  fetchNearbyPOIsFromOverpass,
  MAX_INFRASTRUCTURE_RADIUS_METERS,
} from "@/lib/infrastructureService";
import { snapshotInfrastructure } from "@/lib/infrastructureSnapshot";
import { InfrastructureSummary } from "@/lib/types";

export const dynamic = "force-dynamic";
// Live Overpass (only for points outside the Angren snapshot) may take up to ~12 s.
export const maxDuration = 30;

type Source = "OpenStreetMap" | "verified_fallback";

interface NearbyResponse {
  success: boolean;
  source: Source;
  radiusMeters: number;
  summaries: InfrastructureSummary[];
  totalCount: number;
  message?: string;
  /** Nothing could be loaded: the client may retry. Never cached. */
  unavailable?: boolean;
}

// In-memory cache of good answers only (30 min). Key: lat_lng (4 decimals)_locale.
const cache = new Map<string, { data: NearbyResponse; expiresAt: number }>();
const CACHE_TTL_MS = 30 * 60 * 1000;

const GOOD_CACHE = "public, s-maxage=86400, stale-while-revalidate=604800";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const latParam = searchParams.get("lat");
    const lngParam = searchParams.get("lng");
    const locale = searchParams.get("locale") === "ru" ? "ru" : "uz";

    if (!latParam || !lngParam) {
      return NextResponse.json({ error: "Parameters lat and lng are required" }, { status: 400 });
    }

    const lat = parseFloat(latParam);
    const lng = parseFloat(lngParam);
    if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return NextResponse.json({ error: "Invalid coordinate values" }, { status: 400 });
    }

    const cacheKey = `${lat.toFixed(4)}_${lng.toFixed(4)}_${locale}`;
    const now = Date.now();
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return NextResponse.json(cached.data, { headers: { "Cache-Control": GOOD_CACHE } });
    }

    // 1. Angren: the saved OpenStreetMap places, no outside server needed.
    // 2. Elsewhere: live Overpass, first mirror to answer wins.
    let summaries: InfrastructureSummary[] | null = snapshotInfrastructure(lat, lng, locale);
    if (!summaries) {
      try {
        const live = await fetchNearbyPOIsFromOverpass(lat, lng, locale);
        summaries = live ? live.summaries : null;
      } catch (err) {
        console.warn("[api/infrastructure/nearby] Overpass failed:", err);
      }
    }

    const loaded = summaries !== null;
    let source: Source = "OpenStreetMap";
    // OpenStreetMap had nothing nearby, or could not be reached: the small verified list.
    if (!summaries || summaries.length === 0) {
      source = "verified_fallback";
      summaries = getInfrastructureAround(lat, lng, MAX_INFRASTRUCTURE_RADIUS_METERS, locale);
    }

    const totalCount = summaries.reduce((acc, s) => acc + s.count, 0);
    const data: NearbyResponse = {
      success: true,
      source,
      radiusMeters: MAX_INFRASTRUCTURE_RADIUS_METERS,
      summaries,
      totalCount,
      ...(totalCount === 0
        ? { message: locale === "uz" ? "1 km radiusda infratuzilma topilmadi." : "В радиусе 1 км инфраструктура не найдена." }
        : {}),
      ...(loaded ? {} : { unavailable: true }),
    };

    if (!loaded) {
      // A failure must not stick: no CDN or memory caching, so the next visit tries again.
      return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
    }

    cache.set(cacheKey, { data, expiresAt: now + CACHE_TTL_MS });
    return NextResponse.json(data, { headers: { "Cache-Control": GOOD_CACHE } });
  } catch (error) {
    console.error("[api/infrastructure/nearby] Internal error:", error);
    return NextResponse.json(
      { error: "Internal server error while searching infrastructure" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
