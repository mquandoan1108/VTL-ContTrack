import { useCallback, useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Compass, Layers, LocateFixed, Minus, Plus, SlidersHorizontal, X } from 'lucide-react';
import type {
  ContainerVehicle,
  RouteHistoryPoint,
  SanitizedPortalAccount,
} from '../types/fleet';
import { formatCoords, formatVnDateTime, getVehiclePrimaryLocation } from '../utils/formatters';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

export type MapMode = 'street' | 'satellite';

interface FleetMapProps {
  vehicles: ContainerVehicle[];
  accounts: SanitizedPortalAccount[];
  selectedBks: string | null;
  onSelectVehicle?: (bks: string) => void;
  historyOverlay?: {
    bks: string;
    color: string;
    points: RouteHistoryPoint[];
    activeIndex: number | null;
  } | null;
  legendOffsetLeftClass?: string;
  fitPadding?: { top: number; right: number; bottom: number; left: number };
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STREET_VECTOR_STYLE = 'https://tiles.openfreemap.org/styles/bright';

const SATELLITE_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    'esri-satellite': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: 'Imagery &copy; Esri',
    },
    'esri-labels': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 18,
    },
  },
  layers: [
    {
      id: 'esri-satellite-layer',
      type: 'raster',
      source: 'esri-satellite',
    },
    {
      id: 'esri-labels-layer',
      type: 'raster',
      source: 'esri-labels',
      paint: { 'raster-opacity': 0.9 },
    },
  ],
};

const OSM_FALLBACK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    },
  },
  layers: [{ id: 'osm-layer', type: 'raster', source: 'osm' }],
};

const ROUTE_SOURCE_ID = 'route-history-source';
const ROUTE_CASING_LAYER_ID = 'route-history-casing';
const ROUTE_LINE_LAYER_ID = 'route-history-line';

export function FleetMap({
  vehicles,
  accounts,
  selectedBks,
  onSelectVehicle,
  historyOverlay,
  legendOffsetLeftClass = 'left-3',
  fitPadding = { top: 64, right: 64, bottom: 64, left: 64 },
}: FleetMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const vehicleMarkersRef = useRef<Map<string, { marker: maplibregl.Marker; popup: maplibregl.Popup }>>(
    new Map(),
  );
  const historyEndpointMarkersRef = useRef<maplibregl.Marker[]>([]);
  const playbackMarkerRef = useRef<maplibregl.Marker | null>(null);
  const initialFitDoneRef = useRef(false);
  const fallbackAppliedRef = useRef(false);
  const streetStyleLoadedRef = useRef(false);
  const historyOverlayRef = useRef(historyOverlay);
  historyOverlayRef.current = historyOverlay;

  const [mapMode, setMapMode] = useState<MapMode>('street');
  const [bearing, setBearing] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);

  const getSafePadding = useCallback(
    (pad: { top: number; right: number; bottom: number; left: number }) => {
      const el = containerRef.current;
      if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) {
        return { top: 24, right: 24, bottom: 24, left: 24 };
      }
      const maxH = Math.floor(el.clientWidth * 0.42);
      const maxV = Math.floor(el.clientHeight * 0.35);
      return {
        top: Math.min(pad.top, maxV),
        bottom: Math.min(pad.bottom, maxV),
        left: Math.min(pad.left, maxH),
        right: Math.min(pad.right, maxH),
      };
    },
    [],
  );

  const syncRouteLayers = useCallback((map: maplibregl.Map) => {
    const overlay = historyOverlayRef.current;

    // Clean previous endpoint markers
    for (const m of historyEndpointMarkersRef.current) {
      m.remove();
    }
    historyEndpointMarkersRef.current = [];

    if (!map.isStyleLoaded()) return;

    if (map.getLayer(ROUTE_LINE_LAYER_ID)) map.removeLayer(ROUTE_LINE_LAYER_ID);
    if (map.getLayer(ROUTE_CASING_LAYER_ID)) map.removeLayer(ROUTE_CASING_LAYER_ID);
    if (map.getSource(ROUTE_SOURCE_ID)) map.removeSource(ROUTE_SOURCE_ID);

    if (!overlay || overlay.points.length === 0) return;

    const coords = overlay.points.map((p) => [p.lng, p.lat] as [number, number]);

    map.addSource(ROUTE_SOURCE_ID, {
      type: 'geojson',
      data: {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
      },
    });

    map.addLayer({
      id: ROUTE_CASING_LAYER_ID,
      type: 'line',
      source: ROUTE_SOURCE_ID,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': 7,
        'line-opacity': 0.9,
      },
    });

    map.addLayer({
      id: ROUTE_LINE_LAYER_ID,
      type: 'line',
      source: ROUTE_SOURCE_ID,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': overlay.color || '#7D1128',
        'line-width': 4,
        'line-opacity': 0.95,
      },
    });

    const first = overlay.points[0];
    const last = overlay.points[overlay.points.length - 1];

    const createDotEl = (bg: string, labelText: string) => {
      const el = document.createElement('div');
      el.style.cssText =
        'display:flex;flex-direction:column;align-items:center;pointer-events:auto;cursor:pointer;';
      el.innerHTML = `
        <span style="background:#7D1128;color:#fff;font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;margin-bottom:3px;white-space:nowrap;box-shadow:0 2px 6px rgba(80,14,28,0.28);">${labelText}</span>
        <span style="width:14px;height:14px;border-radius:9999px;background:${bg};border:2.5px solid #fff;box-shadow:0 2px 6px rgba(15,23,42,0.35);"></span>
      `;
      return el;
    };

    const startPopup = new maplibregl.Popup({ offset: 18, className: 'cont-popup' }).setHTML(
      `<div style="font-size:12px;"><strong>Điểm đầu (${escapeHtml(overlay.bks)})</strong><br/>${escapeHtml(
        formatVnDateTime(first.timestamp),
      )}<br/>${escapeHtml(first.address || formatCoords(first.lat, first.lng))}</div>`,
    );
    const startMarker = new maplibregl.Marker({
      element: createDotEl('#059669', 'Xuất phát'),
      anchor: 'bottom',
    })
      .setLngLat([first.lng, first.lat])
      .setPopup(startPopup)
      .addTo(map);

    const endPopup = new maplibregl.Popup({ offset: 18, className: 'cont-popup' }).setHTML(
      `<div style="font-size:12px;"><strong>Điểm cuối (${escapeHtml(overlay.bks)})</strong><br/>${escapeHtml(
        formatVnDateTime(last.timestamp),
      )}<br/>${escapeHtml(last.address || formatCoords(last.lat, last.lng))}</div>`,
    );
    const endMarker = new maplibregl.Marker({
      element: createDotEl('#dc2626', 'Điểm cuối'),
      anchor: 'bottom',
    })
      .setLngLat([last.lng, last.lat])
      .setPopup(endPopup)
      .addTo(map);

    historyEndpointMarkersRef.current = [startMarker, endMarker];
  }, []);

  // Initialize MapLibre GL map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: STREET_VECTOR_STYLE,
        center: [106.5, 16.5],
        zoom: 5.5,
        attributionControl: false,
        pitchWithRotate: false,
      });
    } catch (err: any) {
      setMapError(
        `Trình duyệt chưa hỗ trợ WebGL để hiển thị bản đồ vector (${err?.message || 'WebGL unavailable'}).`,
      );
      return;
    }

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    map.on('rotate', () => {
      setBearing(map.getBearing());
    });

    map.on('style.load', () => {
      if (!fallbackAppliedRef.current) {
        streetStyleLoadedRef.current = true;
      }
      setMapError(null);
      syncRouteLayers(map);
    });

    map.on('error', (e: maplibregl.ErrorEvent) => {
      const msg = String(e?.error?.message || '').toLowerCase();
      if (
        !fallbackAppliedRef.current &&
        !streetStyleLoadedRef.current &&
        (msg.includes('openfreemap') ||
          msg.includes('failed to fetch') ||
          msg.includes('network') ||
          msg.includes('load') ||
          msg.includes('status'))
      ) {
        fallbackAppliedRef.current = true;
        map.setStyle(OSM_FALLBACK_STYLE);
      }
    });

    mapRef.current = map;

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      for (const { marker } of vehicleMarkersRef.current.values()) {
        marker.remove();
      }
      vehicleMarkersRef.current.clear();
      for (const m of historyEndpointMarkersRef.current) {
        m.remove();
      }
      historyEndpointMarkersRef.current = [];
      if (playbackMarkerRef.current) {
        playbackMarkerRef.current.remove();
        playbackMarkerRef.current = null;
      }
      map.remove();
      mapRef.current = null;
    };
  }, [syncRouteLayers]);

  // Switch Street Vector vs Satellite
  const handleToggleMapMode = (nextMode: MapMode) => {
    if (nextMode === mapMode) return;
    setMapMode(nextMode);
    const map = mapRef.current;
    if (!map) return;
    if (nextMode === 'satellite') {
      map.setStyle(SATELLITE_STYLE);
    } else {
      fallbackAppliedRef.current = false;
      streetStyleLoadedRef.current = false;
      map.setStyle(STREET_VECTOR_STYLE);
    }
  };

  // Render live vehicle markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Clear existing vehicle markers
    for (const { marker } of vehicleMarkersRef.current.values()) {
      marker.remove();
    }
    vehicleMarkersRef.current.clear();

    if (historyOverlay) return;

    const bounds = new maplibregl.LngLatBounds();
    let validCount = 0;

    for (const v of vehicles) {
      if (!v.synced || v.lat === null || v.lng === null) continue;
      validCount++;
      bounds.extend([v.lng, v.lat]);

      const isSelected = selectedBks === v.bks;
      const isRunning = v.activity === 'running';
      const isLost = v.activity === 'lost_signal';
      const rotation = v.headingDeg ?? 0;

      const el = document.createElement('div');
      el.style.cssText = `display:flex;flex-direction:column;align-items:center;cursor:pointer;z-index:${
        isSelected ? 50 : isRunning ? 20 : 10
      };`;
      el.innerHTML = `
        <div style="
          background:${isSelected ? '#7D1128' : '#ffffff'};
          color:${isSelected ? '#ffffff' : '#1c1917'};
          border:1.5px solid ${isSelected ? '#7D1128' : v.groupColor};
          border-radius:6px;
          padding:2px 6px;
          font-family:'JetBrains Mono',monospace;
          font-size:11px;
          font-weight:600;
          line-height:1.25;
          white-space:nowrap;
          box-shadow:${
            isSelected
              ? '0 4px 12px rgba(125,17,40,0.34)'
              : '0 2px 6px rgba(28,25,23,0.16)'
          };
          display:flex;
          align-items:center;
          gap:4px;
        ">
          <span style="width:7px;height:7px;border-radius:9999px;background:${v.groupColor};display:inline-block;flex-shrink:0;"></span>
          <span>${escapeHtml(v.bks)}</span>
          ${
            isRunning
              ? `<span style="color:${isSelected ? '#6ee7b7' : '#059669'};font-size:10px;">${Math.round(
                  v.speedKmh ?? 0,
                )}</span>`
              : ''
          }
        </div>
        <div style="
          margin-top:2px;
          width:19px;
          height:19px;
          border-radius:9999px;
          background:${v.groupColor};
          border:2px solid #ffffff;
          box-shadow:0 2px 6px rgba(15,23,42,0.34);
          display:flex;
          align-items:center;
          justify-content:center;
          opacity:${isLost ? '0.68' : '1'};
        ">
          ${
            isRunning
              ? `<svg width="10" height="10" viewBox="0 0 24 24" fill="white" style="transform:rotate(${rotation}deg)"><path d="M12 2L19 21L12 17L5 21L12 2Z"/></svg>`
              : `<span style="width:6px;height:6px;border-radius:9999px;background:#ffffff;"></span>`
          }
        </div>
      `;

      const popupHtml = `
        <div style="min-width:210px;max-width:268px;font-size:12px;line-height:1.45;color:#0f172a;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;padding-right:16px;">
            <strong style="font-family:'JetBrains Mono',monospace;font-size:13px;">${escapeHtml(v.bks)}</strong>
            <span style="color:${v.groupColor};font-weight:600;">${escapeHtml(v.groupName)}</span>
          </div>
          <div style="color:#334155;margin-bottom:4px;">${escapeHtml(getVehiclePrimaryLocation(v))}</div>
          <div style="color:#64748b;font-size:11px;font-family:'JetBrains Mono',monospace;">
            ${escapeHtml(v.activityLabel)} · ${escapeHtml(formatCoords(v.lat, v.lng))}
          </div>
          <div style="color:#64748b;font-size:11px;margin-top:2px;">
            Cập nhật: ${escapeHtml(formatVnDateTime(v.deviceUpdatedAt))}
          </div>
        </div>
      `;

      const popup = new maplibregl.Popup({
        offset: 34,
        className: 'cont-popup',
        closeOnClick: false,
      }).setHTML(popupHtml);

      const marker = new maplibregl.Marker({
        element: el,
        anchor: 'bottom',
      })
        .setLngLat([v.lng, v.lat])
        .setPopup(popup)
        .addTo(map);

      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onSelectVehicle?.(v.bks);
      });

      if (isSelected) {
        marker.togglePopup();
      }

      vehicleMarkersRef.current.set(v.bks, { marker, popup });
    }

    if (!initialFitDoneRef.current && validCount > 0) {
      map.fitBounds(bounds, {
        padding: getSafePadding(fitPadding),
        maxZoom: 12,
        duration: 500,
      });
      initialFitDoneRef.current = true;
    }
  }, [vehicles, selectedBks, onSelectVehicle, historyOverlay, fitPadding, getSafePadding]);

  // Smooth flyTo when selected vehicle changes
  useEffect(() => {
    if (historyOverlay || !selectedBks || !mapRef.current) return;
    const v = vehicles.find((item) => item.bks === selectedBks);
    if (v && v.synced && v.lat !== null && v.lng !== null) {
      mapRef.current.flyTo({
        center: [v.lng, v.lat],
        zoom: Math.max(mapRef.current.getZoom(), 13.5),
        padding: getSafePadding(fitPadding),
        duration: 600,
      });
    }
  }, [selectedBks, vehicles, historyOverlay, fitPadding, getSafePadding]);

  // Update route history polyline & bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (map.isStyleLoaded()) {
      syncRouteLayers(map);
    }

    if (historyOverlay && historyOverlay.points.length > 0) {
      const bounds = new maplibregl.LngLatBounds();
      for (const p of historyOverlay.points) {
        bounds.extend([p.lng, p.lat]);
      }
      map.fitBounds(bounds, {
        padding: { top: 48, right: 48, bottom: 48, left: 48 },
        maxZoom: 14,
        duration: 550,
      });
    }
  }, [historyOverlay, syncRouteLayers]);

  // Update playback scrubber marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !historyOverlay || historyOverlay.activeIndex === null) {
      if (playbackMarkerRef.current) {
        playbackMarkerRef.current.remove();
        playbackMarkerRef.current = null;
      }
      return;
    }

    const pt = historyOverlay.points[historyOverlay.activeIndex];
    if (!pt) return;

    if (!playbackMarkerRef.current) {
      const el = document.createElement('div');
      el.style.cssText =
        'width:18px;height:18px;border-radius:9999px;background:#7D1128;border:3px solid #ffffff;box-shadow:0 2px 10px rgba(125,17,40,0.45);';
      playbackMarkerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([pt.lng, pt.lat])
        .addTo(map);
    } else {
      playbackMarkerRef.current.setLngLat([pt.lng, pt.lat]);
    }
  }, [historyOverlay]);

  const handleFitAll = () => {
    const map = mapRef.current;
    if (!map) return;

    if (historyOverlay && historyOverlay.points.length > 0) {
      const b = new maplibregl.LngLatBounds();
      for (const p of historyOverlay.points) b.extend([p.lng, p.lat]);
      map.fitBounds(b, { padding: { top: 48, right: 48, bottom: 48, left: 48 }, maxZoom: 14 });
      return;
    }

    const b = new maplibregl.LngLatBounds();
    let count = 0;
    for (const v of vehicles) {
      if (v.synced && v.lat !== null && v.lng !== null) {
        b.extend([v.lng, v.lat]);
        count++;
      }
    }
    if (count > 0) {
      map.fitBounds(b, { padding: getSafePadding(fitPadding), maxZoom: 12, duration: 500 });
    } else {
      map.flyTo({ center: [106.5, 16.5], zoom: 5.5 });
    }
  };

  return (
    <div className="relative w-full h-full min-h-[460px] bg-[#eae6de] overflow-hidden">
      <div ref={containerRef} className="w-full h-full" />

      {mapError && (
        <div className="absolute inset-x-4 top-20 z-30 max-w-md mx-auto bg-white border border-[#EED0D6] rounded-lg px-4 py-3 text-xs text-[#7D1128] shadow-md">
          {mapError}
        </div>
      )}

      {/* Right Control Stack (collapsed by default, opens on click) */}
      <div className="absolute bottom-5 right-3 z-20 flex flex-col items-end gap-2">
        {controlsOpen && (
          <div className="flex flex-col items-end gap-2 animate-[fadeIn_150ms_ease-out]">
            {/* Street / Satellite quick toggle card */}
            <div
              role="group"
              aria-label="Chế độ hiển thị bản đồ"
              className="bg-white/95 backdrop-blur-sm border border-[#e7e2e3] rounded-lg p-1 shadow-md flex items-center gap-1"
            >
              <button
                type="button"
                onClick={() => handleToggleMapMode('street')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                  mapMode === 'street'
                    ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                    : 'text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Đường phố</span>
              </button>
              <button
                type="button"
                onClick={() => handleToggleMapMode('satellite')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                  mapMode === 'satellite'
                    ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                    : 'text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                }`}
              >
                <span>Vệ tinh</span>
              </button>
            </div>

            {/* Fit all + Compass + Zoom +/- */}
            <div className="flex flex-col bg-white/95 backdrop-blur-sm border border-[#e7e2e3] rounded-lg shadow-md overflow-hidden">
              <button
                type="button"
                onClick={handleFitAll}
                title={historyOverlay ? 'Toàn tuyến hành trình' : 'Về toàn đội xe'}
                aria-label={historyOverlay ? 'Toàn tuyến hành trình' : 'Về toàn đội xe'}
                className="w-9 h-9 flex items-center justify-center text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] border-b border-[#e7e2e3] transition-colors duration-150 cursor-pointer"
              >
                <LocateFixed className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => mapRef.current?.resetNorth({ duration: 300 })}
                title="Xoay hướng Bắc"
                aria-label="Xoay hướng Bắc"
                className="w-9 h-9 flex items-center justify-center text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] border-b border-[#e7e2e3] transition-colors duration-150 cursor-pointer"
              >
                <Compass
                  className="w-4 h-4 transition-transform"
                  style={{ transform: `rotate(${-bearing}deg)` }}
                />
              </button>
              <button
                type="button"
                onClick={() => mapRef.current?.zoomIn({ duration: 220 })}
                title="Phóng to"
                aria-label="Phóng to"
                className="w-9 h-9 flex items-center justify-center text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] border-b border-[#e7e2e3] transition-colors duration-150 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => mapRef.current?.zoomOut({ duration: 220 })}
                title="Thu nhỏ"
                aria-label="Thu nhỏ"
                className="w-9 h-9 flex items-center justify-center text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] transition-colors duration-150 cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setControlsOpen((prev) => !prev)}
          aria-expanded={controlsOpen}
          aria-label={controlsOpen ? 'Ẩn công cụ bản đồ' : 'Mở công cụ bản đồ'}
          title={controlsOpen ? 'Ẩn công cụ bản đồ' : 'Công cụ bản đồ'}
          className={`w-10 h-10 rounded-xl border shadow-md flex items-center justify-center transition-colors duration-150 cursor-pointer ${
            controlsOpen
              ? 'bg-[#7D1128] text-white border-[#7D1128] hover:bg-[#610D1F]'
              : 'bg-white/95 backdrop-blur-sm text-stone-700 border-[#e7e2e3] hover:bg-[#FDF2F4] hover:text-[#7D1128] hover:border-[#E2BCC4]'
          }`}
        >
          {controlsOpen ? (
            <X className="w-4 h-4" />
          ) : (
            <SlidersHorizontal className="w-4 h-4" />
          )}
        </button>
      </div>

      {/* Bottom 5-group color legend (hidden in history mode) */}
      {!historyOverlay && (
        <div
          className={`hidden md:block absolute bottom-6 ${legendOffsetLeftClass} z-10 bg-white/95 backdrop-blur-sm border border-[#e7e2e3] rounded-lg px-3.5 py-2 shadow-md transition-all duration-200`}
        >
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-stone-700 tabular-nums">
            {accounts.map((acc) => (
              <div key={acc.id} className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: acc.colorHex }}
                />
                <span className="font-medium text-stone-800">{acc.name}</span>
                <span className="text-stone-500">
                  ({acc.syncedCount}/{acc.plates.length})
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
