"use client";

import React, { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { ensureMaplibreWorker } from "@/lib/maplibreWorker";

/**
 * The bot's «🗺 Xaritadan tanlash» Mini App: the seller taps where the property is (not where
 * they stand) and sends the point back to the bot with Telegram.WebApp.sendData — the bot
 * receives it as message.web_app_data. Works only when opened from the bot's keyboard button.
 */

const ANGREN = { lat: 41.0116, lng: 70.08111 };

type Lang = "uz" | "ru";
type Point = { lat: number; lng: number };

const TEXT = {
  uz: {
    hint: "Obyekt turgan joyni xaritada bosing",
    picked: "Belgilandi. Kerak bo‘lsa, nuqtani suring yoki boshqa joyni bosing.",
    send: "✅ Shu joyni tanlash",
    choose: "Avval xaritada joyni belgilang",
    map: "Xarita",
    satellite: "Sputnik",
    outside: "Bu sahifa Telegram botidagi «🗺 Xaritadan tanlash» tugmasi orqali ochilganda ishlaydi.",
  },
  ru: {
    hint: "Нажмите на карте, где находится объект",
    picked: "Отмечено. Если нужно, перетащите точку или нажмите в другом месте.",
    send: "✅ Выбрать это место",
    choose: "Сначала отметьте место на карте",
    map: "Карта",
    satellite: "Спутник",
    outside: "Эта страница работает, когда открыта кнопкой «🗺 Выбрать на карте» в Telegram-боте.",
  },
} as const;

function telegramApp(): any {
  return typeof window !== "undefined" ? (window as any).Telegram?.WebApp : null;
}

export function TelegramLocationPicker({ lang }: { lang: Lang }) {
  const t = TEXT[lang];
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const [point, setPoint] = useState<Point | null>(null);
  const [satellite, setSatellite] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const tg = telegramApp();
    try {
      tg?.ready?.();
      tg?.expand?.();
    } catch {
      /* outside Telegram */
    }
  }, []);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    ensureMaplibreWorker();
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: {
        version: 8,
        sources: {
          osm: {
            type: "raster",
            tiles: ["https://a.tile.openstreetmap.org/{z}/{x}/{y}.png", "https://b.tile.openstreetmap.org/{z}/{x}/{y}.png", "https://c.tile.openstreetmap.org/{z}/{x}/{y}.png"],
            tileSize: 256,
            attribution: "&copy; OpenStreetMap contributors",
          },
          sat: {
            type: "raster",
            tiles: ["https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
            tileSize: 256,
            attribution: "&copy; Esri",
          },
        },
        layers: [
          { id: "osm", type: "raster", source: "osm", maxzoom: 19 },
          { id: "sat", type: "raster", source: "sat", maxzoom: 19, layout: { visibility: "none" } },
        ],
      },
      center: [ANGREN.lng, ANGREN.lat],
      zoom: 12.5,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const place = (p: Point) => {
      setPoint(p);
      setNotice(null);
      if (!markerRef.current) {
        markerRef.current = new maplibregl.Marker({ color: "#d4a017", draggable: true }).setLngLat([p.lng, p.lat]).addTo(map);
        markerRef.current.on("dragend", () => {
          const ll = markerRef.current!.getLngLat();
          setPoint({ lat: ll.lat, lng: ll.lng });
        });
      } else markerRef.current.setLngLat([p.lng, p.lat]);
    };
    map.on("click", (e) => place({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      map.setLayoutProperty("osm", "visibility", satellite ? "none" : "visible");
      map.setLayoutProperty("sat", "visibility", satellite ? "visible" : "none");
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [satellite]);

  const send = () => {
    if (!point) {
      setNotice(t.choose);
      return;
    }
    const tg = telegramApp();
    const data = JSON.stringify({ lat: Number(point.lat.toFixed(6)), lng: Number(point.lng.toFixed(6)) });
    try {
      // Outside Telegram the script reports platform "unknown" and sendData does nothing.
      if (tg?.sendData && tg.platform && tg.platform !== "unknown") {
        tg.sendData(data); // closes the Mini App; the bot gets message.web_app_data
        return;
      }
    } catch {
      /* not opened from the keyboard button */
    }
    setNotice(t.outside);
  };

  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", background: "#0f172a" }}>
      <div style={{ padding: "10px 14px", color: "#fff", fontSize: 14, lineHeight: 1.35, background: "#111827" }}>
        <div style={{ fontWeight: 600 }}>📍 {t.hint}</div>
        {point ? <div style={{ opacity: 0.75, fontSize: 12, marginTop: 2 }}>{t.picked}</div> : null}
      </div>
      <div style={{ position: "relative", flex: 1 }}>
        <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />
        <div style={{ position: "absolute", top: 10, left: 10, display: "flex", borderRadius: 10, overflow: "hidden", boxShadow: "0 2px 8px rgba(0,0,0,.25)" }}>
          {[
            [false, t.map],
            [true, t.satellite],
          ].map(([sat, label]) => (
            <button
              key={String(label)}
              type="button"
              onClick={() => setSatellite(Boolean(sat))}
              style={{
                padding: "7px 12px",
                fontSize: 13,
                border: 0,
                background: satellite === sat ? "#d4a017" : "#fff",
                color: satellite === sat ? "#111" : "#333",
                fontWeight: 600,
              }}
            >
              {label as string}
            </button>
          ))}
        </div>
      </div>
      <div style={{ padding: "10px 14px calc(10px + env(safe-area-inset-bottom))", background: "#111827" }}>
        {notice ? <div style={{ color: "#fbbf24", fontSize: 13, marginBottom: 8 }}>{notice}</div> : null}
        <button
          type="button"
          onClick={send}
          style={{
            width: "100%",
            padding: "14px 16px",
            borderRadius: 12,
            border: 0,
            fontSize: 16,
            fontWeight: 700,
            background: point ? "#d4a017" : "#374151",
            color: point ? "#111" : "#9ca3af",
          }}
        >
          {t.send}
        </button>
      </div>
    </div>
  );
}
