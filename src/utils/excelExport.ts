import * as XLSX from 'xlsx';
import type {
  ContainerVehicle,
  SanitizedPortalAccount,
  VehicleHistoryResponse,
} from '../types/fleet';
import {
  formatCoords,
  formatDurationSec,
  getVehiclePrimaryLocation,
} from './formatters';

function getVnDateParts(iso: string | null | undefined): {
  dateStr: string;
  timeStr: string;
  dateTimeStr: string;
} {
  if (!iso) return { dateStr: '—', timeStr: '—', dateTimeStr: '—' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { dateStr: iso, timeStr: '', dateTimeStr: iso };
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .formatToParts(d)
    .reduce<Record<string, string>>((acc, p) => {
      acc[p.type] = p.value;
      return acc;
    }, {});
  const dateStr = `${parts.day}/${parts.month}/${parts.year}`;
  const timeStr = `${parts.hour}:${parts.minute}:${parts.second}`;
  return { dateStr, timeStr, dateTimeStr: `${dateStr} ${timeStr}` };
}

function getVnFileStamp(): string {
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  return vn.toISOString().slice(0, 16).replace('T', '_').replace(':', 'h');
}

export function buildGoogleMapsLink(lat: number | null, lng: number | null): string {
  if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return '';
  }
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

function attachHyperlink(
  ws: XLSX.WorkSheet,
  rowIndexZeroBased: number,
  colIndexZeroBased: number,
  url: string,
  tooltip = 'Mở vị trí trên Google Maps',
): void {
  if (!url) return;
  const addr = XLSX.utils.encode_cell({ r: rowIndexZeroBased, c: colIndexZeroBased });
  const cell = ws[addr];
  if (cell) {
    cell.l = { Target: url, Tooltip: tooltip };
  }
}

function computeAutoCols(rows: Array<Record<string, unknown>>, minWidth = 10, maxWidth = 52): XLSX.ColInfo[] {
  if (rows.length === 0) return [];
  const headers = Object.keys(rows[0]);
  return headers.map((key) => {
    let best = key.length;
    for (const row of rows) {
      const val = row[key];
      const len = val === null || val === undefined ? 0 : String(val).length;
      if (len > best) best = len;
    }
    return { wch: Math.min(maxWidth, Math.max(minWidth, best + 3)) };
  });
}

export function exportFleetExcel(
  vehicles: ContainerVehicle[],
  accounts: SanitizedPortalAccount[] = [],
  filenamePrefix = 'bao-cao-vi-tri-xe-cont',
): void {
  const wb = XLSX.utils.book_new();

  const detailRows = vehicles.map((v, idx) => {
    const dt = getVnDateParts(v.deviceUpdatedAt || v.syncedAt);
    const mapUrl = v.synced ? buildGoogleMapsLink(v.lat, v.lng) : '';
    const noteParts: string[] = [];
    if (!v.synced && v.unsyncedReason) noteParts.push(v.unsyncedReason);
    if (v.activity === 'lost_signal') {
      noteParts.push(
        `Ngừng truyền dữ liệu từ ${dt.dateTimeStr}${v.statusDuration ? ` (${v.statusDuration})` : ''}${v.rawStatusText ? ` · ${v.rawStatusText}` : ''}`,
      );
    }

    return {
      STT: idx + 1,
      BKS: v.bks,
      'Nhóm xe': v.groupName,
      'Cổng định vị': v.providerLabel,
      'Tình trạng': v.activityLabel,
      'Thời lượng trạng thái': v.statusDuration || '—',
      'Vị trí': getVehiclePrimaryLocation(v),
      'Tốc độ (km/h)': v.speedKmh !== null ? Math.round(v.speedKmh) : null,
      'Ngày tháng năm': dt.dateStr,
      'Giờ cập nhật': dt.timeStr,
      'Tọa độ (Lat, Lng)': formatCoords(v.lat, v.lng),
      'Link định vị': mapUrl || 'Chưa có tọa độ',
      'Tài xế': v.driverName || '',
      'Động cơ':
        v.engineOn === null ? 'Chưa rõ' : v.engineOn ? 'Đang bật máy' : 'Tắt máy',
      'Tín hiệu GPS':
        v.gpsValid === null ? '—' : v.gpsValid ? 'Ổn định' : 'Lỗi GPS',
      'Ghi chú': noteParts.join(' | '),
    };
  });

  const wsDetail = XLSX.utils.json_to_sheet(detailRows);
  wsDetail['!cols'] = computeAutoCols(detailRows);
  wsDetail['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: Math.max(detailRows.length, 1), c: 15 },
    }),
  };

  // Attach clickable Google Maps links on column index 11 ("Link định vị")
  vehicles.forEach((v, idx) => {
    const url = v.synced ? buildGoogleMapsLink(v.lat, v.lng) : '';
    if (url) {
      attachHyperlink(wsDetail, idx + 1, 11, url, `Xem vị trí ${v.bks} trên Google Maps`);
    }
  });

  XLSX.utils.book_append_sheet(wb, wsDetail, 'Chi tiet xe');

  // Summary Sheet by Fleet Group
  const nowParts = getVnDateParts(new Date().toISOString());
  const summaryRows = (
    accounts.length > 0
      ? accounts.map((acc) => {
          const grpVehicles = vehicles.filter((v) => v.groupId === acc.id);
          return {
            'Nhóm xe': acc.name,
            'Cổng định vị': acc.providerLabel,
            'Tổng xe xuất': grpVehicles.length,
            'Đã đồng bộ': grpVehicles.filter((v) => v.synced).length,
            'Đang chạy': grpVehicles.filter((v) => v.activity === 'running').length,
            'Đang dừng / đỗ': grpVehicles.filter(
              (v) => v.activity === 'stopped' || v.activity === 'idle',
            ).length,
            'Mất tín hiệu': grpVehicles.filter((v) => v.activity === 'lost_signal').length,
            'Thời điểm xuất file': nowParts.dateTimeStr,
          };
        })
      : [
          {
            'Nhóm xe': 'Toàn đội xe',
            'Cổng định vị': 'Tổng hợp 4 cổng',
            'Tổng xe xuất': vehicles.length,
            'Đã đồng bộ': vehicles.filter((v) => v.synced).length,
            'Đang chạy': vehicles.filter((v) => v.activity === 'running').length,
            'Đang dừng / đỗ': vehicles.filter(
              (v) => v.activity === 'stopped' || v.activity === 'idle',
            ).length,
            'Mất tín hiệu': vehicles.filter((v) => v.activity === 'lost_signal').length,
            'Thời điểm xuất file': nowParts.dateTimeStr,
          },
        ]
  );

  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = computeAutoCols(summaryRows, 14, 34);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Thong ke nhom');

  XLSX.writeFile(wb, `${filenamePrefix}-${getVnFileStamp()}.xlsx`);
}

export function exportVehicleHistoryExcel(history: VehicleHistoryResponse): void {
  const wb = XLSX.utils.book_new();

  const pointRows = history.points.map((pt, idx) => {
    const dt = getVnDateParts(pt.timestamp);
    const mapUrl = buildGoogleMapsLink(pt.lat, pt.lng);
    return {
      STT: idx + 1,
      BKS: history.bks,
      'Nhóm xe': history.groupName,
      'Tình trạng': pt.statusLabel,
      'Vị trí': pt.address || formatCoords(pt.lat, pt.lng),
      'Tốc độ (km/h)': pt.speedKmh !== null ? Math.round(pt.speedKmh) : null,
      'Ngày tháng năm': dt.dateStr,
      'Giờ ghi nhận': dt.timeStr,
      'Tọa độ (Lat, Lng)': formatCoords(pt.lat, pt.lng),
      'Link định vị': mapUrl || '—',
      'Động cơ': pt.engineOn === null ? '—' : pt.engineOn ? 'Bật máy' : 'Tắt máy',
    };
  });

  const wsPoints = XLSX.utils.json_to_sheet(pointRows);
  wsPoints['!cols'] = computeAutoCols(pointRows);
  wsPoints['!autofilter'] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: Math.max(pointRows.length, 1), c: 10 },
    }),
  };

  history.points.forEach((pt, idx) => {
    const url = buildGoogleMapsLink(pt.lat, pt.lng);
    if (url) {
      attachHyperlink(wsPoints, idx + 1, 9, url, `Mở điểm hành trình ${history.bks} trên Google Maps`);
    }
  });

  XLSX.utils.book_append_sheet(wb, wsPoints, 'Diem hanh trinh');

  if (history.segments.length > 0) {
    const segRows = history.segments.map((seg, idx) => {
      const startDt = getVnDateParts(seg.startTime);
      const endDt = getVnDateParts(seg.endTime);
      const startUrl = buildGoogleMapsLink(seg.startLat, seg.startLng);
      const endUrl = buildGoogleMapsLink(seg.endLat, seg.endLng);
      return {
        STT: idx + 1,
        BKS: history.bks,
        'Loại chặng': seg.type === 'run' ? 'Di chuyển' : 'Dừng đỗ',
        'Ngày bắt đầu': startDt.dateStr,
        'Giờ bắt đầu': startDt.timeStr,
        'Ngày kết thúc': endDt.dateStr,
        'Giờ kết thúc': endDt.timeStr,
        'Thời lượng': formatDurationSec(seg.durationSec),
        'Quãng đường (km)': seg.distanceKm !== null ? Number(seg.distanceKm.toFixed(2)) : null,
        'Tốc độ TB (km/h)': seg.avgSpeedKmh !== null ? Math.round(seg.avgSpeedKmh) : null,
        'Tốc độ tối đa (km/h)': seg.maxSpeedKmh !== null ? Math.round(seg.maxSpeedKmh) : null,
        'Vị trí đầu': seg.startAddress || formatCoords(seg.startLat, seg.startLng),
        'Link điểm đầu': startUrl || '—',
        'Vị trí cuối': seg.endAddress || formatCoords(seg.endLat, seg.endLng),
        'Link điểm cuối': endUrl || '—',
      };
    });

    const wsSegs = XLSX.utils.json_to_sheet(segRows);
    wsSegs['!cols'] = computeAutoCols(segRows);
    history.segments.forEach((seg, idx) => {
      const sUrl = buildGoogleMapsLink(seg.startLat, seg.startLng);
      const eUrl = buildGoogleMapsLink(seg.endLat, seg.endLng);
      if (sUrl) attachHyperlink(wsSegs, idx + 1, 12, sUrl);
      if (eUrl) attachHyperlink(wsSegs, idx + 1, 14, eUrl);
    });
    XLSX.utils.book_append_sheet(wb, wsSegs, 'Tong hop chang');
  }

  XLSX.writeFile(wb, `hanh-trinh-${history.bks}-${getVnFileStamp()}.xlsx`);
}
