import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fetchNearbyPOIsFromOverpass,
  MAX_INFRASTRUCTURE_RADIUS_METERS,
  summariesFromOSMPlaces,
} from "@/lib/infrastructureService";
import { snapshotCovers, snapshotInfrastructure, SNAPSHOT_PLACE_COUNT } from "@/lib/infrastructureSnapshot";

// Owner report 2026-12-13: «Ближайшая инфраструктура» loaded only sometimes and then vanished,
// because public Overpass mirrors were busy, broken or banned and the empty answer was cached.

const CENTRE = { lat: 41.0116, lng: 70.0811 }; // Angren centre

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Angren snapshot", () => {
  it("holds the city's places and covers a listing in Angren", () => {
    expect(SNAPSHOT_PLACE_COUNT).toBeGreaterThan(200);
    expect(snapshotCovers(CENTRE.lat, CENTRE.lng)).toBe(true);
    expect(snapshotCovers(41.31, 69.28)).toBe(false); // Tashkent: live Overpass instead
    expect(snapshotInfrastructure(41.31, 69.28, "ru")).toBeNull();
  });

  it("answers within 1 km, nearest first, without any network call", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const summaries = snapshotInfrastructure(CENTRE.lat, CENTRE.lng, "ru")!;
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(summaries.length).toBeGreaterThan(0);
    for (const s of summaries) {
      expect(s.count).toBe(s.items.length);
      for (const it of s.items) expect(it.distanceMeters).toBeLessThanOrEqual(MAX_INFRASTRUCTURE_RADIUS_METERS);
      const d = s.items.map((i) => i.distanceMeters);
      expect([...d].sort((a, b) => a - b)).toEqual(d);
    }
  });
});

describe("summariesFromOSMPlaces", () => {
  it("drops benches and far places, keeps names and categories", () => {
    const near = { lat: CENTRE.lat + 0.001, lng: CENTRE.lng };
    const summaries = summariesFromOSMPlaces(
      [
        { id: "n1", ...near, tags: { amenity: "pharmacy", name: "Dori-Darmon", "name:ru": "Аптека Дори-Дармон" } },
        { id: "n2", ...near, tags: { amenity: "bench" } },
        { id: "n3", lat: CENTRE.lat + 0.05, lng: CENTRE.lng, tags: { amenity: "school" } },
        { id: "n4", lat: CENTRE.lat + 0.002, lng: CENTRE.lng, tags: { amenity: "cafe" } },
      ],
      CENTRE.lat,
      CENTRE.lng,
      "ru"
    );
    const cats = summaries.map((s) => s.category);
    expect(cats).toEqual(["pharmacy", "restaurant"]);
    expect(summaries[0].items[0].nameRu).toBe("Аптека Дори-Дармон");
    expect(summaries[0].items[0].nameUz).toBe("Dori-Darmon");
  });
});

describe("live Overpass (outside Angren)", () => {
  const ok = (elements: unknown[]) =>
    new Response(JSON.stringify({ elements }), { status: 200, headers: { "Content-Type": "application/json" } });

  it("takes the first good mirror even when others are broken", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls++;
      if (calls === 1) return new Response("<html>Error: runtime error</html>", { status: 200 });
      if (calls === 2) return new Response('{"error":"banned"}', { status: 429 });
      return ok([{ type: "node", id: 7, lat: 41.3101, lon: 69.2801, tags: { amenity: "pharmacy" } }]);
    }));
    const res = await fetchNearbyPOIsFromOverpass(41.31, 69.28, "uz");
    expect(res).not.toBeNull();
    expect(res!.summaries[0].category).toBe("pharmacy");
  });

  it("tells 'nothing nearby' (empty) from 'not loaded' (null)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => ok([])));
    expect(await fetchNearbyPOIsFromOverpass(41.31, 69.28, "uz")).toEqual({ summaries: [], totalCount: 0 });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("busy", { status: 504 })));
    expect(await fetchNearbyPOIsFromOverpass(41.31, 69.28, "uz")).toBeNull();
  });
});

describe("route and section", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf-8");

  it("never caches a failure and answers Angren from the snapshot first", () => {
    const route = read("src/app/api/infrastructure/nearby/route.ts");
    expect(route).toContain('"Cache-Control": "no-store"');
    expect(route.indexOf("snapshotInfrastructure(")).toBeLessThan(route.indexOf("fetchNearbyPOIsFromOverpass("));
  });

  it("retries once and then offers a retry button instead of vanishing", () => {
    const section = read("src/components/property/PropertyInfrastructureSection.tsx");
    expect(section).toContain("load(1)");
    expect(section).toContain("!showEmptyState && !failed");
    expect(section).toContain("setAttempt((n) => n + 1)");
  });
});
