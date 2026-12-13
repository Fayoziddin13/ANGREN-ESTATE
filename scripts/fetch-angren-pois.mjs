#!/usr/bin/env node
// Downloads every OpenStreetMap place in and around Angren (shops, cafés, schools,
// pharmacies, bus stops…) into data/angren-osm-pois.json. The site answers
// «Ближайшая инфраструктура» from this file, so a busy or banned public Overpass
// server can no longer leave the section empty.
//
//   node scripts/fetch-angren-pois.mjs          # refresh the file
//   node scripts/fetch-angren-pois.mjs --check  # only report what would change
//
// Exits 1 (and keeps the old file) when no mirror answers or the answer looks too small.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "data", "angren-osm-pois.json");

// Angren with a margin of more than 1 km on every side (south, west, north, east).
const BBOX = [40.95, 69.95, 41.1, 70.3];
const MIN_ELEMENTS = 200; // the city has ~600 useful places; far fewer means a broken answer

const MIRRORS = [
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.osm.jp/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

// Street furniture that says nothing about the neighbourhood (same list as the site).
const NOISE_AMENITIES = new Set([
  "bench", "parking", "parking_entrance", "parking_space", "bicycle_parking", "motorcycle_parking",
  "toilets", "waste_basket", "waste_disposal", "recycling", "drinking_water", "water_point",
  "fountain", "shelter", "grave_yard", "vending_machine", "telephone", "clock", "hunting_stand",
  "watering_place", "compressed_air", "loading_dock",
]);

const KEEP_TAGS = ["name", "name:uz", "name:ru", "name:en", "amenity", "shop", "leisure", "highway", "healthcare", "public_transport"];

const query = `[out:json][timeout:120][bbox:${BBOX.join(",")}];
(
  nwr[amenity];
  nwr[shop];
  nwr[leisure];
  node[highway=bus_stop];
  nwr[healthcare];
);
out center tags;`;

async function fetchFrom(url) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": "AngrenEstate-infrastructure-snapshot/1.0 (+https://angrenestate.uz)",
    },
    body: "data=" + encodeURIComponent(query),
    signal: AbortSignal.timeout(150_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("not JSON: " + text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 160));
  }
  if (!Array.isArray(data.elements)) throw new Error("no elements: " + JSON.stringify(data).slice(0, 160));
  return data;
}

function compact(data) {
  const out = [];
  const seen = new Set();
  for (const el of data.elements) {
    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    if (lat == null || lng == null) continue;
    const tags = el.tags || {};
    if (NOISE_AMENITIES.has((tags.amenity || "").toLowerCase()) && !tags.shop && !tags.leisure) continue;
    const id = `${(el.type || "node")[0]}${el.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const kept = {};
    for (const k of KEEP_TAGS) if (tags[k]) kept[k] = tags[k];
    out.push([id, Number(lat.toFixed(6)), Number(lng.toFixed(6)), kept]);
  }
  out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return out;
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  const errors = [];
  for (const url of MIRRORS) {
    try {
      const started = Date.now();
      const data = await fetchFrom(url);
      const elements = compact(data);
      console.log(`${url}: ${data.elements.length} raw, ${elements.length} kept, ${Date.now() - started} ms`);
      if (elements.length < MIN_ELEMENTS) {
        errors.push(`${url}: only ${elements.length} places`);
        continue;
      }
      const snapshot = {
        source: "OpenStreetMap",
        license: "ODbL 1.0 — © OpenStreetMap contributors",
        osmBase: data.osm3s?.timestamp_osm_base || null,
        bbox: BBOX,
        elements,
      };
      const previous = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
      const same = previous && JSON.stringify(previous.elements) === JSON.stringify(elements);
      if (same) {
        console.log("No change in places; file left as is.");
        return;
      }
      if (checkOnly) {
        console.log(`Would write ${elements.length} places (was ${previous?.elements?.length ?? 0}).`);
        return;
      }
      // One place per line keeps the git diff readable.
      const body =
        "{\n" +
        `  "source": ${JSON.stringify(snapshot.source)},\n` +
        `  "license": ${JSON.stringify(snapshot.license)},\n` +
        `  "osmBase": ${JSON.stringify(snapshot.osmBase)},\n` +
        `  "bbox": ${JSON.stringify(snapshot.bbox)},\n` +
        '  "elements": [\n' +
        elements.map((e) => "    " + JSON.stringify(e)).join(",\n") +
        "\n  ]\n}\n";
      writeFileSync(OUT, body);
      console.log(`Wrote ${elements.length} places to data/angren-osm-pois.json (OSM data of ${snapshot.osmBase}).`);
      return;
    } catch (err) {
      errors.push(`${url}: ${err.message}`);
      console.warn(`${url} failed: ${err.message}`);
    }
  }
  console.error("No Overpass mirror gave a usable answer; the old file is kept.\n" + errors.join("\n"));
  process.exit(1);
}

main();
