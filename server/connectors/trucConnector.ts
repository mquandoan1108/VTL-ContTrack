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
import { dedupeAndSortHistoryPoints } from '../../src/utils/historySampling.js';

const TRUC_API_BASE = 'https://gps.gotrack.vn/api';
const TRUC_APP_ID = 'Mr2n4FaCO8XdS7K6x4sHbIT6L+Gumltq7dy/EW0eIXQ=';
const TRUC_DEVICE_TYPE = 'conttrackvn001';

interface TrucSession {
  token: string;
  deviceIdByPlate: Map<string, string>;
  expiresAt: number;
}

const trucSessionCache = new Map<string, TrucSession>();

function formatTrucDateTime(date: Date): string {
  const vnTime = new Date(date.getTime() + 7 * 3600 * 1000);
  return vnTime.toISOString().slice(0, 19).replace('T', ' ');
}

function parseUtcSeconds(raw: unknown): string | null {
  const sec = Number(raw);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  // Handle slight clock drift or standard unix seconds
  const d = new Date(sec * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function fetchJsonWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 12000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} từ Truc GPS`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function ensureTrucSession(cred: StoredPortalCredential): Promise<TrucSession> {
  const cacheKey = `${cred.id}:${cred.username}:${cred.password}:${cred.apiToken}`;
  const cached = trucSessionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  let token = cred.apiToken?.trim() || '';
  if (!token) {
    const loginRes = await fetchJsonWithTimeout(`${TRUC_API_BASE}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Auth: 'False',
        'device-type': TRUC_DEVICE_TYPE,
      },
      body: JSON.stringify({
        username: cred.username,
        password: cred.password,
        type: 3,
        appId: TRUC_APP_ID,
      }),
    });
    if (loginRes?.status !== 200 || !loginRes?.result?.token) {
      throw new Error(
        `AUTH_BLOCKED: ${loginRes?.message || 'Đăng nhập cổng Truc GPS không thành công.'}`,
      );
    }
    token = String(loginRes.result.token);
  }

  const session: TrucSession = {
    token,
    deviceIdByPlate: new Map(),
    expiresAt: Date.now() + 15 * 60 * 1000,
  };
  trucSessionCache.set(cacheKey, session);
  return session;
}

export async function syncTrucGroup(
  group: FleetGroupMeta,
  cred: StoredPortalCredential,
): Promise<{
  state: PortalSyncState;
  message: string;
  vehicles: Map<string, Partial<ContainerVehicle>>;
}> {
  const vehicles = new Map<string, Partial<ContainerVehicle>>();
  try {
    const session = await ensureTrucSession(cred);
    const trackRes = await fetchJsonWithTimeout(`${TRUC_API_BASE}/map/tracking`, {
      headers: {
        Authorization: session.token,
        'device-type': TRUC_DEVICE_TYPE,
      },
    });

    if (trackRes?.status !== 200) {
      trucSessionCache.clear();
      throw new Error(trackRes?.message || 'Không lấy được dữ liệu định vị từ Truc GPS.');
    }

    const list: any[] = Array.isArray(trackRes.result)
      ? trackRes.result
      : Array.isArray(trackRes.result?.content)
        ? trackRes.result.content
        : [];

    const byPlate = new Map<string, any>();
    for (const item of list) {
      const norm = normalizePlate(item?.numberPlate || item?.name);
      if (norm) {
        byPlate.set(norm, item);
        if (item?.id) {
          session.deviceIdByPlate.set(norm, String(item.id));
        }
      }
    }

    const nowIso = new Date().toISOString();
    let matchedCount = 0;

    for (const plate of group.plates) {
      const row = byPlate.get(plate);
      if (!row) {
        vehicles.set(plate, {
          synced: false,
          activity: 'unsynced',
          activityLabel: 'Chưa tìm thấy trên tài khoản Truc',
          unsyncedReason: `Không tìm thấy BKS ${plate} trong tài khoản Truc (${cred.username}).`,
        });
        continue;
      }

      const lat = Number(row.lat);
      const lng = Number(row.lng);
      const hasCoords =
        Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) > 0.1 && Math.abs(lng) > 0.1;
      const speed =
        row.speed !== null && row.speed !== undefined ? Number(row.speed) : null;
      const rawSt = String(row.status || '').toLowerCase();
      const rawDurationSec = Number(row.statusDuration);
      const formattedDuration =
        Number.isFinite(rawDurationSec) && rawDurationSec > 0
          ? `${String(Math.floor(rawDurationSec / 3600)).padStart(2, '0')}:${String(
              Math.floor((rawDurationSec % 3600) / 60),
            ).padStart(2, '0')}:${String(Math.floor(rawDurationSec % 60)).padStart(2, '0')}`
          : null;

      let activity: VehicleActivityState = 'stopped';
      let activityLabel = 'Đang đỗ';
      if (!hasCoords || rawSt === 'lost_gps') {
        activity = 'lost_signal';
        activityLabel = 'Mất tín hiệu GPS';
      } else if (rawSt.includes('lost')) {
        activity = 'lost_signal';
        activityLabel = rawSt.includes('gprs')
          ? 'Mất kết nối GPRS/4G'
          : 'Mất tín hiệu thiết bị';
      } else if (rawSt === 'run' || (speed ?? 0) > 0) {
        activity = 'running';
        activityLabel = (speed ?? 0) > 0 ? `Đang chạy · ${Math.round(speed!)} km/h` : 'Đang chạy';
      } else if (rawSt === 'idle') {
        activity = 'idle';
        activityLabel = 'Dừng nổ máy';
      } else {
        activity = 'stopped';
        activityLabel = 'Đang đỗ';
      }

      const basicArr: any[] = Array.isArray(row.basic) ? row.basic : [];
      const engineSensor = basicArr.find((b) => b?.type === 'engine' || b?.type === 'ignition');
      const engineOn =
        rawSt === 'run'
          ? true
          : rawSt === 'stop'
            ? false
            : engineSensor && (engineSensor.value === 1 || engineSensor.value === 0)
              ? engineSensor.value === 1
              : null;

      const rawDriverName = row?.driverInfo?.name ? String(row.driverInfo.name).trim() : '';
      const validDriverName =
        row?.driverInfo?.hasDriver !== false && rawDriverName && !/^0+$/.test(rawDriverName)
          ? rawDriverName
          : null;

      const gsmLevel =
        row?.gsm?.level !== undefined && row?.gsm?.level !== null ? `GSM=${row.gsm.level}%` : null;

      matchedCount++;
      vehicles.set(plate, {
        displayBks: String(row.numberPlate || plate),
        synced: hasCoords,
        activity,
        activityLabel,
        unsyncedReason: hasCoords ? null : 'Thiết bị Truc chưa trả về tọa độ hợp lệ.',
        lat: hasCoords ? lat : null,
        lng: hasCoords ? lng : null,
        address: row.address ? String(row.address).trim() : null,
        speedKmh: Number.isFinite(speed) ? speed : null,
        headingDeg:
          row.direction !== null && row.direction !== undefined ? Number(row.direction) : null,
        engineOn,
        gpsValid: row.gps !== undefined ? Number(row.gps) > 0 : hasCoords,
        driverName: validDriverName,
        deviceUpdatedAt: parseUtcSeconds(row.updatetimeUTC || row.timestampUTC),
        syncedAt: nowIso,
        statusDuration: formattedDuration,
        portalDeviceId: row.id ? String(row.id) : null,
        rawStatusText: [row.status ? `status=${row.status}` : null, gsmLevel]
          .filter(Boolean)
          .join(', '),
      });
    }

    return {
      state: matchedCount === group.plates.length ? 'synced' : matchedCount > 0 ? 'partial' : 'error',
      message: `Đã kết nối trực tiếp Truc GPS · Đồng bộ ${matchedCount}/${group.plates.length} xe`,
      vehicles,
    };
  } catch (err: any) {
    trucSessionCache.clear();
    const msg = String(err?.message || 'Lỗi kết nối Truc GPS');
    return {
      state: msg.startsWith('AUTH_BLOCKED:') ? 'blocked_auth' : 'error',
      message: msg.replace(/^AUTH_BLOCKED:\s*/, ''),
      vehicles,
    };
  }
}

export async function fetchTrucHistory(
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
  const session = await ensureTrucSession(cred);
  const plate = normalizePlate(bks);
  let deviceId = session.deviceIdByPlate.get(plate);

  if (!deviceId) {
    const trackRes = await fetchJsonWithTimeout(`${TRUC_API_BASE}/map/tracking`, {
      headers: { Authorization: session.token, 'device-type': TRUC_DEVICE_TYPE },
    });
    const list: any[] = Array.isArray(trackRes?.result) ? trackRes.result : [];
    for (const item of list) {
      if (normalizePlate(item?.numberPlate || item?.name) === plate && item?.id) {
        deviceId = String(item.id);
        session.deviceIdByPlate.set(plate, deviceId);
        break;
      }
    }
  }

  if (!deviceId) {
    return {
      available: false,
      message: `Không tìm thấy thiết bị Truc cho xe ${bks}.`,
      points: [],
      segments: [],
    };
  }

  const segments: RouteTripSegment[] = [];
  const points: RouteHistoryPoint[] = [];
  const seenSegKeys = new Set<string>();
  const pageSize = 200;

  for (let pageNumber = 1; pageNumber <= 25; pageNumber++) {
    const routeRes = await fetchJsonWithTimeout(
      `${TRUC_API_BASE}/report/route?deviceId=${encodeURIComponent(
        deviceId,
      )}&timeFrom=${encodeURIComponent(formatTrucDateTime(startDate))}&timeTo=${encodeURIComponent(
        formatTrucDateTime(endDate),
      )}&pageNumber=${pageNumber}&pageSize=${pageSize}`,
      {
        headers: {
          Authorization: session.token,
          'device-type': TRUC_DEVICE_TYPE,
        },
      },
      25000,
    );

    if (routeRes?.status !== 200) {
      if (pageNumber === 1) {
        return {
          available: false,
          message: routeRes?.message || 'Không tải được dữ liệu hành trình từ Truc GPS.',
          points: [],
          segments: [],
        };
      }
      break;
    }

    const dayBuckets: any[] = Array.isArray(routeRes?.result?.content)
      ? routeRes.result.content
      : [];
    const totalRecord = Number(
      routeRes?.result?.totalRecord ?? routeRes?.result?.totalElements ?? 0,
    );

    let pageSegCount = 0;
    let addedInPage = 0;

    for (const bucket of dayBuckets) {
      for (const seg of bucket?.data || []) {
        pageSegCount++;
        const sLat = Number(seg.startlatitude);
        const sLng = Number(seg.startlongitude);
        const eLat = Number(seg.stoplatitude);
        const eLng = Number(seg.stoplongitude);
        const hasStart =
          Number.isFinite(sLat) && Number.isFinite(sLng) && Math.abs(sLat) > 0.1 && Math.abs(sLng) > 0.1;
        const hasEnd =
          Number.isFinite(eLat) && Number.isFinite(eLng) && Math.abs(eLat) > 0.1 && Math.abs(eLng) > 0.1;

        const segType: 'run' | 'stop' = String(seg.type).toLowerCase() === 'run' ? 'run' : 'stop';
        const startTime = parseUtcSeconds(seg.from) || String(seg.fromUtc || '');
        const endTime = parseUtcSeconds(seg.to) || String(seg.toUtc || '');
        const segKey = `${segType}_${startTime}_${endTime}`;
        if (seenSegKeys.has(segKey)) continue;
        seenSegKeys.add(segKey);
        addedInPage++;

        const distanceKm = Number.isFinite(Number(seg.distance)) ? Number(seg.distance) : null;
        const avgSpeedKmh = Number.isFinite(Number(seg.avgspeed)) ? Number(seg.avgspeed) : null;
        const maxSpeedKmh = Number.isFinite(Number(seg.maxspeed)) ? Number(seg.maxspeed) : null;

        segments.push({
          type: segType,
          startTime,
          endTime,
          durationSec: Number.isFinite(Number(seg.duration)) ? Number(seg.duration) : null,
          distanceKm,
          avgSpeedKmh,
          maxSpeedKmh,
          startLat: hasStart ? sLat : null,
          startLng: hasStart ? sLng : null,
          endLat: hasEnd ? eLat : null,
          endLng: hasEnd ? eLng : null,
          startAddress: seg.startAddress ? String(seg.startAddress).trim() : null,
          endAddress: seg.stopAddress ? String(seg.stopAddress).trim() : null,
          label: seg.status ? String(seg.status).trim() : segType === 'run' ? 'Chặng di chuyển' : 'Chặng dừng đỗ',
        });

        if (hasStart) {
          points.push({
            lat: sLat,
            lng: sLng,
            timestamp: startTime,
            speedKmh: segType === 'run' ? avgSpeedKmh : 0,
            headingDeg: null,
            address: seg.startAddress ? String(seg.startAddress).trim() : null,
            statusLabel: seg.status ? String(seg.status).trim() : 'Xuất phát chặng',
            engineOn: segType === 'run',
          });
        }
        if (hasEnd && (!hasStart || Math.abs(eLat - sLat) > 0.0001 || Math.abs(eLng - sLng) > 0.0001)) {
          points.push({
            lat: eLat,
            lng: eLng,
            timestamp: endTime,
            speedKmh: segType === 'run' ? avgSpeedKmh : 0,
            headingDeg: null,
            address: seg.stopAddress ? String(seg.stopAddress).trim() : null,
            statusLabel: seg.status ? String(seg.status).trim() : 'Kết thúc chặng',
            engineOn: segType === 'run',
          });
        }
      }
    }

    if (pageSegCount === 0 || addedInPage === 0) break;
    if (Number.isFinite(totalRecord) && totalRecord > 0 && segments.length >= totalRecord) {
      break;
    }
    if (pageSegCount < pageSize && (!Number.isFinite(totalRecord) || totalRecord === 0)) {
      break;
    }
  }

  segments.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  const sortedPoints = dedupeAndSortHistoryPoints(points);

  return {
    available: true,
    message:
      segments.length > 0
        ? `Tải thành công ${segments.length} chặng hành trình (${sortedPoints.length} điểm) từ Truc GPS.`
        : 'Xe không có chặng di chuyển trong khoảng thời gian đã chọn.',
    points: sortedPoints,
    segments,
  };
}
