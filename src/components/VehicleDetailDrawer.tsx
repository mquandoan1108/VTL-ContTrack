import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  History,
  MapPin,
  Navigation,
  X,
} from 'lucide-react';
import type { ContainerVehicle, PlaceGroundingResponse } from '../types/fleet';
import {
  formatCompassHeading,
  formatCoords,
  formatVnDateTime,
  getActivityTextColor,
  getVehiclePrimaryLocation,
} from '../utils/formatters';

interface VehicleDetailDrawerProps {
  vehicle: ContainerVehicle | null;
  onClose: () => void;
  onOpenHistory: (bks: string) => void;
}

export function VehicleDetailDrawer({
  vehicle,
  onClose,
  onOpenHistory,
}: VehicleDetailDrawerProps) {
  const [copied, setCopied] = useState(false);
  const [groundingLoading, setGroundingLoading] = useState(false);
  const [groundingError, setGroundingError] = useState<string | null>(null);
  const [groundingData, setGroundingData] = useState<PlaceGroundingResponse | null>(null);

  // Reset grounding panel when vehicle changes
  useEffect(() => {
    setGroundingData(null);
    setGroundingError(null);
    setCopied(false);
  }, [vehicle?.bks]);

  if (!vehicle) return null;

  const hasCoords = vehicle.synced && vehicle.lat !== null && vehicle.lng !== null;

  const handleCopyCoords = async () => {
    if (!hasCoords) return;
    try {
      await navigator.clipboard.writeText(`${vehicle.lat}, ${vehicle.lng}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleLookupArea = async () => {
    if (!hasCoords || vehicle.lat === null || vehicle.lng === null) return;
    setGroundingLoading(true);
    setGroundingError(null);
    try {
      const res = await fetch('/api/maps/place-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bks: vehicle.bks,
          lat: vehicle.lat,
          lng: vehicle.lng,
          address: vehicle.address,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'Không tra cứu được thông tin Google Maps.');
      }
      setGroundingData(json as PlaceGroundingResponse);
    } catch (err: any) {
      setGroundingError(err?.message || 'Lỗi kết nối tra cứu địa điểm.');
    } finally {
      setGroundingLoading(false);
    }
  };

  return (
    <aside className="absolute bottom-3 left-3 right-3 max-h-[54vh] sm:bottom-auto sm:left-auto sm:top-3 sm:right-3 sm:w-[360px] sm:max-h-[calc(100%-155px)] z-20 bg-white/95 backdrop-blur-sm border border-slate-200 rounded-xl shadow-lg flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="w-3 h-3 rounded-full shrink-0"
              style={{ backgroundColor: vehicle.groupColor }}
            />
            <h2 className="font-mono text-lg font-bold text-slate-900 tabular-nums">
              {vehicle.bks}
            </h2>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 mt-1">
            <span className="font-medium text-slate-700">{vehicle.groupName}</span>
            <span aria-hidden="true">·</span>
            <span>{vehicle.providerLabel}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng chi tiết xe"
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Content */}
      <div className="p-4 space-y-4 flex-1 overflow-y-auto">
        {/* Status & Location */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className={`text-sm font-semibold ${getActivityTextColor(vehicle.activity)}`}>
              {vehicle.activityLabel}
            </span>
            {vehicle.statusDuration && (
              <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                {vehicle.statusDuration}
              </span>
            )}
          </div>
          <p className="text-sm text-slate-800 leading-relaxed">
            {getVehiclePrimaryLocation(vehicle)}
          </p>
          {vehicle.activity === 'lost_signal' && (
            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1 leading-relaxed">
              <p className="font-medium">
                Thiết bị ngừng truyền dữ liệu mới về cổng {vehicle.providerLabel}
                {vehicle.statusDuration ? ` (${vehicle.statusDuration})` : ''}.
              </p>
              <p className="text-rose-700">
                Gói dữ liệu cuối lúc {formatVnDateTime(vehicle.deviceUpdatedAt)}
                {vehicle.rawStatusText ? ` · Mã cổng: ${vehicle.rawStatusText}` : ''}.
              </p>
            </div>
          )}
        </div>

        {/* Telemetry Data Grid */}
        <div className="border-t border-slate-100 pt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
          <div className="col-span-2">
            <span className="text-slate-500 block">Tọa độ GPS (Lat, Lng)</span>
            <div className="mt-0.5 flex items-center justify-between gap-2">
              <span className="font-mono text-sm font-medium text-slate-900 tabular-nums">
                {formatCoords(vehicle.lat, vehicle.lng)}
              </span>
              {hasCoords && (
                <button
                  type="button"
                  onClick={handleCopyCoords}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 bg-slate-100 rounded hover:bg-slate-200 cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{copied ? 'Đã chép' : 'Sao chép'}</span>
                </button>
              )}
            </div>
          </div>

          <div>
            <span className="text-slate-500 block">Vận tốc</span>
            <span className="font-mono text-sm font-medium text-slate-900 tabular-nums mt-0.5 block">
              {vehicle.speedKmh !== null ? `${Math.round(vehicle.speedKmh)} km/h` : '—'}
            </span>
          </div>

          <div>
            <span className="text-slate-500 block">Hướng di chuyển</span>
            <span className="text-sm font-medium text-slate-900 mt-0.5 block">
              {formatCompassHeading(vehicle.headingDeg)}
            </span>
          </div>

          <div>
            <span className="text-slate-500 block">Tài xế</span>
            <span className="text-sm font-medium text-slate-900 mt-0.5 block truncate">
              {vehicle.driverName || '—'}
            </span>
          </div>

          <div>
            <span className="text-slate-500 block">Động cơ / Tín hiệu GPS</span>
            <span className="text-sm font-medium text-slate-900 mt-0.5 block">
              {vehicle.engineOn === null
                ? 'Chưa rõ'
                : vehicle.engineOn
                  ? 'Đang bật máy'
                  : 'Tắt máy'}
              {vehicle.gpsValid !== null && (
                <span className="text-xs text-slate-500 font-normal">
                  {' '}
                  · {vehicle.gpsValid ? 'GPS ổn' : 'Lỗi GPS'}
                </span>
              )}
            </span>
          </div>

          <div className="col-span-2">
            <span className="text-slate-500 block">Thời gian ghi nhận từ thiết bị</span>
            <span className="font-mono text-xs text-slate-800 tabular-nums mt-0.5 block">
              {formatVnDateTime(vehicle.deviceUpdatedAt)}
            </span>
          </div>

          <div className="col-span-2">
            <span className="text-slate-500 block">Lần đồng bộ máy chủ gần nhất</span>
            <span className="font-mono text-xs text-slate-800 tabular-nums mt-0.5 block">
              {formatVnDateTime(vehicle.syncedAt)}
            </span>
          </div>
        </div>

        {/* Actions */}
        <div className="border-t border-slate-100 pt-4 space-y-2.5">
          <button
            type="button"
            onClick={() => onOpenHistory(vehicle.bks)}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <History className="w-4 h-4" />
            <span>Xem lịch sử hành trình 24h</span>
          </button>

          {hasCoords && (
            <>
              <button
                type="button"
                onClick={handleLookupArea}
                disabled={groundingLoading}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-50 text-blue-800 border border-blue-200 text-xs font-medium hover:bg-blue-100 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <MapPin className="w-4 h-4" />
                <span>
                  {groundingLoading
                    ? 'Đang tra cứu Google Maps...'
                    : 'Tra cứu cảng, KCN & đường lân cận'}
                </span>
              </button>

              <a
                href={`https://www.google.com/maps/search/?api=1&query=${vehicle.lat},${vehicle.lng}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-white text-slate-700 border border-slate-200 text-xs font-medium hover:bg-slate-50 transition-colors"
              >
                <Navigation className="w-3.5 h-3.5" />
                <span>Mở tọa độ trên Google Maps</span>
                <ExternalLink className="w-3 h-3 text-slate-400" />
              </a>
            </>
          )}
        </div>

        {/* Gemini Maps Grounding Result */}
        {groundingError && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {groundingError}
          </div>
        )}

        {groundingData && (
          <div className="border-t border-slate-100 pt-4 space-y-3">
            <h3 className="text-xs font-semibold text-slate-900">
              Thông tin khu vực xác thực từ Google Maps
            </h3>
            <div className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
              {groundingData.summaryMarkdown}
            </div>
            {groundingData.places.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-medium text-slate-500">
                  Liên kết Google Maps tham chiếu:
                </div>
                <ul className="space-y-1.5">
                  {groundingData.places.map((p) => (
                    <li key={p.uri}>
                      <a
                        href={p.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs text-blue-700 hover:underline font-medium"
                      >
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        <span>{p.title}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
