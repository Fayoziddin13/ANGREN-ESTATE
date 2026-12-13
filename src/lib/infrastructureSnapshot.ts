// Server only (the API route): the place list must not be bundled into pages.
import snapshot from "../../data/angren-osm-pois.json";
import {
  MAX_INFRASTRUCTURE_RADIUS_METERS,
  OSMPlace,
  summariesFromOSMPlaces,
} from "@/lib/infrastructureService";
import { InfrastructureSummary } from "@/lib/types";

/**
 * Angren's OpenStreetMap places, saved in the repository by
 * `node scripts/fetch-angren-pois.mjs` (refreshed monthly by a GitHub workflow).
 * Answering from this file needs no outside server, so the section never waits
 * on a busy Overpass mirror for a listing in Angren.
 */
type SnapshotFile = {
  osmBase: string | null;
  bbox: [number, number, number, number];
  elements: Array<[string, number, number, Record<string, string>]>;
};

const file = snapshot as unknown as SnapshotFile;

const places: OSMPlace[] = file.elements.map(([id, lat, lng, tags]) => ({ id, lat, lng, tags }));

// ~1 km in degrees at Angren's latitude, so a point is covered only if its whole circle is.
const LAT_MARGIN = MAX_INFRASTRUCTURE_RADIUS_METERS / 111_000;
const LNG_MARGIN = MAX_INFRASTRUCTURE_RADIUS_METERS / 84_000;

export const SNAPSHOT_OSM_BASE = file.osmBase;
export const SNAPSHOT_PLACE_COUNT = places.length;

/** True when the 1 km circle around the point lies inside the saved area. */
export function snapshotCovers(lat: number, lng: number): boolean {
  const [south, west, north, east] = file.bbox;
  return (
    places.length > 0 &&
    lat - LAT_MARGIN >= south &&
    lat + LAT_MARGIN <= north &&
    lng - LNG_MARGIN >= west &&
    lng + LNG_MARGIN <= east
  );
}

/** Places within 1 km from the saved file, or null when the point is outside it. */
export function snapshotInfrastructure(
  lat: number,
  lng: number,
  locale: "uz" | "ru"
): InfrastructureSummary[] | null {
  if (!snapshotCovers(lat, lng)) return null;
  return summariesFromOSMPlaces(places, lat, lng, locale);
}
