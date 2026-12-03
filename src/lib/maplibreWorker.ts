import * as maplibregl from "maplibre-gl";

let configured = false;

/**
 * Points MapLibre GL v6's module worker explicitly to the self-hosted worker bundle,
 * preventing webpack bundle URLs from falling back to document HTML (MIME type mismatch).
 */
export function ensureMaplibreWorker(): void {
  if (configured || typeof window === "undefined") return;
  configured = true;
  if (typeof maplibregl.setWorkerUrl === "function") {
    maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
  }
}
