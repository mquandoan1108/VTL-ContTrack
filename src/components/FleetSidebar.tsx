import { ChevronDown, ChevronUp, FileSpreadsheet, Search, X } from 'lucide-react';
import type {
  ContainerVehicle,
  FleetGroupId,
  SanitizedPortalAccount,
  VehicleActivityState,
} from '../types/fleet';
import {
  formatVnTimeOnly,
  getActivityTextColor,
  getVehiclePrimaryLocation,
  normalizePlate,
} from '../utils/formatters';
import { exportFleetExcel } from '../utils/excelExport';

interface FleetSidebarProps {
  vehicles: ContainerVehicle[];
  accounts: SanitizedPortalAccount[];
  searchQuery: string;
  onSearchChange: (q: string) => void;
  selectedGroup: FleetGroupId | 'all';
  onSelectGroup: (g: FleetGroupId | 'all') => void;
  selectedActivity: VehicleActivityState | 'all';
  onSelectActivity: (a: VehicleActivityState | 'all') => void;
  selectedBks: string | null;
  onSelectVehicle: (bks: string) => void;
  isLoading: boolean;
  isOpen: boolean;
  onToggleOpen: (next: boolean) => void;
  summary?: {
    total: number;
    synced: number;
    running: number;
    stopped: number;
    lostSignal: number;
    unsynced: number;
  };
}

const ACTIVITY_OPTIONS: { id: VehicleActivityState | 'all'; label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'running', label: 'Đang chạy' },
  { id: 'stopped', label: 'Đang đỗ' },
  { id: 'lost_signal', label: 'Mất tín hiệu' },
  { id: 'unsynced', label: 'Chưa đồng bộ' },
];

export function FleetSidebar({
  vehicles,
  accounts,
  searchQuery,
  onSearchChange,
  selectedGroup,
  onSelectGroup,
  selectedActivity,
  onSelectActivity,
  selectedBks,
  onSelectVehicle,
  isLoading,
  isOpen,
  onToggleOpen,
  summary,
}: FleetSidebarProps) {
  const normQuery = normalizePlate(searchQuery);

  const filtered = vehicles.filter((v) => {
    if (selectedGroup !== 'all' && v.groupId !== selectedGroup) return false;
    if (selectedActivity !== 'all') {
      if (selectedActivity === 'stopped') {
        if (v.activity !== 'stopped' && v.activity !== 'idle') return false;
      } else if (v.activity !== selectedActivity) {
        return false;
      }
    }
    if (normQuery && !v.bks.includes(normQuery)) return false;
    return true;
  });

  return (
    <aside
      aria-label="Tìm kiếm và danh sách 25 xe Cont"
      className="absolute top-3 left-3 z-20 w-[calc(100vw-24px)] sm:w-[382px] max-h-[calc(100%-24px)] flex flex-col pointer-events-none"
    >
      <div className="bg-white/95 backdrop-blur-sm border border-[#e7e2e3] rounded-xl shadow-lg pointer-events-auto flex flex-col overflow-hidden">
        {/* Floating Search Bar */}
        <div className="p-2.5 flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => {
                if (!isOpen) onToggleOpen(true);
              }}
              onChange={(e) => {
                onSearchChange(e.target.value);
                if (!isOpen) onToggleOpen(true);
              }}
              placeholder="Tìm BKS xe Cont (vd: 29K04689)..."
              aria-label="Tìm kiếm biển kiểm soát"
              className="w-full pl-9 pr-8 py-2 text-sm bg-[#faf8f8] border border-[#e7e2e3] rounded-lg text-stone-900 placeholder:text-stone-400 focus:outline-none focus:bg-white focus:border-[#7D1128] transition-colors font-mono"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Xóa tìm kiếm"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-stone-400 hover:text-[#7D1128] hover:bg-[#FDF2F4] transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => exportFleetExcel(filtered, accounts)}
            disabled={filtered.length === 0}
            aria-label="Xuất file Excel"
            title={`Xuất file Excel (${filtered.length} xe đang lọc)`}
            className="h-[38px] px-2.5 inline-flex items-center justify-center gap-1 rounded-lg bg-white hover:bg-[#FDF2F4] text-stone-700 hover:text-[#7D1128] border border-[#e7e2e3] hover:border-[#E2BCC4] disabled:opacity-40 transition-colors duration-150 cursor-pointer shrink-0 text-xs font-medium"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
            <span className="hidden sm:inline">Excel</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleOpen(!isOpen)}
            aria-expanded={isOpen}
            aria-label={isOpen ? 'Thu gọn danh sách xe' : 'Mở rộng danh sách xe'}
            title={isOpen ? 'Thu gọn danh sách xe' : 'Mở rộng danh sách xe'}
            className="h-[38px] px-2.5 inline-flex items-center justify-center rounded-lg bg-stone-100 hover:bg-[#FDF2F4] text-stone-700 hover:text-[#7D1128] border border-transparent hover:border-[#E2BCC4] transition-colors duration-150 cursor-pointer shrink-0"
          >
            {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>

        {/* Always-visible 1-line real fleet summary synced with activity filter */}
        {summary && (
          <div className="w-full px-3 py-1.5 border-t border-stone-100 bg-[#faf8f8] flex items-center justify-between gap-1.5 text-[11px] text-stone-600 tabular-nums">
            <div className="flex items-center flex-wrap gap-1 min-w-0">
              <button
                type="button"
                onClick={() => {
                  onSelectActivity('all');
                  if (!isOpen) onToggleOpen(true);
                }}
                className={`px-1.5 py-0.5 rounded font-medium transition-colors duration-150 cursor-pointer ${
                  selectedActivity === 'all'
                    ? 'bg-[#FDF2F4] text-[#7D1128]'
                    : 'text-stone-900 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                }`}
              >
                {summary.synced}/{summary.total} xe
              </button>
              <span aria-hidden="true" className="text-stone-300 select-none">
                ·
              </span>
              <button
                type="button"
                onClick={() => {
                  onSelectActivity(selectedActivity === 'running' ? 'all' : 'running');
                  if (!isOpen) onToggleOpen(true);
                }}
                className={`px-1.5 py-0.5 rounded font-medium transition-colors duration-150 cursor-pointer ${
                  selectedActivity === 'running'
                    ? 'bg-[#FDF2F4] text-[#7D1128]'
                    : 'text-emerald-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                }`}
              >
                {summary.running} chạy
              </button>
              <span aria-hidden="true" className="text-stone-300 select-none">
                ·
              </span>
              <button
                type="button"
                onClick={() => {
                  onSelectActivity(selectedActivity === 'stopped' ? 'all' : 'stopped');
                  if (!isOpen) onToggleOpen(true);
                }}
                className={`px-1.5 py-0.5 rounded font-medium transition-colors duration-150 cursor-pointer ${
                  selectedActivity === 'stopped'
                    ? 'bg-[#FDF2F4] text-[#7D1128]'
                    : 'text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                }`}
              >
                {summary.stopped} đỗ
              </button>
              {summary.lostSignal > 0 && (
                <>
                  <span aria-hidden="true" className="text-stone-300 select-none">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectActivity(selectedActivity === 'lost_signal' ? 'all' : 'lost_signal');
                      if (!isOpen) onToggleOpen(true);
                    }}
                    className={`px-1.5 py-0.5 rounded font-medium transition-colors duration-150 cursor-pointer ${
                      selectedActivity === 'lost_signal'
                        ? 'bg-[#FDF2F4] text-[#7D1128]'
                        : 'text-rose-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                    }`}
                  >
                    {summary.lostSignal} mất tín hiệu
                  </button>
                </>
              )}
              {summary.unsynced > 0 && (
                <>
                  <span aria-hidden="true" className="text-stone-300 select-none">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectActivity(selectedActivity === 'unsynced' ? 'all' : 'unsynced');
                      if (!isOpen) onToggleOpen(true);
                    }}
                    className={`px-1.5 py-0.5 rounded font-medium transition-colors duration-150 cursor-pointer ${
                      selectedActivity === 'unsynced'
                        ? 'bg-[#FDF2F4] text-[#7D1128]'
                        : 'text-amber-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                    }`}
                  >
                    {summary.unsynced} chưa đồng bộ
                  </button>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => onToggleOpen(!isOpen)}
              className="px-1.5 py-0.5 rounded text-[#7D1128] hover:bg-[#FDF2F4] font-semibold shrink-0 transition-colors duration-150 cursor-pointer"
            >
              {isOpen ? 'Ẩn' : 'Danh sách'}
            </button>
          </div>
        )}

        {/* Collapsible Filters + Vehicle List */}
        {isOpen && (
          <>
            <div className="px-3 py-2.5 border-t border-[#e7e2e3] space-y-2.5 shrink-0">
              {/* 5-group interactive filter tabs */}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => onSelectGroup('all')}
                  className={`px-2 py-1 rounded-md text-xs font-medium transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                    selectedGroup === 'all'
                      ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                      : 'bg-stone-100 text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                  }`}
                >
                  Tất cả ({vehicles.length})
                </button>
                {accounts.map((acc) => {
                  const active = selectedGroup === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => onSelectGroup(acc.id)}
                      className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#7D1128] text-white hover:bg-[#610D1F]'
                          : 'bg-stone-100 text-stone-700 hover:bg-[#FDF2F4] hover:text-[#7D1128]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: acc.colorHex }}
                      />
                      <span>{acc.name}</span>
                      <span className={active ? 'text-rose-100' : 'text-stone-500'}>
                        {acc.plates.length}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Activity segmented filter — fixed font-medium prevents width-jumping on active state */}
              <div className="flex items-center justify-between gap-0.5 bg-stone-100 p-1 rounded-lg overflow-x-auto no-scrollbar">
                {ACTIVITY_OPTIONS.map((opt) => {
                  const active = selectedActivity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSelectActivity(opt.id)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer ${
                        active
                          ? 'bg-white text-[#7D1128] shadow-xs ring-1 ring-[#E2BCC4]'
                          : 'text-stone-600 hover:text-[#7D1128] hover:bg-white/70'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scrollable BKS - Vị trí hiện tại */}
            <div className="max-h-[42vh] lg:max-h-[calc(100vh-285px)] overflow-y-auto border-t border-stone-100 divide-y divide-stone-100">
              {isLoading && vehicles.length === 0 ? (
                <div className="p-3.5 space-y-2.5">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className="h-14 bg-stone-100 rounded-lg animate-pulse" />
                  ))}
                </div>
              ) : filtered.length === 0 ? (
                <div className="p-6 text-center">
                  <p className="text-sm font-medium text-stone-800">Không tìm thấy xe phù hợp</p>
                  <p className="text-xs text-stone-500 mt-1">
                    Thử xóa bộ lọc hoặc nhập lại BKS trong danh sách 25 xe Cont.
                  </p>
                  {(searchQuery || selectedGroup !== 'all' || selectedActivity !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        onSearchChange('');
                        onSelectGroup('all');
                        onSelectActivity('all');
                      }}
                      className="mt-3 px-3 py-1.5 text-xs font-medium text-[#7D1128] bg-[#FDF2F4] border border-[#EED0D6] rounded-md hover:bg-[#F9E4E8] transition-colors duration-150 cursor-pointer"
                    >
                      Đặt lại bộ lọc
                    </button>
                  )}
                </div>
              ) : (
                filtered.map((v) => {
                  const selected = selectedBks === v.bks;
                  return (
                    <button
                      key={v.bks}
                      type="button"
                      onClick={() => onSelectVehicle(v.bks)}
                      className={`w-full text-left px-3.5 py-2.5 transition-colors duration-150 cursor-pointer block ${
                        selected ? 'bg-[#FDF2F4]' : 'hover:bg-[#faf8f8]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: v.groupColor }}
                          />
                          <span className="font-mono text-sm font-semibold text-stone-900 tabular-nums">
                            {v.bks}
                          </span>
                          <span className="text-xs text-stone-500 truncate">{v.groupName}</span>
                        </div>
                        <span
                          className={`text-xs font-medium shrink-0 tabular-nums ${getActivityTextColor(
                            v.activity,
                          )}`}
                        >
                          {v.activityLabel}
                        </span>
                      </div>

                      <p className="text-xs text-stone-700 mt-1 line-clamp-2 leading-relaxed">
                        {getVehiclePrimaryLocation(v)}
                      </p>

                      <div className="flex items-center gap-2 text-[11px] text-stone-500 mt-1 tabular-nums">
                        <span>{v.providerLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {v.deviceUpdatedAt
                            ? `Cập nhật ${formatVnTimeOnly(v.deviceUpdatedAt)}`
                            : 'Chưa có giờ thiết bị'}
                        </span>
                        {v.driverName && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{v.driverName}</span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
