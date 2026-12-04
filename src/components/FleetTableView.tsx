import { useState } from 'react';
import { Download, FileSpreadsheet, History, MapPin, Search, X } from 'lucide-react';
import type {
  ContainerVehicle,
  FleetGroupId,
  SanitizedPortalAccount,
} from '../types/fleet';
import {
  exportFleetCsv,
  formatCoords,
  formatVnDateTime,
  getActivityTextColor,
  getVehiclePrimaryLocation,
  normalizePlate,
} from '../utils/formatters';
import { exportFleetExcel } from '../utils/excelExport';

interface FleetTableViewProps {
  vehicles: ContainerVehicle[];
  accounts: SanitizedPortalAccount[];
  onShowOnMap: (bks: string) => void;
  onShowHistory: (bks: string) => void;
}

export function FleetTableView({
  vehicles,
  accounts,
  onShowOnMap,
  onShowHistory,
}: FleetTableViewProps) {
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<FleetGroupId | 'all'>('all');

  const normQuery = normalizePlate(search);
  const rows = vehicles.filter((v) => {
    if (groupFilter !== 'all' && v.groupId !== groupFilter) return false;
    if (normQuery && !v.bks.includes(normQuery)) return false;
    return true;
  });

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-[1440px] mx-auto space-y-4">
        {/* Header & Controls */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900">
              Bảng tổng hợp vị trí 25 xe Container
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Tổng hợp dữ liệu trực tiếp từ 5 tài khoản thuộc 4 cổng định vị (CTMS, Adsun, Truc,
              Viettel VTracking2).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Lọc nhanh BKS..."
                className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg font-mono focus:outline-none focus:bg-white focus:border-blue-600"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Xóa tìm kiếm"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => exportFleetExcel(rows, accounts)}
              disabled={rows.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-700 text-white text-xs font-medium hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Xuất Excel (.xlsx · {rows.length} xe)</span>
            </button>

            <button
              type="button"
              onClick={() => exportFleetCsv(rows)}
              disabled={rows.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              <span>CSV</span>
            </button>
          </div>
        </div>

        {/* Group filter bar */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setGroupFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              groupFilter === 'all'
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            Tất cả ({vehicles.length})
          </button>
          {accounts.map((acc) => {
            const active = groupFilter === acc.id;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => setGroupFilter(acc.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: acc.colorHex }}
                />
                <span>{acc.name}</span>
                <span className={active ? 'text-slate-300' : 'text-slate-500'}>
                  {acc.syncedCount}/{acc.plates.length}
                </span>
              </button>
            );
          })}
        </div>

        {/* High-density Fleet Table */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-600">
                  <th className="py-3 px-4 w-12 text-right">STT</th>
                  <th className="py-3 px-4 whitespace-nowrap">BKS</th>
                  <th className="py-3 px-4 whitespace-nowrap">Nhóm xe / Cổng</th>
                  <th className="py-3 px-4 whitespace-nowrap">Trạng thái</th>
                  <th className="py-3 px-4 whitespace-nowrap text-right">Vận tốc</th>
                  <th className="py-3 px-4 whitespace-nowrap">Tọa độ (Lat, Lng)</th>
                  <th className="py-3 px-4 min-w-[260px]">Vị trí hiện tại</th>
                  <th className="py-3 px-4 whitespace-nowrap">Cập nhật thiết bị</th>
                  <th className="py-3 px-4 whitespace-nowrap text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500">
                      Không có xe nào khớp từ khóa tìm kiếm.
                    </td>
                  </tr>
                ) : (
                  rows.map((v, idx) => (
                    <tr key={v.bks} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 text-right font-mono text-slate-400 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                        {v.bks}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: v.groupColor }}
                          />
                          <span className="font-medium text-slate-800">{v.groupName}</span>
                          <span className="text-slate-400">·</span>
                          <span className="text-slate-500">{v.providerLabel}</span>
                        </div>
                      </td>
                      <td className={`py-3 px-4 whitespace-nowrap font-medium ${getActivityTextColor(v.activity)}`}>
                        {v.activityLabel}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-800 tabular-nums whitespace-nowrap">
                        {v.speedKmh !== null ? `${Math.round(v.speedKmh)} km/h` : '—'}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                        {formatCoords(v.lat, v.lng)}
                      </td>
                      <td className="py-3 px-4 text-slate-700 leading-relaxed max-w-md">
                        {getVehiclePrimaryLocation(v)}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                        {formatVnDateTime(v.deviceUpdatedAt)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onShowOnMap(v.bks)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-slate-100 text-slate-800 hover:bg-slate-200 font-medium cursor-pointer"
                          >
                            <MapPin className="w-3 h-3" />
                            <span>Bản đồ</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onShowHistory(v.bks)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 font-medium cursor-pointer"
                          >
                            <History className="w-3 h-3" />
                            <span>24h</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
