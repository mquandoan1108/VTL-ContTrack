import type {
  ContainerVehicle,
  FleetGroupMeta,
  PortalSyncState,
  RouteHistoryPoint,
  RouteTripSegment,
  VehicleActivityState,
} from '../../src/types/fleet.js';
import type { StoredPortalCredential } from '../credentialStore.js';
import { normalizePlate } from '../fleetCatalog.js';
import {
  dedupeAndSortHistoryPoints,
  formatHistorySummaryMessage,
  MAX_HISTORY_POINTS,
  runWithConcurrency,
  smartDownsampleHistoryPoints,
  splitDateRangeIntoSlices,
} from '../../src/utils/historySampling.js';

const ADSUN_LOGIN_URL = 'https://auth.adsun.vn/Auth/LoginV4';
const ADSUN_COMPANIES_URL = 'https://systemroute.adsun.vn/api/Company/GetAllCompany';
const ADSUN_DEVICES_URL = 'https://systemroute.adsun.vn/api/Device/GetDeviceStatusByCompanyId';
const ADSUN_TRIP_URL = 'https://systemroute.adsun.vn/api/device/GetDeviceTripBySerial';

interface AdsunSession {
  token: string;
  companyIds: number[];
  deviceMetaByPlate: Map<string, { companyId: number; serial: string }>;
  expiresAt: number;
}

const adsunSessionCache = new Map<string, AdsunSession>();

function formatAdsunTime(date: Date): string {
  const vnTime = new Date(date.getTime() + 7 * 3600 * 1000);
  return vnTime.toISOString().slice(0, 19).replace('T', ' ');
}

function parseAdsunTime(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed.endsWith('Z') || trimmed.includes('+') ? trimmed : `${trimmed}+07:00`);
  return Number.isNaN(d.getTime()) ? trimmed : d.toISOString();
}

async function fetchJsonWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 12000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} từ Adsun`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function ensureAdsunSession(cred: StoredPortalCredential): Promise<AdsunSession> {
  const cacheKey = `${cred.id}:${cred.username}:${cred.password}:${cred.apiToken}`;
  const cached = adsunSessionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  let token = cred.apiToken?.trim() || '';
  if (!token) {
    const loginRes = await fetchJsonWithTimeout(ADSUN_LOGIN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: cred.username, pwd: cred.password }),
    });
    if (loginRes?.Status !== 1 || !loginRes?.Token) {
      throw new Error(
        `AUTH_BLOCKED: ${loginRes?.Description || 'Đăng nhập cổng Adsun không thành công.'}`,
      );
    }
    token = String(loginRes.Token);
  }

  const compRes = await fetchJsonWithTimeout(ADSUN_COMPANIES_URL, {
    headers: { 'x-access-token': token, token },
  });
  const companyIds: number[] = Array.isArray(compRes?.CompanyList)
    ? compRes.CompanyList.map((c: any) => Number(c.Id)).filter((id: number) => Number.isFinite(id))
    : [];

  if (companyIds.length === 0) {
    throw new Error('Không tìm thấy danh sách công ty/đội xe trên tài khoản Adsun.');
  }

  const session: AdsunSession = {
    token,
    companyIds,
    deviceMetaByPlate: new Map(),
    expiresAt: Date.now() + 10 * 60 * 1000,
  };
  adsunSessionCache.set(cacheKey, session);
  return session;
}

export async function syncAdsunGroup(
  group: FleetGroupMeta,
  cred: StoredPortalCredential,
): Promise<{
  state: PortalSyncState;
  message: string;
  vehicles: Map<string, Partial<ContainerVehicle>>;
}> {
  const vehicles = new Map<string, Partial<ContainerVehicle>>();
  try {
    const session = await ensureAdsunSession(cred);
    const deviceByPlate = new Map<string, { companyId: number; row: any }>();

    for (const companyId of session.companyIds) {
      const devRes = await fetchJsonWithTimeout(
        `${ADSUN_DEVICES_URL}?companyId=${encodeURIComponent(String(companyId))}`,
        { headers: { 'x-access-token': session.token, token: session.token } },
      );
      if (Array.isArray(devRes?.Datas)) {
        for (const row of devRes.Datas) {
          const norm = normalizePlate(row?.Bs);
          if (norm) {
            deviceByPlate.set(norm, { companyId, row });
            if (row?.Serial) {
              session.deviceMetaByPlate.set(norm, {
                companyId,
                serial: String(row.Serial),
              });
            }
          }
        }
      }
    }

    const nowIso = new Date().toISOString();
    let matchedCount = 0;

    for (const plate of group.plates) {
      const entry = deviceByPlate.get(plate);
      if (!entry) {
        vehicles.set(plate, {
          synced: false,
          activity: 'unsynced',
          activityLabel: 'Chưa tìm thấy trên tài khoản Adsun',
          unsyncedReason: `Không tìm thấy BKS ${plate} trong tài khoản Adsun (${cred.username}).`,
        });
        continue;
      }

      const row = entry.row;
      const lat = Number(row?.Location?.Lat);
      const lng = Number(row?.Location?.Lng);
      const hasCoords =
        Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) > 0.1 && Math.abs(lng) > 0.1;
      const speed =
        row?.speed !== null && row?.speed !== undefined ? Number(row.speed) : null;
      const lostGsm = Boolean(row?.lostgsm);
      const engineOn = typeof row?.trangThaiMay === 'boolean' ? row.trangThaiMay : null;
      const parked = Boolean(row?.dungDo);

      let activity: VehicleActivityState = 'stopped';
      let activityLabel = 'Đang đỗ';
      if (lostGsm) {
        activity = 'lost_signal';
        activityLabel = 'Mất kết nối GSM/4G';
      } else if (!hasCoords || row?.statusGps === false) {
        activity = 'lost_signal';
        activityLabel = 'Mất tín hiệu GPS';
      } else if ((speed ?? 0) > 0) {
        activity = 'running';
        activityLabel = `Đang chạy · ${Math.round(speed!)} km/h`;
      } else if (engineOn && !parked) {
        activity = 'idle';
        activityLabel = 'Dừng nổ máy';
      } else {
        activity = 'stopped';
        activityLabel = 'Đang đỗ';
      }

      matchedCount++;
      vehicles.set(plate, {
        displayBks: String(row.Bs || plate),
        synced: hasCoords,
        activity,
        activityLabel,
        unsyncedReason: hasCoords ? null : 'Thiết bị Adsun chưa có tọa độ GPS.',
        lat: hasCoords ? lat : null,
        lng: hasCoords ? lng : null,
        address: row?.Location?.Address ? String(row.Location.Address).trim() : null,
        speedKmh: Number.isFinite(speed) ? speed : null,
        headingDeg:
          row?.Angle !== null && row?.Angle !== undefined ? Number(row.Angle) : null,
        engineOn,
        gpsValid: typeof row?.statusGps === 'boolean' ? row.statusGps : null,
        driverName: row?.nameDriver ? String(row.nameDriver).trim() || null : null,
        deviceUpdatedAt: parseAdsunTime(row?.timeUpdate),
        syncedAt: nowIso,
        statusDuration: null,
        portalDeviceId: row?.Serial ? String(row.Serial) : null,
        rawStatusText: `Gps=${row?.statusGps}, Máy=${row?.trangThaiMay}`,
      });
    }

    return {
      state: matchedCount === group.plates.length ? 'synced' : matchedCount > 0 ? 'partial' : 'error',
      message: `Đã kết nối trực tiếp Adsun · Đồng bộ ${matchedCount}/${group.plates.length} xe`,
      vehicles,
    };
  } catch (err: any) {
    adsunSessionCache.clear();
    const msg = String(err?.message || 'Lỗi kết nối Adsun');
    return {
      state: msg.startsWith('AUTH_BLOCKED:') ? 'blocked_auth' : 'error',
      message: msg.replace(/^AUTH_BLOCKED:\s*/, ''),
      vehicles,
    };
  }
}

export async function fetchAdsunHistory(
  cred: StoredPortalCredential,
  bks: string,
  startDate: Date,
  endDate: Date,
): Promise<{
  available: boolean;
  message: string;
  points: RouteHistoryPoint[];
  segments: RouteTripSegment[];
}> {
  const session = await ensureAdsunSession(cred);
  const plate = normalizePlate(bks);
  let meta = session.deviceMetaByPlate.get(plate);

  if (!meta) {
    for (const companyId of session.companyIds) {
      const devRes = await fetchJsonWithTimeout(
        `${ADSUN_DEVICES_URL}?companyId=${encodeURIComponent(String(companyId))}`,
        { headers: { 'x-access-token': session.token, token: session.token } },
      );
      for (const row of devRes?.Datas || []) {
        if (normalizePlate(row?.Bs) === plate && row?.Serial) {
          meta = { companyId, serial: String(row.Serial) };
          session.deviceMetaByPlate.set(plate, meta);
          break;
        }
      }
      if (meta) break;
    }
  }

  if (!meta) {
    return {
      available: false,
      message: `Không tìm thấy serial thiết bị Adsun cho xe ${bks}.`,
      points: [],
      segments: [],
    };
  }

  const slices = splitDateRangeIntoSlices(startDate, endDate, 7 * 24 * 60 * 60 * 1000);
  const sliceResults = await runWithConcurrency(slices, 3, async (slice) => {
    const url = `${ADSUN_TRIP_URL}?companyId=${encodeURIComponent(
      String(meta.companyId),
    )}&serial=${encodeURIComponent(meta.serial)}&beginTime=${encodeURIComponent(
      formatAdsunTime(slice.start),
    )}&endTime=${encodeURIComponent(formatAdsunTime(slice.end))}`;

    return fetchJsonWithTimeout(
      url,
      { headers: { 'x-access-token': session.token, token: session.token } },
      25000,
    );
  });

  const validPoints: RouteHistoryPoint[] = [];

  for (const tripRes of sliceResults) {
    const list = Array.isArray(tripRes?.DeviceTripList) ? tripRes.DeviceTripList : [];
    for (const item of list) {
      const lat = Number(item?.Location?.Lat);
      const lng = Number(item?.Location?.Lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) < 0.1 || Math.abs(lng) < 0.1) {
        continue;
      }
      const speed = item?.Speed !== null && item?.Speed !== undefined ? Number(item.Speed) : null;
      const engineOn = typeof item?.MachineStatus === 'boolean' ? item.MachineStatus : null;
      validPoints.push({
        lat,
        lng,
        timestamp: parseAdsunTime(item?.TimeUpdate) || '',
        speedKmh: Number.isFinite(speed) ? speed : null,
        headingDeg: item?.Angle !== null && item?.Angle !== undefined ? Number(item.Angle) : null,
        address: item?.Location?.Address ? String(item.Location.Address).trim() : null,
        statusLabel:
          (speed ?? 0) > 0
            ? `Đang chạy · ${Math.round(speed!)} km/h`
            : engineOn
              ? 'Dừng nổ máy'
              : 'Đang đỗ',
        engineOn,
      });
    }
  }

  const sortedPoints = dedupeAndSortHistoryPoints(validPoints);
  const points = smartDownsampleHistoryPoints(sortedPoints, MAX_HISTORY_POINTS);

  return {
    available: true,
    message: formatHistorySummaryMessage('Adsun', sortedPoints.length, points.length),
    points,
    segments: [],
  };
}
