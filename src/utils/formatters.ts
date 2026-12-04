import type { ContainerVehicle, VehicleActivityState } from '../types/fleet';

export function normalizePlate(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function formatCoords(lat: number | null, lng: number | null): string {
  if (lat === null || lng === null) return 'Chưa có tọa độ';
  return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

export function formatVnDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false,
  }).format(d);
}

export function formatVnTimeOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

export function formatCompassHeading(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return '—';
  const dirs = ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return `${dirs[idx]} (${Math.round(deg)}°)`;
}

export function formatDurationSec(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}g ${m}p`;
  return `${m} phút`;
}

export function getActivityTextColor(activity: VehicleActivityState): string {
  switch (activity) {
    case 'running':
      return 'text-emerald-700';
    case 'idle':
      return 'text-amber-700';
    case 'stopped':
      return 'text-slate-700';
    case 'lost_signal':
      return 'text-rose-700';
    case 'unsynced':
      return 'text-amber-700';
  }
}

export function getVehiclePrimaryLocation(v: ContainerVehicle): string {
  if (!v.synced) {
    return v.unsyncedReason || 'Chưa đồng bộ được vị trí từ cổng định vị';
  }
  if (v.address && v.address.trim().length > 0) {
    return v.address;
  }
  if (v.lat !== null && v.lng !== null) {
    return `Tọa độ GPS: ${v.lat.toFixed(6)}, ${v.lng.toFixed(6)}`;
  }
  return 'Chưa có thông tin vị trí';
}

export function exportFleetCsv(vehicles: ContainerVehicle[]): void {
  const header = [
    'STT',
    'BKS',
    'Nhom xe',
    'Cong dinh vi',
    'Dong bo',
    'Trang thai',
    'Van toc (km/h)',
    'Vi do (Lat)',
    'Kinh do (Lng)',
    'Vi tri hien tai',
    'Tai xe',
    'Cap nhat thiet bi',
  ];

  const escapeCsv = (val: string | number | null | undefined): string => {
    const str = String(val ?? '');
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = vehicles.map((v, idx) => [
    idx + 1,
    v.bks,
    v.groupName,
    v.providerLabel,
    v.synced ? 'Da dong bo' : 'Chua dong bo',
    v.activityLabel,
    v.speedKmh ?? '',
    v.lat ?? '',
    v.lng ?? '',
    getVehiclePrimaryLocation(v),
    v.driverName ?? '',
    formatVnDateTime(v.deviceUpdatedAt),
  ]);

  const csvContent =
    '\uFEFF' + [header, ...rows].map((r) => r.map(escapeCsv).join(',')).join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `danh-sach-25-xe-cont-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
