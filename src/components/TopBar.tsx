import { RefreshCw } from 'lucide-react';

export type AppView = 'map' | 'table' | 'history' | 'settings';

interface TopBarProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onSyncNow: () => void;
  isSyncing: boolean;
  countdownSec: number;
}

const NAV_ITEMS: { id: AppView; label: string }[] = [
  { id: 'map', label: 'Bản đồ tổng quan' },
  { id: 'table', label: 'Danh sách 25 xe' },
  { id: 'history', label: 'Lịch sử hành trình' },
  { id: 'settings', label: 'Cài đặt cổng' },
];

export function TopBar({
  activeView,
  onSelectView,
  onSyncNow,
  isSyncing,
  countdownSec,
}: TopBarProps) {
  return (
    <header className="shrink-0 bg-white border-b border-[#e7e2e3] px-3 sm:px-4 lg:px-6 flex flex-wrap md:flex-nowrap items-center justify-between md:gap-6 z-30">
      <div className="order-1 py-2 md:py-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5 min-w-0 shrink-0">
        <button
          type="button"
          onClick={() => onSelectView('map')}
          className="text-left font-display text-base sm:text-lg font-bold tracking-tight text-[#7D1128] hover:text-[#610D1F] transition-colors duration-150 whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7D1128]"
        >
          ContTrack VN
        </button>
        <span className="text-[11px] sm:text-xs font-medium text-[#15c955] drop-shadow-[0_0_6px_rgba(34,255,102,0.5)] whitespace-nowrap">
          Phát triển bởi Minh Quan Doan
        </span>
      </div>

      <nav
        aria-label="Điều hướng chính"
        className="order-3 md:order-2 w-full md:w-auto border-t border-stone-100 md:border-t-0 flex items-center justify-between md:justify-start gap-2 sm:gap-5 lg:gap-6 overflow-x-auto"
      >
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              className={`relative py-2.5 md:py-4 text-[11px] sm:text-xs md:text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#7D1128] ${
                active ? 'text-[#7D1128] font-semibold' : 'text-stone-600 hover:text-[#7D1128]'
              }`}
            >
              {item.label}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-0.5 bg-[#7D1128]"
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="order-2 md:order-3 flex items-center shrink-0 py-2 md:py-0">
        <button
          type="button"
          onClick={onSyncNow}
          disabled={isSyncing}
          className="inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg bg-[#7D1128] text-white text-xs font-medium hover:bg-[#610D1F] active:bg-[#4C0917] disabled:opacity-60 transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7D1128]"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
          <span>{isSyncing ? 'Đang đồng bộ...' : `Đồng bộ (${countdownSec}s)`}</span>
        </button>
      </div>
    </header>
  );
}
