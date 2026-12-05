import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Globe, RefreshCw, ShieldCheck } from 'lucide-react';
import type { FleetGroupId, FleetStatusResponse, SanitizedPortalAccount } from '../types/fleet';
import { formatVnDateTime } from '../utils/formatters';
import {
  getConfiguredBackendUrl,
  getConnectionMode,
  setConfiguredBackendUrl,
  testPortalAccount,
  updatePortalAccount,
} from '../services/fleetApi';

interface PortalSettingsViewProps {
  accounts: SanitizedPortalAccount[];
  onFleetUpdated: (data: FleetStatusResponse) => void;
  onBackendConfigChanged?: () => Promise<void> | void;
}

interface AccountFormState {
  companyCode: string;
  username: string;
  password: string;
  apiToken: string;
}

export function PortalSettingsView({
  accounts,
  onFleetUpdated,
  onBackendConfigChanged,
}: PortalSettingsViewProps) {
  const [forms, setForms] = useState<Record<string, AccountFormState>>(() => {
    const init: Record<string, AccountFormState> = {};
    for (const acc of accounts) {
      init[acc.id] = {
        companyCode: acc.companyCode,
        username: acc.username,
        password: '',
        apiToken: '',
      };
    }
    return init;
  });

  useEffect(() => {
    setForms((prev) => {
      const next = { ...prev };
      for (const acc of accounts) {
        const existing = next[acc.id];
        if (!existing || (!existing.password && !existing.apiToken)) {
          next[acc.id] = {
            companyCode: acc.companyCode,
            username: acc.username,
            password: existing?.password ?? '',
            apiToken: existing?.apiToken ?? '',
          };
        }
      }
      return next;
    });
  }, [accounts]);

  const [busyId, setBusyId] = useState<FleetGroupId | null>(null);
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [backendUrlInput, setBackendUrlInput] = useState(() => getConfiguredBackendUrl());
  const [backendSaving, setBackendSaving] = useState(false);
  const [backendFeedback, setBackendFeedback] = useState<string | null>(null);
  const connectionMode = getConnectionMode();

  const updateField = (id: string, key: keyof AccountFormState, value: string) => {
    setForms((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] ?? { companyCode: '', username: '', password: '', apiToken: '' }),
        [key]: value,
      },
    }));
  };

  const handleSaveAndTest = async (acc: SanitizedPortalAccount) => {
    const form = forms[acc.id] ?? {
      companyCode: acc.companyCode,
      username: acc.username,
      password: '',
      apiToken: '',
    };

    setBusyId(acc.id);
    setFeedback((prev) => ({ ...prev, [acc.id]: { ok: true, text: 'Đang kiểm tra kết nối...' } }));

    try {
      const nextFleet = await updatePortalAccount(acc.id, {
        companyCode: form.companyCode,
        username: form.username,
        password: form.password || undefined,
        apiToken: form.apiToken || undefined,
      });
      onFleetUpdated(nextFleet);
      const updatedAcc = nextFleet.accounts.find((a) => a.id === acc.id);
      setFeedback((prev) => ({
        ...prev,
        [acc.id]: {
          ok: updatedAcc?.syncState === 'synced' || updatedAcc?.syncState === 'partial',
          text: updatedAcc?.syncMessage || 'Đã lưu cấu hình.',
        },
      }));
      // Clear temporary password/token inputs after saving
      setForms((prev) => ({
        ...prev,
        [acc.id]: { ...form, password: '', apiToken: '' },
      }));
    } catch (err: any) {
      setFeedback((prev) => ({
        ...prev,
        [acc.id]: { ok: false, text: err?.message || 'Lỗi lưu cấu hình.' },
      }));
    } finally {
      setBusyId(null);
    }
  };

  const handleTestOnly = async (acc: SanitizedPortalAccount) => {
    setBusyId(acc.id);
    try {
      const nextFleet = await testPortalAccount(acc.id);
      onFleetUpdated(nextFleet);
      const updatedAcc = nextFleet.accounts.find((a) => a.id === acc.id);
      setFeedback((prev) => ({
        ...prev,
        [acc.id]: {
          ok: updatedAcc?.syncState === 'synced' || updatedAcc?.syncState === 'partial',
          text: updatedAcc?.syncMessage || 'Đã kiểm tra xong.',
        },
      }));
    } catch (err: any) {
      setFeedback((prev) => ({
        ...prev,
        [acc.id]: { ok: false, text: err?.message || 'Lỗi kiểm tra kết nối.' },
      }));
    } finally {
      setBusyId(null);
    }
  };

  const handleApplyBackendUrl = async (nextUrl: string) => {
    setBackendSaving(true);
    setBackendFeedback(null);
    try {
      const saved = setConfiguredBackendUrl(nextUrl);
      setBackendUrlInput(saved);
      await onBackendConfigChanged?.();
      setBackendFeedback(
        saved
          ? `Đã kết nối tới máy chủ Backend: ${saved}`
          : 'Đã chuyển về chế độ chạy trực tiếp trên trình duyệt (GitHub Pages / Static).',
      );
    } finally {
      setBackendSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900">
              Cấu hình & Trạng thái 5 Tài khoản Định vị
            </h1>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              {connectionMode === 'static'
                ? 'Đang chạy ở chế độ trình duyệt tĩnh (GitHub Pages). Thông tin tài khoản được lưu cục bộ trên trình duyệt của bạn và đồng bộ trực tiếp tới CTMS, Adsun, Truc GPS.'
                : 'Mật khẩu và token được mã hóa AES-256-GCM trên máy chủ và không bao giờ gửi xuống trình duyệt. Để trống ô mật khẩu nếu muốn giữ mật khẩu hiện tại.'}
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 shrink-0">
            <ShieldCheck className="w-4 h-4" />
            <span>
              {connectionMode === 'static'
                ? 'Chế độ trình duyệt (GitHub Pages)'
                : 'Lưu trữ mã hóa phía máy chủ'}
            </span>
          </div>
        </div>

        {/* Remote Backend URL configuration for GitHub Pages */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-blue-700 shrink-0" />
              <h2 className="font-display text-sm font-bold text-slate-900">
                URL Máy chủ Backend (tùy chọn cho GitHub Pages)
              </h2>
            </div>
            <span className="text-[11px] font-medium text-slate-500">
              {connectionMode === 'backend'
                ? 'Đang dùng Backend API'
                : 'Đang dùng trình duyệt trực tiếp (CORS)'}
            </span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Trên GitHub Pages, các cổng CTMS (19 xe), Adsun (2 xe) và Truc GPS (3 xe) có thể đồng
            bộ trực tiếp từ trình duyệt. Nếu muốn đồng bộ thêm Viettel VTracking2 (xe 29E51730) và
            tra cứu Google Maps AI, hãy nhập URL máy chủ chạy <code className="font-mono">server.ts</code>{' '}
            (ví dụ Cloud Run / VPS).
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="url"
              value={backendUrlInput}
              onChange={(e) => setBackendUrlInput(e.target.value)}
              placeholder="https://your-backend-server.run.app (để trống để chạy trực tiếp)"
              className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={backendSaving}
                onClick={() => handleApplyBackendUrl(backendUrlInput)}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
              >
                {backendSaving ? 'Đang áp dụng...' : 'Áp dụng URL'}
              </button>
              {backendUrlInput && (
                <button
                  type="button"
                  disabled={backendSaving}
                  onClick={() => handleApplyBackendUrl('')}
                  className="px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  Xóa URL
                </button>
              )}
            </div>
          </div>
          {backendFeedback && (
            <p className="text-xs font-medium text-emerald-700">{backendFeedback}</p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4">
          {accounts.map((acc) => {
            const form = forms[acc.id] ?? {
              companyCode: acc.companyCode,
              username: acc.username,
              password: '',
              apiToken: '',
            };
            const isBusy = busyId === acc.id;
            const fb = feedback[acc.id];
            const isHealthy = acc.syncState === 'synced' || acc.syncState === 'partial';

            return (
              <section
                key={acc.id}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
              >
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100">
                  <div className="flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: acc.colorHex }}
                    />
                    <h2 className="font-display text-base font-bold text-slate-900">
                      {acc.name}
                    </h2>
                    <span className="text-xs text-slate-500">· {acc.providerLabel}</span>
                    <a
                      href={acc.portalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-blue-700 hover:underline ml-1"
                    >
                      <span>Mở cổng</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  <div className="flex items-center gap-2 text-xs tabular-nums">
                    <span
                      className={`font-semibold ${
                        isHealthy ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {acc.syncedCount}/{acc.plates.length} xe đã đồng bộ
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="text-slate-500">
                      Kiểm tra: {formatVnDateTime(acc.lastCheckedAt)}
                    </span>
                  </div>
                </div>

                {/* Live portal status message */}
                <div
                  className={`text-xs px-3.5 py-2.5 rounded-lg border ${
                    isHealthy
                      ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  {acc.syncMessage}
                </div>

                {/* Assigned 25-fleet BKS list */}
                <div className="text-xs text-slate-600">
                  <span className="font-medium text-slate-700">Danh sách BKS ({acc.plates.length} xe): </span>
                  <span className="font-mono text-slate-800">{acc.plates.join(', ')}</span>
                </div>

                {/* Form inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                  {acc.provider === 'ctms' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-600 block mb-1">
                        Mã công ty (CoName)
                      </label>
                      <input
                        type="text"
                        value={form.companyCode}
                        onChange={(e) => updateField(acc.id, 'companyCode', e.target.value)}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
                      />
                    </div>
                  )}

                  <div>
                    <label className="text-[11px] font-medium text-slate-600 block mb-1">
                      Tên đăng nhập
                    </label>
                    <input
                      type="text"
                      value={form.username}
                      onChange={(e) => updateField(acc.id, 'username', e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-medium text-slate-600 block mb-1">
                      Mật khẩu mới {acc.hasPassword ? '(đã lưu trên máy chủ)' : ''}
                    </label>
                    <input
                      type="password"
                      value={form.password}
                      onChange={(e) => updateField(acc.id, 'password', e.target.value)}
                      placeholder={acc.hasPassword ? '•••••••• (giữ nguyên nếu trống)' : 'Nhập mật khẩu'}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
                    />
                  </div>

                  <div className={acc.provider === 'ctms' ? '' : 'lg:col-span-2'}>
                    <label className="text-[11px] font-medium text-slate-600 block mb-1">
                      API Token / Cookie phiên (tùy chọn{acc.hasApiToken ? ' · đã lưu' : ''})
                    </label>
                    <input
                      type="password"
                      value={form.apiToken}
                      onChange={(e) => updateField(acc.id, 'apiToken', e.target.value)}
                      placeholder={
                        acc.provider === 'vtracking2'
                          ? 'Dán Token API hoặc Cookie VTracking2'
                          : 'Để trống nếu dùng đăng nhập chuẩn'
                      }
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="text-xs">
                    {fb && (
                      <span
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          fb.ok ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{fb.text}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleTestOnly(acc)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      <span>Kiểm tra lại</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveAndTest(acc)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                    >
                      <span>Lưu & Đồng bộ</span>
                    </button>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
