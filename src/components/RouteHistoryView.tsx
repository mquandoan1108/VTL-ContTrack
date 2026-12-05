import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  FileSpreadsheet,
  Globe,
  KeyRound,
  Pause,
  Play,
  RotateCcw,
  Search,
  Settings,
} from 'lucide-react';
import type {
  ContainerVehicle,
  FleetStatusResponse,
  SanitizedPortalAccount,
  VehicleHistoryResponse,
} from '../types/fleet';
import {
  formatCoords,
  formatDurationSec,
  formatVnDateTime,
} from '../utils/formatters';
import { exportVehicleHistoryExcel } from '../utils/excelExport';
import { MAX_HISTORY_RANGE_MS } from '../utils/historySampling';
import {
  fetchVehicleHistory,
  getConfiguredApiAccessKey,
  getConfiguredBackendUrl,
  getConnectionMode,
  setConfiguredApiAccessKey,
  setConfiguredBackendUrl,
  testBackendHealth,
  updatePortalAccount,
} from '../services/fleetApi';
import { FleetMap } from './FleetMap';

interface RouteHistoryViewProps {
  vehicles: ContainerVehicle[];
  accounts: SanitizedPortalAccount[];
  initialBks: string | null;
  onFleetUpdated?: (data: FleetStatusResponse) => void;
  onBackendConfigChanged?: () => Promise<void> | void;
  onOpenSettings?: () => void;
}

type PresetKey = '24h' | 'today' | '48h' | '7d' | '30d' | 'custom';
type RecoveryTab = 'quick-login' | 'backend';

const PAGE_STEP = 200;
const PLAYBACK_SPEEDS = [1, 64, 128, 256, 512] as const;
type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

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
  onFleetUpdated,
  onBackendConfigChanged,
  onOpenSettings,
}: RouteHistoryViewProps) {
  const defaultBks = initialBks || vehicles[0]?.bks || '29K04689';
  const [selectedBks, setSelectedBks] = useState(defaultBks);
  const [activePreset, setActivePreset] = useState<PresetKey>('24h');
  const [startInput, setStartInput] = useState(() =>
    toLocalInputValue(new Date(Date.now() - 24 * 3600 * 1000)),
  );
  const [endInput, setEndInput] = useState(() => toLocalInputValue(new Date()));

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyData, setHistoryData] = useState<VehicleHistoryResponse | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);

  const [playbackIdx, setPlaybackIdx] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(64);

  // Inline recovery states (Backend connector + Quick portal login)
  const activeAccount = accounts.find((acc) => acc.plates.includes(selectedBks)) ?? null;
  const connectionMode = getConnectionMode();
  const [recoveryTab, setRecoveryTab] = useState<RecoveryTab>(() =>
    activeAccount?.provider === 'vtracking2' || connectionMode === 'backend'
      ? 'backend'
      : 'quick-login',
  );

  const [backendUrlInput, setBackendUrlInput] = useState(() => getConfiguredBackendUrl());
  const [backendKeyInput, setBackendKeyInput] = useState(() => getConfiguredApiAccessKey());
  const [backendSaving, setBackendSaving] = useState(false);
  const [backendFeedback, setBackendFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [quickLoginForm, setQuickLoginForm] = useState({
    companyCode: activeAccount?.companyCode || '',
    username: activeAccount?.username || '',
    password: '',
    apiToken: '',
  });
  const [quickLoginBusy, setQuickLoginBusy] = useState(false);
  const [quickLoginFeedback, setQuickLoginFeedback] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  useEffect(() => {
    if (initialBks) {
      setSelectedBks(initialBks);
    }
  }, [initialBks]);

  // Sync quick-login prefilled metadata & default recovery tab when changing selected vehicle
  useEffect(() => {
    const acc = accounts.find((item) => item.plates.includes(selectedBks));
    setQuickLoginForm({
      companyCode: acc?.companyCode || '',
      username: acc?.username || '',
      password: '',
      apiToken: '',
    });
    setQuickLoginFeedback(null);
    setBackendFeedback(null);
    if (acc?.provider === 'vtracking2') {
      setRecoveryTab('backend');
    } else if (getConnectionMode() === 'static') {
      setRecoveryTab('quick-login');
    }
  }, [selectedBks, accounts]);

  const loadHistory = useCallback(
    async (bksToLoad: string, startStr: string, endStr: string) => {
      setLoading(true);
      setError(null);
      setIsPlaying(false);
      setPlaybackIdx(null);
      setVisibleLimit(PAGE_STEP);

      try {
        const sDate = fromLocalInputValue(startStr);
        const eDate = fromLocalInputValue(endStr);

        if (Number.isNaN(sDate.getTime()) || Number.isNaN(eDate.getTime())) {
          setError('Định dạng thời gian tra cứu không hợp lệ.');
          setHistoryData(null);
          return;
        }
        if (sDate >= eDate) {
          setError('Thời gian bắt đầu phải nhỏ hơn thời gian kết thúc.');
          setHistoryData(null);
          return;
        }
        if (eDate.getTime() - sDate.getTime() > MAX_HISTORY_RANGE_MS) {
          setError('Khoảng thời gian tra cứu hành trình tối đa là 31 ngày (1 tháng).');
          setHistoryData(null);
          return;
        }

        const data = await fetchVehicleHistory(bksToLoad, sDate, eDate);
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

  // Auto-load history when selectedBks changes via navigation or dropdown
  useEffect(() => {
    if (selectedBks) {
      loadHistory(selectedBks, startInput, endInput);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBks]);

  const handlePlaybackTick = useCallback((idx: number) => {
    setPlaybackIdx(idx);
  }, []);

  const handlePlaybackComplete = useCallback(() => {
    setIsPlaying(false);
  }, []);

  const applyPreset = (preset: Exclude<PresetKey, 'custom'>) => {
    const now = new Date();
    let start: Date;
    if (preset === 'today') {
      const vnNow = new Date(now.getTime() + 7 * 3600 * 1000);
      start = new Date(`${vnNow.toISOString().slice(0, 10)}T00:00:00+07:00`);
    } else if (preset === '24h') {
      start = new Date(now.getTime() - 24 * 3600 * 1000);
    } else if (preset === '48h') {
      start = new Date(now.getTime() - 48 * 3600 * 1000);
    } else if (preset === '7d') {
      start = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    } else {
      start = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    }
    const s = toLocalInputValue(start);
    const e = toLocalInputValue(now);
    setActivePreset(preset);
    setStartInput(s);
    setEndInput(e);
    loadHistory(selectedBks, s, e);
  };

  const handleConnectBackend = async () => {
    const trimmed = backendUrlInput.trim().replace(/\/+$/, '');
    if (!trimmed) {
      setBackendFeedback({ ok: false, text: 'Vui lòng nhập URL máy chủ Backend hợp lệ.' });
      return;
    }
    setBackendSaving(true);
    setBackendFeedback(null);
    try {
      setConfiguredApiAccessKey(backendKeyInput);
      const probe = await testBackendHealth(trimmed);
      if (!probe.ok) {
        setBackendFeedback({ ok: false, text: probe.message });
        return;
      }
      const saved = setConfiguredBackendUrl(trimmed);
      setBackendUrlInput(saved);
      await onBackendConfigChanged?.();
      setBackendFeedback({
        ok: true,
        text: 'Đã kết nối máy chủ Backend — đang tải lại hành trình...',
      });
      await loadHistory(selectedBks, startInput, endInput);
    } finally {
      setBackendSaving(false);
    }
  };

  const handleQuickPortalLogin = async () => {
    if (!activeAccount) return;
    setQuickLoginBusy(true);
    setQuickLoginFeedback(null);
    try {
      const nextFleet = await updatePortalAccount(activeAccount.id, {
        companyCode: quickLoginForm.companyCode,
        username: quickLoginForm.username,
        password: quickLoginForm.password || undefined,
        apiToken: quickLoginForm.apiToken || undefined,
      });
      onFleetUpdated?.(nextFleet);
      const updatedAcc = nextFleet.accounts.find((a) => a.id === activeAccount.id);
      setQuickLoginForm((prev) => ({ ...prev, password: '', apiToken: '' }));

      if (updatedAcc && (updatedAcc.syncState === 'synced' || updatedAcc.syncState === 'partial')) {
        setQuickLoginFeedback({
          ok: true,
          text: updatedAcc.syncMessage || 'Đăng nhập thành công — đang tải lại hành trình...',
        });
        await loadHistory(selectedBks, startInput, endInput);
      } else {
        setQuickLoginFeedback({
          ok: false,
          text: updatedAcc?.syncMessage || 'Không thể đăng nhập cổng định vị. Vui lòng kiểm tra lại thông tin.',
        });
      }
    } catch (err: any) {
      setQuickLoginFeedback({
        ok: false,
        text: err?.message || 'Đăng nhập nhanh thất bại.',
      });
    } finally {
      setQuickLoginBusy(false);
    }
  };

  const activeVehicle = vehicles.find((v) => v.bks === selectedBks);
  const activePoint =
    historyData && playbackIdx !== null ? historyData.points[playbackIdx] ?? null : null;

  const isDateValidationError = Boolean(
    error &&
      (error.includes('tối đa là 31 ngày') ||
        error.includes('nhỏ hơn thời gian kết thúc') ||
        error.includes('Định dạng thời gian')),
  );
  const hasHistoryAlert = !loading && Boolean(error || (historyData && !historyData.available));
  const showRecoveryPanel =
    hasHistoryAlert &&
    !isDateValidationError &&
    Boolean((historyData && !historyData.available) || connectionMode === 'static' || error);

  const presetItems: Array<{ key: Exclude<PresetKey, 'custom'>; label: string }> = [
    { key: '24h', label: '24 giờ qua' },
    { key: 'today', label: 'Hôm nay (00:00)' },
    { key: '48h', label: '48 giờ qua' },
    { key: '7d', label: '7 ngày qua' },
    { key: '30d', label: '30 ngày qua' },
  ];

  return (
    <div className="h-full flex flex-col lg:flex-row min-h-0 bg-[#faf8f8]">
      {/* Left Query & Timeline Panel */}
      <aside className="w-full lg:w-[420px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-[#e7e2e3] flex flex-col h-[52vh] lg:h-full min-h-0">
        <div className="p-4 border-b border-[#e7e2e3] space-y-3 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-base font-bold text-stone-900">
              Lịch sử hành trình
            </h1>
            {activeVehicle && (
              <span className="text-xs font-medium text-stone-500 truncate">
                {activeVehicle.groupName} · {activeVehicle.providerLabel}
              </span>
            )}
          </div>

          {/* BKS selector */}
          <div className="space-y-1">
            <label htmlFor="history-bks-select" className="text-xs font-medium text-stone-600 block">
              Chọn biển kiểm soát (25 xe Cont)
            </label>
            <select
              id="history-bks-select"
              value={selectedBks}
              onChange={(e) => setSelectedBks(e.target.value)}
              className="w-full px-3 py-2 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-sm font-mono font-semibold text-stone-900 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors cursor-pointer"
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

          {/* Quick presets up to 30 days */}
          <div className="flex flex-wrap items-center gap-1.5">
            {presetItems.map((item) => {
              const isSelected = activePreset === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => applyPreset(item.key)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                      : 'bg-stone-100 hover:bg-[#FDF2F4] text-stone-700 hover:text-[#7D1128]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* Custom Date Range (max 31 days) */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-stone-500 block mb-1">Từ thời điểm</label>
              <input
                type="datetime-local"
                value={startInput}
                onChange={(e) => {
                  setActivePreset('custom');
                  setStartInput(e.target.value);
                }}
                className="w-full px-2.5 py-1.5 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-800 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
              />
            </div>
            <div>
              <label className="text-[11px] text-stone-500 block mb-1">
                Đến thời điểm <span className="text-stone-400">(tối đa 1 tháng)</span>
              </label>
              <input
                type="datetime-local"
                value={endInput}
                onChange={(e) => {
                  setActivePreset('custom');
                  setEndInput(e.target.value);
                }}
                className="w-full px-2.5 py-1.5 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-800 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadHistory(selectedBks, startInput, endInput)}
              disabled={loading}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#7D1128] text-white text-xs font-medium hover:bg-[#610D1F] active:bg-[#4C0917] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{loading ? 'Đang tải hành trình...' : 'Tra cứu hành trình'}</span>
            </button>

            {historyData && historyData.available && historyData.points.length > 0 && (
              <button
                type="button"
                onClick={() => exportVehicleHistoryExcel(historyData)}
                title="Xuất lịch sử hành trình ra file Excel (.xlsx)"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#e7e2e3] text-stone-700 text-xs font-medium hover:bg-[#FDF2F4] hover:text-[#7D1128] hover:border-[#E2BCC4] transition-colors duration-150 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                <span>Xuất Excel</span>
              </button>
            )}
          </div>

          {/* Playback scrubber */}
          {historyData && historyData.points.length > 1 && (
            <div className="pt-2 border-t border-stone-100 space-y-2">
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
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#7D1128] text-white text-xs font-medium hover:bg-[#610D1F] active:bg-[#4C0917] transition-colors duration-150 cursor-pointer"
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
                    className="p-1.5 rounded-md bg-stone-100 text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] transition-colors duration-150 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>
                <span className="font-mono text-[11px] text-stone-600 tabular-nums">
                  Điểm {(playbackIdx ?? 0) + 1}/{historyData.points.length.toLocaleString('vi-VN')}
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
                className="w-full accent-[#7D1128] cursor-pointer"
              />

              {/* Playback speed selector */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-stone-500 shrink-0">
                  Tốc độ phát
                </span>
                <div className="flex items-center gap-1 flex-wrap justify-end">
                  {PLAYBACK_SPEEDS.map((spd) => {
                    const active = playbackSpeed === spd;
                    return (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => setPlaybackSpeed(spd)}
                        className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-medium tabular-nums transition-colors duration-150 cursor-pointer ${
                          active
                            ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                            : 'bg-stone-100 text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                        }`}
                      >
                        {spd}x
                      </button>
                    );
                  })}
                </div>
              </div>

              {activePoint && (
                <div className="text-xs text-stone-700 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg p-2.5 space-y-0.5 tabular-nums">
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="font-semibold text-stone-900">
                      {formatVnDateTime(activePoint.timestamp)}
                    </span>
                    <span className="text-emerald-700 font-medium">{activePoint.statusLabel}</span>
                  </div>
                  <div className="text-stone-600 truncate">
                    {activePoint.address || formatCoords(activePoint.lat, activePoint.lng)}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Chronological Segments / Points List OR Inline Recovery */}
        <div className="flex-1 overflow-y-auto divide-y divide-stone-100">
          {loading ? (
            <div className="p-4 space-y-2.5">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-14 bg-stone-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : hasHistoryAlert ? (
            <div className="p-4 space-y-3">
              {/* Alert message */}
              {error ? (
                <div className="p-3.5 text-xs text-[#7D1128] bg-[#FDF2F4] rounded-lg border border-[#EED0D6] leading-relaxed">
                  {error}
                </div>
              ) : (
                historyData &&
                !historyData.available && (
                  <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
                    <p className="font-semibold mb-1">Chưa thể đồng bộ hành trình</p>
                    <p>{historyData.message}</p>
                  </div>
                )
              )}

              {/* Inline quick connection / portal login card */}
              {showRecoveryPanel && (
              <div className="bg-[#faf8f8] border border-[#e7e2e3] rounded-xl p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-stone-900">
                    Khắc phục nhanh tại chỗ
                  </span>
                  {onOpenSettings && (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#7D1128] hover:text-[#610D1F] hover:underline cursor-pointer transition-colors"
                    >
                      <Settings className="w-3 h-3" />
                      <span>Mở Cài đặt cổng</span>
                    </button>
                  )}
                </div>

                {/* Recovery mode switch */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRecoveryTab('backend')}
                    className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer ${
                      recoveryTab === 'backend'
                        ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                        : 'bg-white border border-[#e7e2e3] text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                    }`}
                  >
                    <Globe className="w-3.5 h-3.5 shrink-0" />
                    <span>Gắn Backend</span>
                  </button>

                  {activeAccount && activeAccount.provider !== 'vtracking2' && (
                    <button
                      type="button"
                      onClick={() => setRecoveryTab('quick-login')}
                      className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer ${
                        recoveryTab === 'quick-login'
                          ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                          : 'bg-white border border-[#e7e2e3] text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                      }`}
                    >
                      <KeyRound className="w-3.5 h-3.5 shrink-0" />
                      <span>Đăng nhập cổng</span>
                    </button>
                  )}
                </div>

                {recoveryTab === 'backend' ? (
                  <div className="space-y-2.5">
                    <p className="text-[11px] text-stone-600 leading-relaxed">
                      Kết nối máy chủ Backend để tự động đăng nhập đủ 5 tài khoản (bao gồm Viettel VTracking2) mà không cần nhập lại mật khẩu.
                    </p>
                    <div>
                      <label className="text-[11px] font-medium text-stone-600 block mb-1">
                        URL Máy chủ Backend
                      </label>
                      <input
                        type="url"
                        value={backendUrlInput}
                        onChange={(e) => setBackendUrlInput(e.target.value)}
                        placeholder="https://conttrack-vn-backend.onrender.com"
                        className="w-full px-2.5 py-1.5 bg-white border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#7D1128] transition-colors"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-stone-600 block mb-1">
                        API Access Key (tùy chọn)
                      </label>
                      <input
                        type="password"
                        value={backendKeyInput}
                        onChange={(e) => setBackendKeyInput(e.target.value)}
                        placeholder="Để trống nếu không đặt key"
                        className="w-full px-2.5 py-1.5 bg-white border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#7D1128] transition-colors"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={backendSaving}
                      onClick={handleConnectBackend}
                      className="w-full px-3 py-2 rounded-lg bg-[#7D1128] text-white text-xs font-medium hover:bg-[#610D1F] active:bg-[#4C0917] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
                    >
                      {backendSaving ? 'Đang kiểm tra kết nối...' : 'Kiểm tra & Kết nối Backend'}
                    </button>
                    {backendFeedback && (
                      <p
                        className={`text-[11px] font-medium ${
                          backendFeedback.ok ? 'text-emerald-700' : 'text-[#7D1128]'
                        }`}
                      >
                        {backendFeedback.text}
                      </p>
                    )}
                  </div>
                ) : activeAccount ? (
                  <div className="space-y-2.5">
                    <p className="text-[11px] text-stone-600 leading-relaxed">
                      Đăng nhập trực tiếp nhóm{' '}
                      <strong className="text-stone-800">{activeAccount.name}</strong> ({activeAccount.providerLabel}) trên trình duyệt:
                    </p>
                    {activeAccount.provider === 'ctms' && (
                      <div>
                        <label className="text-[11px] font-medium text-stone-600 block mb-1">
                          Mã công ty (CoName)
                        </label>
                        <input
                          type="text"
                          value={quickLoginForm.companyCode}
                          onChange={(e) =>
                            setQuickLoginForm((prev) => ({ ...prev, companyCode: e.target.value }))
                          }
                          placeholder="Nhập mã công ty"
                          className="w-full px-2.5 py-1.5 bg-white border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#7D1128] transition-colors"
                        />
                      </div>
                    )}
                    <div>
                      <label className="text-[11px] font-medium text-stone-600 block mb-1">
                        Tên đăng nhập
                      </label>
                      <input
                        type="text"
                        value={quickLoginForm.username}
                        onChange={(e) =>
                          setQuickLoginForm((prev) => ({ ...prev, username: e.target.value }))
                        }
                        placeholder="Nhập tên đăng nhập"
                        className="w-full px-2.5 py-1.5 bg-white border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#7D1128] transition-colors"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-stone-600 block mb-1">
                        Mật khẩu
                      </label>
                      <input
                        type="password"
                        value={quickLoginForm.password}
                        onChange={(e) =>
                          setQuickLoginForm((prev) => ({ ...prev, password: e.target.value }))
                        }
                        placeholder="Nhập mật khẩu cổng định vị"
                        className="w-full px-2.5 py-1.5 bg-white border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#7D1128] transition-colors"
                      />
                    </div>
                    {activeAccount.provider !== 'ctms' && (
                      <div>
                        <label className="text-[11px] font-medium text-stone-600 block mb-1">
                          API Token (tùy chọn)
                        </label>
                        <input
                          type="password"
                          value={quickLoginForm.apiToken}
                          onChange={(e) =>
                            setQuickLoginForm((prev) => ({ ...prev, apiToken: e.target.value }))
                          }
                          placeholder="Để trống nếu đăng nhập bằng mật khẩu"
                          className="w-full px-2.5 py-1.5 bg-white border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#7D1128] transition-colors"
                        />
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={quickLoginBusy}
                      onClick={handleQuickPortalLogin}
                      className="w-full px-3 py-2 rounded-lg bg-[#7D1128] text-white text-xs font-medium hover:bg-[#610D1F] active:bg-[#4C0917] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
                    >
                      {quickLoginBusy ? 'Đang đăng nhập...' : 'Lưu & Tải hành trình ngay'}
                    </button>
                    {quickLoginFeedback && (
                      <p
                        className={`text-[11px] font-medium ${
                          quickLoginFeedback.ok ? 'text-emerald-700' : 'text-[#7D1128]'
                        }`}
                      >
                        {quickLoginFeedback.text}
                      </p>
                    )}
                  </div>
                ) : null}
              </div>
              )}
            </div>
          ) : historyData && historyData.segments.length > 0 ? (
            <>
              <div className="px-4 py-2 bg-[#faf8f8] text-[11px] text-stone-600 font-medium">
                {historyData.message}
              </div>
              {historyData.segments.slice(0, visibleLimit).map((seg, idx) => (
                <div key={idx} className="px-4 py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-semibold ${
                        seg.type === 'run' ? 'text-emerald-700' : 'text-stone-700'
                      }`}
                    >
                      {seg.label}
                    </span>
                    <span className="font-mono text-stone-500 tabular-nums">
                      {formatDurationSec(seg.durationSec)}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-stone-500 tabular-nums">
                    {formatVnDateTime(seg.startTime)} → {formatVnDateTime(seg.endTime)}
                  </div>
                  {(seg.distanceKm !== null || seg.maxSpeedKmh !== null) && (
                    <div className="text-[11px] text-stone-600 tabular-nums">
                      {seg.distanceKm !== null && <span>Quãng đường: {seg.distanceKm.toFixed(1)} km</span>}
                      {seg.avgSpeedKmh !== null && <span> · TB: {seg.avgSpeedKmh.toFixed(0)} km/h</span>}
                      {seg.maxSpeedKmh !== null && <span> · Tối đa: {seg.maxSpeedKmh} km/h</span>}
                    </div>
                  )}
                </div>
              ))}
              {historyData.segments.length > visibleLimit && (
                <div className="p-3 bg-white">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + PAGE_STEP)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#faf8f8] border border-[#e7e2e3] text-xs font-medium text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] hover:border-[#E2BCC4] transition-colors duration-150 cursor-pointer"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                    <span>
                      Xem thêm chặng hành trình ({(historyData.segments.length - visibleLimit).toLocaleString('vi-VN')} còn lại)
                    </span>
                  </button>
                </div>
              )}
            </>
          ) : historyData && historyData.points.length > 0 ? (
            <>
              <div className="px-4 py-2 bg-[#faf8f8] text-[11px] text-stone-600 font-medium">
                {historyData.message}
              </div>
              {historyData.points
                .slice()
                .reverse()
                .slice(0, visibleLimit)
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
                      className={`w-full text-left px-4 py-2.5 text-xs transition-colors duration-150 cursor-pointer ${
                        playbackIdx === origIdx ? 'bg-[#FDF2F4]' : 'hover:bg-[#faf8f8]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 tabular-nums">
                        <span className="font-mono font-medium text-stone-900">
                          {formatVnDateTime(pt.timestamp)}
                        </span>
                        <span className="text-stone-700">{pt.statusLabel}</span>
                      </div>
                      <p className="text-stone-600 truncate mt-0.5">
                        {pt.address || formatCoords(pt.lat, pt.lng)}
                      </p>
                    </button>
                  );
                })}
              {historyData.points.length > visibleLimit && (
                <div className="p-3 bg-white">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((prev) => prev + PAGE_STEP)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#faf8f8] border border-[#e7e2e3] text-xs font-medium text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] hover:border-[#E2BCC4] transition-colors duration-150 cursor-pointer"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                    <span>
                      Xem thêm mốc hành trình ({(historyData.points.length - visibleLimit).toLocaleString('vi-VN')} điểm cũ hơn)
                    </span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="p-6 text-center text-xs text-stone-500">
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
                  color: activeVehicle?.groupColor || '#7D1128',
                  points: historyData.points,
                  activeIndex: playbackIdx,
                  isPlaying,
                  playbackSpeed,
                  onPlaybackTick: handlePlaybackTick,
                  onPlaybackComplete: handlePlaybackComplete,
                }
              : null
          }
        />
      </div>
    </div>
  );
}
