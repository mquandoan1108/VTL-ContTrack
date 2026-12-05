import { useEffect, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, ExternalLink, Globe, RefreshCw, ShieldCheck } from 'lucide-react';
import type { FleetGroupId, FleetStatusResponse, SanitizedPortalAccount } from '../types/fleet';
import { formatVnDateTime } from '../utils/formatters';
import {
  getConfiguredApiAccessKey,
  getConfiguredBackendUrl,
  getConnectionMode,
  setConfiguredApiAccessKey,
  setConfiguredBackendUrl,
  testBackendHealth,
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
  const [backendKeyInput, setBackendKeyInput] = useState(() => getConfiguredApiAccessKey());
  const [backendSaving, setBackendSaving] = useState(false);
  const [backendFeedback, setBackendFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const connectionMode = getConnectionMode();
  const [showBackendPanel, setShowBackendPanel] = useState(() => connectionMode === 'static');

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
      const trimmed = nextUrl.trim().replace(/\/+$/, '');
      setConfiguredApiAccessKey(trimmed ? backendKeyInput : '');
      if (trimmed) {
        const probe = await testBackendHealth(trimmed);
        if (!probe.ok) {
          setBackendFeedback({ ok: false, text: probe.message });
          return;
        }
      }
      setConfiguredBackendUrl(trimmed);
      const effectiveUrl = getConfiguredBackendUrl();
      setBackendUrlInput(effectiveUrl);
      await onBackendConfigChanged?.();
      setBackendFeedback({
        ok: true,
        text: trimmed
          ? `Đã kết nối máy chủ Backend (${effectiveUrl}) — Tự động đăng nhập 5 tài khoản.`
          : effectiveUrl
            ? `Đã khôi phục kết nối Backend mặc định (${effectiveUrl}).`
            : 'Đã chuyển về chế độ kết nối nội bộ.',
      });
    } finally {
      setBackendSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#faf8f8] p-4 lg:p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="bg-white border border-[#e7e2e3] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-bold text-stone-900">
              Cấu hình & Trạng thái 5 Tài khoản Định vị
            </h1>
            <p className="text-xs text-stone-600 mt-1 leading-relaxed">
              {connectionMode === 'static'
                ? 'Chưa kết nối máy chủ Backend (đang dùng bản snapshot tĩnh lúc deploy). Để cả 5 tài khoản tự động đăng nhập và đồng bộ đủ 25/25 xe theo thời gian thực trên GitHub Pages, hãy gắn URL máy chủ Backend bên dưới hoặc đặt biến VITE_API_BASE_URL trong GitHub Repository Variables.'
                : 'Đã kết nối máy chủ Backend — cả 5 tài khoản tự động đăng nhập trên server (mật khẩu mã hóa AES-256-GCM, không gửi xuống trình duyệt). Để trống ô mật khẩu nếu muốn giữ mật khẩu hiện tại.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <ShieldCheck className="w-4 h-4" />
              <span>
                {connectionMode === 'static'
                  ? 'Chế độ tĩnh (chưa gắn Backend)'
                  : 'Tự động đăng nhập Backend (5/5)'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowBackendPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-100 hover:bg-[#FDF2F4] text-xs font-medium text-stone-700 hover:text-[#7D1128] transition-colors duration-150 cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5 text-[#7D1128]" />
              <span>URL Backend</span>
              {showBackendPanel ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Remote Backend URL configuration for GitHub Pages */}
        {showBackendPanel && (
          <div className="bg-white border border-[#e7e2e3] rounded-xl p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#7D1128] shrink-0" />
                <h2 className="font-display text-sm font-bold text-stone-900">
                  Kết nối Máy chủ Backend riêng (Cloud Run / Render / VPS)
                </h2>
              </div>
              <span className="text-[11px] font-medium text-stone-500">
                {connectionMode === 'backend'
                  ? 'Đang kết nối Backend API'
                  : 'Chưa gắn Backend URL'}
              </span>
            </div>
            <p className="text-xs text-stone-600 leading-relaxed">
              Deploy Backend bằng <code className="font-mono">Dockerfile</code> hoặc{' '}
              <code className="font-mono">render.yaml</code> có sẵn trong repo, sau đó khai báo biến{' '}
              <code className="font-mono">VITE_API_BASE_URL</code> trong GitHub Repository
              Variables để GitHub Pages tự động kết nối cho mọi người dùng, hoặc dán URL thử nhanh
              tại đây:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="url"
                value={backendUrlInput}
                onChange={(e) => setBackendUrlInput(e.target.value)}
                placeholder="https://conttrack-vn-backend.onrender.com"
                className="sm:col-span-2 px-3 py-2 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
              />
              <input
                type="password"
                value={backendKeyInput}
                onChange={(e) => setBackendKeyInput(e.target.value)}
                placeholder="API Access Key (nếu có)"
                className="px-3 py-2 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={backendSaving}
                onClick={() => handleApplyBackendUrl(backendUrlInput)}
                className="px-4 py-2 rounded-lg bg-[#7D1128] text-white text-xs font-medium hover:bg-[#610D1F] active:bg-[#4C0917] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
              >
                {backendSaving ? 'Đang kiểm tra...' : 'Kiểm tra & Kết nối Backend'}
              </button>
              {backendUrlInput && (
                <button
                  type="button"
                  disabled={backendSaving}
                  onClick={() => handleApplyBackendUrl('')}
                  className="px-3 py-2 rounded-lg bg-white border border-[#e7e2e3] text-xs font-medium text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] hover:border-[#E2BCC4] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
                >
                  Khôi phục mặc định
                </button>
              )}
            </div>
            {backendFeedback && (
              <p
                className={`text-xs font-medium ${
                  backendFeedback.ok ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {backendFeedback.text}
              </p>
            )}
          </div>
        )}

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
                className="bg-white border border-[#e7e2e3] rounded-xl p-5 space-y-4"
              >
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-stone-100">
                  <div className="flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: acc.colorHex }}
                    />
                    <h2 className="font-display text-base font-bold text-stone-900">
                      {acc.name}
                    </h2>
                    <span className="text-xs text-stone-500">· {acc.providerLabel}</span>
                    <a
                      href={acc.portalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-[#7D1128] hover:text-[#610D1F] hover:underline ml-1 transition-colors"
                    >
                      <span>Mở cổng</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                    {acc.hasPassword && (
                      <span className="font-medium text-emerald-700">
                        Đã đăng nhập tự động
                      </span>
                    )}
                    {acc.hasPassword && <span className="text-stone-300">·</span>}
                    <span
                      className={`font-semibold ${
                        isHealthy ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {acc.syncedCount}/{acc.plates.length} xe đã đồng bộ
                    </span>
                    <span className="text-stone-300">·</span>
                    <span className="text-stone-500">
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
                <div className="text-xs text-stone-600">
                  <span className="font-medium text-stone-700">Danh sách BKS ({acc.plates.length} xe): </span>
                  <span className="font-mono text-stone-800">{acc.plates.join(', ')}</span>
                </div>

                {/* Form inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                  {acc.provider === 'ctms' && (
                    <div>
                      <label className="text-[11px] font-medium text-stone-600 block mb-1">
                        Mã công ty (CoName)
                      </label>
                      <input
                        type="text"
                        value={form.companyCode}
                        onChange={(e) => updateField(acc.id, 'companyCode', e.target.value)}
                        placeholder="Nhập mã công ty"
                        className="w-full px-3 py-2 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
                      />
                    </div>
                  )}

                  <div>
                    <label className="text-[11px] font-medium text-stone-600 block mb-1">
                      Tên đăng nhập
                    </label>
                    <input
                      type="text"
                      value={form.username}
                      onChange={(e) => updateField(acc.id, 'username', e.target.value)}
                      placeholder="Nhập tên đăng nhập"
                      className="w-full px-3 py-2 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-medium text-stone-600 block mb-1">
                      Mật khẩu mới {acc.hasPassword ? '(đã lưu)' : ''}
                    </label>
                    <input
                      type="password"
                      value={form.password}
                      onChange={(e) => updateField(acc.id, 'password', e.target.value)}
                      placeholder={acc.hasPassword ? '•••••••• (giữ nguyên nếu trống)' : 'Nhập mật khẩu'}
                      className="w-full px-3 py-2 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
                    />
                  </div>

                  <div className={acc.provider === 'ctms' ? '' : 'lg:col-span-2'}>
                    <label className="text-[11px] font-medium text-stone-600 block mb-1">
                      API Token / Cookie phiên (tùy chọn{acc.hasApiToken ? ' · đã lưu' : ''})
                    </label>
                    <input
                      type="password"
                      value={form.apiToken}
                      onChange={(e) => updateField(acc.id, 'apiToken', e.target.value)}
                      placeholder={
                        acc.provider === 'vtracking2'
                          ? 'Dán Token API hoặc Cookie VTracking2'
                          : 'Tùy chọn (nếu có token)'
                      }
                      className="w-full px-3 py-2 bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-xs font-mono text-stone-900 placeholder:text-stone-400 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors"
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
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-[#e7e2e3] text-xs font-medium text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128] hover:border-[#E2BCC4] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      <span>Kiểm tra lại</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveAndTest(acc)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#7D1128] text-white text-xs font-medium hover:bg-[#610D1F] active:bg-[#4C0917] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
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
