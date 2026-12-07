"use client";

import React, { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { ensureMaplibreWorker } from "@/lib/maplibreWorker";
import { useLanguage } from "@/context/LanguageContext";
import { fetchJsonShared } from "@/lib/sharedFetch";
import {
  MapPin,
  Map as MapIcon,
  Layers,
  RotateCcw,
  Plus,
  Trash2,
  Check,
  Navigation,
  Compass,
} from "lucide-react";
import { ANGREN_CENTER, DEFAULT_ZOOM } from "../map/AngrenMap";

interface AdminLocationPickerProps {
  lat: number;
  lng: number;
  onChangeCoordinates: (coords: { lat: number; lng: number }) => void;
  polygonCoords: [number, number][];
  onChangePolygon: (coords: [number, number][]) => void;
  isLandOrYard?: boolean;
}

export function AdminLocationPicker({
  lat,
  lng,
  onChangeCoordinates,
  polygonCoords,
  onChangePolygon,
  isLandOrYard = false,
}: AdminLocationPickerProps) {
  const { locale } = useLanguage();
  const L = (uz: string, ru: string) => (locale === "uz" ? uz : ru);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const polygonMarkersRef = useRef<maplibregl.Marker[]>([]);

  const [mapMode, setMapMode] = useState<"standard" | "satellite">("standard");
  const [isDrawingPolygon, setIsDrawingPolygon] = useState<boolean>(false);

  // «Markaz / Центр» is the city centre set in Настройки → Конфигурация карты.
  const [centre, setCentre] = useState<{ lat: number; lng: number }>({ lat: 41.0116, lng: 70.08111 });
  useEffect(() => {
    fetchJsonShared("/api/content")
      .then(({ data: d }) => {
        const s = d?.content?.settings;
        const la = Number(s?.map_center_lat);
        const ln = Number(s?.map_center_lng);
        if (Number.isFinite(la) && Number.isFinite(ln) && la > 40 && la < 42 && ln > 69 && ln < 71) setCentre({ lat: la, lng: ln });
      })
      .catch(() => {});
  }, []);

  // Quick Angren district presets
  const presets = [
    { label: "Markaz", ru: "Центр", lat: centre.lat, lng: centre.lng },
    { label: "5-mavze", ru: "5-й массив", lat: 41.0125, lng: 70.138 },
    { label: "6-mavze", ru: "6-й массив", lat: 41.019, lng: 70.132 },
    { label: "7-mavze", ru: "7-й массив", lat: 41.024, lng: 70.126 },
    { label: "Dukent", ru: "Дукент", lat: 41.038, lng: 70.175 },
    { label: "Geolog", ru: "Геолог", lat: 41.008, lng: 70.155 },
    { label: "Yangiobod", ru: "Янгиобод", lat: 41.042, lng: 70.108 },
  ];

  // Initialize map
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const mapStyle: maplibregl.StyleSpecification = {
      version: 8,
      sources: {
        "standard-tiles": {
          type: "raster",
          tiles: [
            "https://a.tile.openstreetmap.org/{z}/{x}/{y}.png",
            "https://b.tile.openstreetmap.org/{z}/{x}/{y}.png",
            "https://c.tile.openstreetmap.org/{z}/{x}/{y}.png",
          ],
          tileSize: 256,
          attribution: '&copy; OpenStreetMap contributors',
        },
        "satellite-tiles": {
          type: "raster",
          tiles: [
            "https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
          ],
          tileSize: 256,
          attribution: '&copy; Esri Satellite',
        },
      },
      layers: [
        {
          id: "standard-layer",
          type: "raster",
          source: "standard-tiles",
          minzoom: 0,
          maxzoom: 19,
          layout: {
            visibility: mapMode === "standard" ? "visible" : "none",
          },
        },
        {
          id: "satellite-layer",
          type: "raster",
          source: "satellite-tiles",
          minzoom: 0,
          maxzoom: 19,
          layout: {
            visibility: mapMode === "satellite" ? "visible" : "none",
          },
        },
      ],
    };

    const initialCenter: [number, number] =
      lng && lat
        ? [lng, lat]
        : ANGREN_CENTER[0] > 50
        ? [ANGREN_CENTER[0], ANGREN_CENTER[1]]
        : [ANGREN_CENTER[1], ANGREN_CENTER[0]];

    ensureMaplibreWorker();
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: mapStyle,
      center: initialCenter,
      zoom: 14.5,
      attributionControl: false,
    });

    // Create Draggable Pin Marker
    const markerEl = document.createElement("div");
    markerEl.className =
      "cursor-grab active:cursor-grabbing p-1 rounded-full bg-[#167d4f] text-white shadow-2xl border-2 border-white ring-4 ring-[#167d4f]/40 transition-transform hover:scale-110";
    markerEl.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
        <circle cx="12" cy="10" r="3"/>
      </svg>
    `;

    const marker = new maplibregl.Marker({
      element: markerEl,
      draggable: true,
      anchor: "bottom",
    })
      .setLngLat(initialCenter)
      .addTo(map);

    marker.on("dragend", () => {
      const pos = marker.getLngLat();
      onChangeCoordinates({
        lat: Number(pos.lat.toFixed(6)),
        lng: Number(pos.lng.toFixed(6)),
      });
    });

    markerRef.current = marker;

    // Handle Map Clicks
    map.on("click", (e) => {
      const clickLng = Number(e.lngLat.lng.toFixed(6));
      const clickLat = Number(e.lngLat.lat.toFixed(6));

      if (isDrawingPolygon) {
        // Add vertex to polygon
        onChangePolygon([...polygonCoords, [clickLat, clickLng]]);
      } else {
        // Move main marker
        marker.setLngLat([clickLng, clickLat]);
        onChangeCoordinates({ lat: clickLat, lng: clickLng });
      }
    });

    // Setup GeoJSON Polygon Source & Layers
    map.on("load", () => {
      map.addSource("admin-polygon-source", {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: [],
        },
      });

      map.addLayer({
        id: "admin-polygon-fill",
        type: "fill",
        source: "admin-polygon-source",
        paint: {
          "fill-color": "#167d4f",
          "fill-opacity": 0.35,
        },
      });

      map.addLayer({
        id: "admin-polygon-line",
        type: "line",
        source: "admin-polygon-source",
        paint: {
          "line-color": "#167d4f",
          "line-width": 3,
          "line-dasharray": [2, 1],
        },
      });
    });

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update map layer on mapMode change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;

    if (map.getLayer("standard-layer") && map.getLayer("satellite-layer")) {
      map.setLayoutProperty(
        "standard-layer",
        "visibility",
        mapMode === "standard" ? "visible" : "none"
      );
      map.setLayoutProperty(
        "satellite-layer",
        "visibility",
        mapMode === "satellite" ? "visible" : "none"
      );
    }
  }, [mapMode]);

  // Sync marker when lat/lng props change externally
  useEffect(() => {
    if (markerRef.current && lat && lng) {
      markerRef.current.setLngLat([lng, lat]);
    }
  }, [lat, lng]);

  // Sync Polygon Layer on map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;

    const source = map.getSource("admin-polygon-source") as maplibregl.GeoJSONSource;
    if (!source) return;

    // Clean old polygon vertex markers
    polygonMarkersRef.current.forEach((m) => m.remove());
    polygonMarkersRef.current = [];

    if (polygonCoords.length >= 3) {
      const ring = polygonCoords.map(([pLat, pLng]) => [pLng, pLat]);
      // Close ring
      ring.push(ring[0]);

      source.setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [ring],
            },
            properties: {},
          },
        ],
      });
    } else {
      source.setData({
        type: "FeatureCollection",
        features: [],
      });
    }

    // Render vertex markers while drawing or inspecting
    if (isDrawingPolygon && polygonCoords.length > 0) {
      polygonCoords.forEach(([vLat, vLng], idx) => {
        const el = document.createElement("div");
        el.className =
          "flex h-5 w-5 items-center justify-center rounded-full bg-[#167d4f] text-white font-bold text-[10px] shadow-md border-2 border-white ring-2 ring-[#2db477]";
        el.innerText = `${idx + 1}`;

        const m = new maplibregl.Marker({ element: el, anchor: "center" })
          .setLngLat([vLng, vLat])
          .addTo(map);

        polygonMarkersRef.current.push(m);
      });
    }
  }, [polygonCoords, isDrawingPolygon]);

  const handleFlyToPreset = (pLat: number, pLng: number) => {
    if (!mapRef.current) return;
    mapRef.current.flyTo({
      center: [pLng, pLat],
      zoom: 15,
      duration: 600,
    });
    markerRef.current?.setLngLat([pLng, pLat]);
    onChangeCoordinates({ lat: pLat, lng: pLng });
  };

  const handleUndoVertex = () => {
    if (polygonCoords.length > 0) {
      onChangePolygon(polygonCoords.slice(0, -1));
    }
  };

  const handleClearPolygon = () => {
    onChangePolygon([]);
  };

  return (
    <div className="space-y-3">
      {/* Map Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-2xl bg-slate-100 border border-slate-200">
        {/* District Quick Selectors */}
        <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
          <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap mr-1">
            {L("Angren hududlari:", "Районы Ангрена:")}
          </span>
          {presets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => handleFlyToPreset(preset.lat, preset.lng)}
              className="px-2.5 py-1 rounded-xl bg-white hover:bg-[#eaf5f0]/40 hover:text-[#167d4f] text-[11px] font-bold text-slate-700 border border-slate-200/80 shadow-sm transition-colors whitespace-nowrap"
            >
              {locale === "uz" ? preset.label : preset.ru}
            </button>
          ))}
        </div>

        {/* Satellite Switcher */}
        <div className="flex items-center gap-1 bg-white p-1 rounded-xl border border-slate-200">
          <button
            type="button"
            onClick={() => setMapMode("standard")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
              mapMode === "standard"
                ? "bg-[#167d4f] text-white"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <MapIcon className="h-3 w-3" />
            <span>{L("Sxema", "Схема")}</span>
          </button>
          <button
            type="button"
            onClick={() => setMapMode("satellite")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
              mapMode === "satellite"
                ? "bg-[#167d4f] text-white"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Layers className="h-3 w-3" />
            <span>{L("Sun’iy yo‘ldosh", "Спутник")}</span>
          </button>
        </div>
      </div>

      {/* Interactive Map Canvas */}
      <div className="relative w-full h-80 sm:h-96 rounded-2xl overflow-hidden border-2 border-slate-200 shadow-inner">
        <div ref={containerRef} className="w-full h-full" />

        {/* Marker Drag Hint Overlay */}
        <div className="absolute top-3 left-3 z-10 pointer-events-none">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/90 backdrop-blur-md shadow-md border border-white/80 text-[11px] font-bold text-slate-700">
            <MapPin className="h-3.5 w-3.5 text-[#167d4f]" />
            <span>
              {isDrawingPolygon
                ? L("Xaritada bosing: nuqta qo‘shiladi", "Нажмите на карту: добавится точка")
                : L("Belgini suring yoki xaritani bosing", "Перетащите метку или нажмите на карту")}
            </span>
          </div>
        </div>

        {/* Polygon Toolbar overlay for houses/land */}
        {isLandOrYard && (
          <div className="absolute bottom-3 left-3 right-3 sm:right-auto z-10 flex flex-wrap items-center gap-2 pointer-events-auto">
            <button
              type="button"
              onClick={() => setIsDrawingPolygon(!isDrawingPolygon)}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold shadow-elevated transition-all ${
                isDrawingPolygon
                  ? "bg-amber-600 text-white ring-2 ring-amber-300"
                  : "bg-white text-slate-800 hover:bg-slate-50 border border-slate-200"
              }`}
            >
              <Compass className="h-3.5 w-3.5" />
              <span>
                {isDrawingPolygon ? L("Chizishni to‘xtatish", "Остановить рисование") : L("Polygon chizish", "Нарисовать полигон")}
              </span>
              {polygonCoords.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#eaf5f0] text-[#167d4f] text-[10px] font-extrabold">
                  {polygonCoords.length} {L("nuqta", "точ.")}
                </span>
              )}
            </button>

            {isDrawingPolygon && (
              <>
                <button
                  type="button"
                  onClick={handleUndoVertex}
                  disabled={polygonCoords.length === 0}
                  className="flex items-center gap-1 px-3 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold border border-slate-200 shadow-md disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{L("Bekor qilish", "Отменить")}</span>
                </button>
                <button
                  type="button"
                  onClick={handleClearPolygon}
                  disabled={polygonCoords.length === 0}
                  className="flex items-center gap-1 px-3 py-2 rounded-xl bg-white hover:bg-red-50 text-red-600 text-xs font-bold border border-slate-200 shadow-md disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{L("Tozalash", "Очистить")}</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Coordinates Readout & Manual Inputs */}
      <div className="grid grid-cols-2 gap-3 text-xs">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
          <label className="text-[11px] font-bold text-slate-500">
            {L("Kenglik (latitude):", "Широта (latitude):")}
          </label>
          <div className="font-mono font-black text-slate-800 text-xs sm:text-sm">
            {lat.toFixed(6)}
          </div>
        </div>
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
          <label className="text-[11px] font-bold text-slate-500">
            {L("Uzunlik (longitude):", "Долгота (longitude):")}
          </label>
          <div className="font-mono font-black text-slate-800 text-xs sm:text-sm">
            {lng.toFixed(6)}
          </div>
        </div>
      </div>
    </div>
  );
}
