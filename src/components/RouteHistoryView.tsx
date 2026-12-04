import { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, Pause, Play, RotateCcw, Search } from 'lucide-react';
import type {
  ContainerVehicle,
  SanitizedPortalAccount,
  VehicleHistoryResponse,
} from '../types/fleet';
import {
  formatCoords,
  formatDurationSec,
  formatVnDateTime,
} from '../utils/formatters';
import { exportVehicleHistoryExcel } from '../utils/excelExport';
import { FleetMap } from './FleetMap';

interface RouteHistoryViewProps {
  vehicles: ContainerVehicle[];
  accounts: SanitizedPortalAccount[];
  initialBks: string | null;
}

function toLocalInputValue(d: Date): string {
  const vn = new Date(d.getTime() + 7 * 3600 * 1000);
  return vn.toISOString().slice(0, 16);
}

function fromLocalInputValue(val: string): Date {
  // Interpret YYYY-MM-DDTHH:mm as Asia/Ho_Chi_Minh (+07:00)
  return new Date(`${val}:00+07:00`);
}

export function RouteHistoryView({
  vehicles,
  accounts,
  initialBks,
}: RouteHistoryViewProps) {
  const defaultBks = initialBks || vehicles[0]?.bks || '29K04689';
  const [selectedBks, setSelectedBks] = useState(defaultBks);
  const [startInput, setStartInput] = useState(() =>
    toLocalInputValue(new Date(Date.now() - 24 * 3600 * 1000)),
  );
  const [endInput, setEndInput] = useState(() => toLocalInputValue(new Date()));

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyData, setHistoryData] = useState<VehicleHistoryResponse | null>(null);

  const [playbackIdx, setPlaybackIdx] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);

  useEffect(() => {
    if (initialBks) {
      setSelectedBks(initialBks);
    }
  }, [initialBks]);

  const loadHistory = useCallback(
    async (bksToLoad: string, startStr: string, endStr: string) => {
      setLoading(true);
      setError(null);
      setIsPlaying(false);
      setPlaybackIdx(null);

      try {
        const sDate = fromLocalInputValue(startStr);
        const eDate = fromLocalInputValue(endStr);
        const params = new URLSearchParams({
          startTime: sDate.toISOString(),
          endTime: eDate.toISOString(),
        });
        const res = await fetch(
          `/api/fleet/history/${encodeURIComponent(bksToLoad)}?${params.toString()}`,
        );
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.error || 'Không tải được lịch sử hành trình.');
        }
        const data = json as VehicleHistoryResponse;
        setHistoryData(data);
        if (data.points.length > 0) {
          setPlaybackIdx(data.points.length - 1);
        }
      } catch (err: any) {
        setError(err?.message || 'Lỗi khi tải lịch sử hành trình.');
        setHistoryData(null);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Auto-load 24h history when selectedBks changes via navigation or first open
  useEffect(() => {
    if (selectedBks) {
      loadHistory(selectedBks, startInput, endInput);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBks]);

  // Playback timer
  useEffect(() => {
    if (!isPlaying || !historyData || historyData.points.length === 0) return;
    const timer = setInterval(() => {
      setPlaybackIdx((prev) => {
        const len = historyData.points.length;
        if (prev === null || prev >= len - 1) {
          setIsPlaying(false);
          return len - 1;
        }
        return prev + 1;
      });
    }, 180);
    return () => clearInterval(timer);
  }, [isPlaying, historyData]);

  const applyPreset = (hours: number | 'today') => {
    const now = new Date();
    let start: Date;
    if (hours === 'today') {
      const vnNow = new Date(now.getTime() + 7 * 3600 * 1000);
      const vnMidnight = new Date(`${vnNow.toISOString().slice(0, 10)}T00:00:00+07:00`);
      start = vnMidnight;
    } else {
      start = new Date(now.getTime() - hours * 3600 * 1000);
    }
    const s = toLocalInputValue(start);
    const e = toLocalInputValue(now);
    setStartInput(s);
    setEndInput(e);
    loadHistory(selectedBks, s, e);
  };

  const activeVehicle = vehicles.find((v) => v.bks === selectedBks);
  const activePoint =
    historyData && playbackIdx !== null ? historyData.points[playbackIdx] ?? null : null;

  return (
    <div className="h-full flex flex-col lg:flex-row min-h-0 bg-slate-50">
      {/* Left Query & Timeline Panel */}
      <aside className="w-full lg:w-[420px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col h-[50vh] lg:h-full min-h-0">
        <div className="p-4 border-b border-slate-200 space-y-3 shrink-0">
          <div className="flex items-center justify-between">
            <h1 className="font-display text-base font-bold text-slate-900">
              Lịch sử hành trình
            </h1>
            {activeVehicle && (
              <span className="text-xs font-medium text-slate-500">
                {activeVehicle.groupName} · {activeVehicle.providerLabel}
              </span>
            )}
          </div>

          {/* BKS selector */}
          <div className="space-y-1">
            <label htmlFor="history-bks-select" className="text-xs font-medium text-slate-600 block">
              Chọn biển kiểm soát (25 xe Cont)
            </label>
            <select
              id="history-bks-select"
              value={selectedBks}
              onChange={(e) => setSelectedBks(e.target.value)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm font-mono font-semibold text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
            >
              {accounts.map((acc) => (
                <optgroup key={acc.id} label={`${acc.name} (${acc.providerLabel})`}>
                  {acc.plates.map((plate) => (
                    <option key={plate} value={plate}>
                      {plate} — {acc.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          {/* Quick presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => applyPreset(24)}
              className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-700 cursor-pointer"
            >
              24 giờ qua
            </button>
            <button
              type="button"
              onClick={() => applyPreset('today')}
              className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Hôm nay (00:00)
            </button>
            <button
              type="button"
              onClick={() => applyPreset(48)}
              className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-700 cursor-pointer"
            >
              48 giờ qua
            </button>
          </div>

          {/* Custom Date Range */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-500 block mb-1">Từ thời điểm</label>
              <input
                type="datetime-local"
                value={startInput}
                onChange={(e) => setStartInput(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-500 block mb-1">Đến thời điểm</label>
              <input
                type="datetime-local"
                value={endInput}
                onChange={(e) => setEndInput(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-800"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadHistory(selectedBks, startInput, endInput)}
              disabled={loading}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{loading ? 'Đang tải hành trình...' : 'Tra cứu hành trình'}</span>
            </button>

            {historyData && historyData.available && historyData.points.length > 0 && (
              <button
                type="button"
                onClick={() => exportVehicleHistoryExcel(historyData)}
                title="Xuất lịch sử hành trình ra file Excel (.xlsx)"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-700 text-white text-xs font-medium hover:bg-emerald-800 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Xuất Excel</span>
              </button>
            )}
          </div>

          {/* Playback scrubber */}
          {historyData && historyData.points.length > 1 && (
            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (!isPlaying && (playbackIdx === null || playbackIdx >= historyData.points.length - 1)) {
                        setPlaybackIdx(0);
                      }
                      setIsPlaying((p) => !p);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-700 text-white text-xs font-medium hover:bg-blue-800 cursor-pointer"
                  >
                    {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                    <span>{isPlaying ? 'Tạm dừng' : 'Phát lại'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      setPlaybackIdx(0);
                    }}
                    aria-label="Về điểm đầu"
                    className="p-1.5 rounded-md bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>
                <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                  Điểm {(playbackIdx ?? 0) + 1}/{historyData.points.length}
                </span>
              </div>

              <input
                type="range"
                min={0}
                max={historyData.points.length - 1}
                value={playbackIdx ?? 0}
                onChange={(e) => {
                  setIsPlaying(false);
                  setPlaybackIdx(Number(e.target.value));
                }}
                className="w-full accent-blue-700 cursor-pointer"
              />

              {activePoint && (
                <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5 space-y-0.5 tabular-nums">
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="font-semibold text-slate-900">
                      {formatVnDateTime(activePoint.timestamp)}
                    </span>
                    <span className="text-emerald-700 font-medium">{activePoint.statusLabel}</span>
                  </div>
                  <div className="text-slate-600 truncate">
                    {activePoint.address || formatCoords(activePoint.lat, activePoint.lng)}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Chronological Segments / Points List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {loading ? (
            <div className="p-4 space-y-2.5">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : error ? (
            <div className="p-5 text-xs text-rose-800 bg-rose-50 m-4 rounded-lg border border-rose-200">
              {error}
            </div>
          ) : historyData && !historyData.available ? (
            <div className="p-5 m-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
              <p className="font-semibold mb-1">Chưa thể đồng bộ hành trình</p>
              <p>{historyData.message}</p>
            </div>
          ) : historyData && historyData.segments.length > 0 ? (
            historyData.segments.map((seg, idx) => (
              <div key={idx} className="px-4 py-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-semibold ${
                      seg.type === 'run' ? 'text-emerald-700' : 'text-slate-700'
                    }`}
                  >
                    {seg.label}
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    {formatDurationSec(seg.durationSec)}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {formatVnDateTime(seg.startTime)} → {formatVnDateTime(seg.endTime)}
                </div>
                {(seg.distanceKm !== null || seg.maxSpeedKmh !== null) && (
                  <div className="text-[11px] text-slate-600 tabular-nums">
                    {seg.distanceKm !== null && <span>Quãng đường: {seg.distanceKm.toFixed(1)} km</span>}
                    {seg.avgSpeedKmh !== null && <span> · TB: {seg.avgSpeedKmh.toFixed(0)} km/h</span>}
                    {seg.maxSpeedKmh !== null && <span> · Tối đa: {seg.maxSpeedKmh} km/h</span>}
                  </div>
                )}
              </div>
            ))
          ) : historyData && historyData.points.length > 0 ? (
            historyData.points
              .slice()
              .reverse()
              .slice(0, 200)
              .map((pt, idx) => {
                const origIdx = historyData.points.length - 1 - idx;
                return (
                  <button
                    key={origIdx}
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      setPlaybackIdx(origIdx);
                    }}
                    className={`w-full text-left px-4 py-2.5 text-xs transition-colors cursor-pointer ${
                      playbackIdx === origIdx ? 'bg-blue-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 tabular-nums">
                      <span className="font-mono font-medium text-slate-900">
                        {formatVnDateTime(pt.timestamp)}
                      </span>
                      <span className="text-slate-700">{pt.statusLabel}</span>
                    </div>
                    <p className="text-slate-600 truncate mt-0.5">
                      {pt.address || formatCoords(pt.lat, pt.lng)}
                    </p>
                  </button>
                );
              })
          ) : (
            <div className="p-6 text-center text-xs text-slate-500">
              {historyData?.message || 'Không có dữ liệu hành trình trong khoảng thời gian đã chọn.'}
            </div>
          )}
        </div>
      </aside>

      {/* Right Map Area */}
      <div className="flex-1 min-h-0 relative">
        <FleetMap
          vehicles={vehicles}
          accounts={accounts}
          selectedBks={selectedBks}
          historyOverlay={
            historyData && historyData.points.length > 0
              ? {
                  bks: historyData.bks,
                  color: activeVehicle?.groupColor || '#1d4ed8',
                  points: historyData.points,
                  activeIndex: playbackIdx,
                }
              : null
          }
        />
      </div>
    </div>
  );
}
