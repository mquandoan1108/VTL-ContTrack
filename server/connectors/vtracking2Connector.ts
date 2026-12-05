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
  MAX_HISTORY_POINTS,
  runWithConcurrency,
  smartDownsampleHistoryPoints,
  splitDateRangeIntoSlices,
} from '../../src/utils/historySampling.js';

const VT2_BASE_URL = 'https://vtracking2.viettel.vn';

interface VTracking2Session {
  cookieHeader: string;
  orgId: string | null;
  projectId: string | null;
  vehicleIdByPlate: Map<string, string>;
  expiresAt: number;
  fromManualToken: boolean;
}

const vt2SessionCache = new Map<string, VTracking2Session>();

function getCacheKey(cred: StoredPortalCredential): string {
  return `${cred.id}:${cred.username}:${cred.password}:${cred.apiToken}`;
}

function formatVt2DateTime(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .formatToParts(date)
    .reduce<Record<string, string>>((acc, part) => {
      acc[part.type] = part.value;
      return acc;
    }, {});
  return `${parts.day}-${parts.month}-${parts.year},${parts.hour}:${parts.minute}:${parts.second}`;
}

function parseTimestampMs(raw: unknown): string | null {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n < 1e12 ? n * 1000 : n;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function extractCookieHeader(headers: Headers): string {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : [headers.get('set-cookie')].filter((v): v is string => Boolean(v));
  return rawList
    .map((entry) => entry.split(';')[0]?.trim())
    .filter((kv): kv is string => Boolean(kv && kv.includes('=')))
    .join('; ');
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchVt2Json(
  path: string,
  init: RequestInit = {},
  timeoutMs = 12000,
): Promise<{ status: number; headers: Headers; data: any }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${VT2_BASE_URL}${path}`, {
      ...init,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: res.status, headers: res.headers, data };
  } finally {
    clearTimeout(timer);
  }
}

async function ensureVt2Session(
  cred: StoredPortalCredential,
  forceRefresh = false,
): Promise<VTracking2Session> {
  const key = getCacheKey(cred);
  if (!forceRefresh) {
    const cached = vt2SessionCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }
  }

  const manualToken = cred.apiToken?.trim();
  if (manualToken) {
    const cookieHeader = manualToken.includes('=')
      ? manualToken
      : `presence=${manualToken}`;
    const session: VTracking2Session = {
      cookieHeader,
      orgId: null,
      projectId: null,
      vehicleIdByPlate: new Map(),
      expiresAt: Date.now() + 15 * 60 * 1000,
      fromManualToken: true,
    };
    vt2SessionCache.set(key, session);
    return session;
  }

  const loginRes = await fetchVt2Json('/login1', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      username: cred.username,
      password: cred.password,
    }),
  });

  const cookieHeader = extractCookieHeader(loginRes.headers);
  const loginJson = loginRes.data;

  if (loginRes.status >= 400 || !loginJson?.success || !cookieHeader) {
    const detail = String(
      loginJson?.errorString || loginJson?.resultString || `HTTP ${loginRes.status}`,
    ).trim();
    const lower = detail.toLowerCase();
    if (lower.includes('captcha') || lower.includes('mã xác nhận') || lower.includes('otp')) {
      throw new Error(
        `CAPTCHA_REQUIRED: Cổng Viettel VTracking2 yêu cầu CAPTCHA/OTP (${detail}). Có thể nhập Cookie phiên (presence=...) trong Cài đặt cổng.`,
      );
    }
    throw new Error(`AUTH_BLOCKED: Đăng nhập VTracking2 không thành công (${detail}).`);
  }

  const session: VTracking2Session = {
    cookieHeader,
    orgId: loginJson?.content?.org_id ? String(loginJson.content.org_id) : null,
    projectId: loginJson?.content?.project_id ? String(loginJson.content.project_id) : null,
    vehicleIdByPlate: new Map(),
    expiresAt: Date.now() + 15 * 60 * 1000,
    fromManualToken: false,
  };
  vt2SessionCache.set(key, session);
  return session;
}

async function queryVt2Vehicles(
  cred: StoredPortalCredential,
  searchStr: string,
  limit = 200,
): Promise<{ session: VTracking2Session; vehicles: any[] }> {
  let session = await ensureVt2Session(cred);

  const runFilter = async (sess: VTracking2Session) =>
    fetchVt2Json('/portDataWithParamAndProjectId', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: sess.cookieHeader,
      },
      body: JSON.stringify({
        param: `/api/devices/vtracking/vehicle/filter?limit=${limit}&offset=0&getAllAttributes=true`,
        body: { search_str: searchStr },
      }),
    });

  let res = await runFilter(session);
  if ((res.status === 401 || res.data?.status === 401) && !session.fromManualToken) {
    vt2SessionCache.delete(getCacheKey(cred));
    session = await ensureVt2Session(cred, true);
    res = await runFilter(session);
  }

  if (res.status === 401 || res.data?.status === 401) {
    throw new Error(
      'AUTH_BLOCKED: Phiên đăng nhập VTracking2 đã hết hạn hoặc Cookie chưa hợp lệ.',
    );
  }

  if (res.status >= 400 || !res.data?.content) {
    const errText = String(res.data?.errorString || `HTTP ${res.status}`);
    throw new Error(`Không truy xuất được danh sách xe từ VTracking2 (${errText}).`);
  }

  const vehicles: any[] = Array.isArray(res.data.content.vehicles)
    ? res.data.content.vehicles
    : [];

  for (const item of vehicles) {
    const attrs = new Map<string, any>();
    for (const a of item?.attributes || []) {
      if (a?.attribute_key) attrs.set(String(a.attribute_key), a.value);
    }
    const norm = normalizePlate(item?.license_plate || attrs.get('plateNo'));
    if (norm && item?.id) {
      session.vehicleIdByPlate.set(norm, String(item.id));
    }
  }

  return { session, vehicles };
}

function parseVt2Attributes(item: any): Map<string, any> {
  const attrs = new Map<string, any>();
  for (const a of item?.attributes || []) {
    if (a?.attribute_key) {
      attrs.set(String(a.attribute_key), a.value);
    }
  }
  return attrs;
}

function mapVt2StatusLabel(rawStatus: string, speed: number | null): {
  activity: VehicleActivityState;
  label: string;
} {
  const st = rawStatus.toLowerCase();
  if (st === 'badgps') {
    return { activity: 'lost_signal', label: 'Mất tín hiệu GPS' };
  }
  if (st === 'acoff') {
    return { activity: 'lost_signal', label: 'Mất nguồn thiết bị' };
  }
  if (st === 'offline') {
    return { activity: 'lost_signal', label: 'Mất kết nối' };
  }
  if (st === 'run' || st === 'overspeed' || (speed !== null && speed > 0)) {
    const spdText = speed !== null && speed > 0 ? ` · ${Math.round(speed)} km/h` : '';
    return {
      activity: 'running',
      label: st === 'overspeed' ? `Quá tốc độ${spdText}` : `Đang chạy${spdText}`,
    };
  }
  if (st === 'stop') {
    return { activity: 'idle', label: 'Dừng nổ máy' };
  }
  return { activity: 'stopped', label: 'Đang đỗ' };
}

export async function syncVTracking2Group(
  group: FleetGroupMeta,
  cred: StoredPortalCredential,
): Promise<{
  state: PortalSyncState;
  message: string;
  vehicles: Map<string, Partial<ContainerVehicle>>;
}> {
  const vehicles = new Map<string, Partial<ContainerVehicle>>();

  try {
    const { vehicles: rows } = await queryVt2Vehicles(cred, '', 200);
    const byPlate = new Map<string, any>();
    for (const item of rows) {
      const attrs = parseVt2Attributes(item);
      const norm = normalizePlate(item?.license_plate || attrs.get('plateNo'));
      if (norm) {
        byPlate.set(norm, item);
      }
    }

    // Targeted fallback search for any target plate not present in the first 200 records
    for (const plate of group.plates) {
      if (!byPlate.has(plate)) {
        const specific = await queryVt2Vehicles(cred, plate, 20);
        for (const item of specific.vehicles) {
          const attrs = parseVt2Attributes(item);
          const norm = normalizePlate(item?.license_plate || attrs.get('plateNo'));
          if (norm) byPlate.set(norm, item);
        }
      }
    }

    const nowIso = new Date().toISOString();
    let syncedCount = 0;

    for (const plate of group.plates) {
      const item = byPlate.get(plate);
      if (!item) {
        vehicles.set(plate, {
          synced: false,
          activity: 'unsynced',
          activityLabel: 'Chưa tìm thấy trên tài khoản VTracking2',
          unsyncedReason: `Không tìm thấy BKS ${plate} trong tài khoản VTracking2 (${cred.username}).`,
        });
        continue;
      }

      const attrs = parseVt2Attributes(item);
      const datas = attrs.get('datas') || {};
      const lat = Number(datas?.latitude);
      const lng = Number(datas?.longitude);
      const hasCoords =
        Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) > 0.1 && Math.abs(lng) > 0.1;

      const speedRaw = datas?.speed !== undefined && datas?.speed !== null ? Number(datas.speed) : null;
      const speedKmh = speedRaw !== null && Number.isFinite(speedRaw) ? speedRaw : null;
      const rawStatus = String(datas?.status || attrs.get('status') || '').trim();
      const mapped = hasCoords
        ? mapVt2StatusLabel(rawStatus, speedKmh)
        : { activity: 'lost_signal' as VehicleActivityState, label: 'Chưa có tọa độ GPS' };

      const dirRaw =
        datas?.direction !== undefined && datas?.direction !== null ? Number(datas.direction) : null;
      const headingDeg = dirRaw !== null && Number.isFinite(dirRaw) ? dirRaw : null;

      const engineOn =
        typeof datas?.ignition === 'boolean'
          ? datas.ignition
          : typeof attrs.get('acc') === 'boolean'
            ? attrs.get('acc')
            : null;

      const driverRaw = attrs.get('driverName');
      const driverName = driverRaw && String(driverRaw).trim() ? String(driverRaw).trim() : null;
      const address =
        datas?.geocoding && String(datas.geocoding).trim() ? String(datas.geocoding).trim() : null;

      const serviceState = item?.device_info?.service_state
        ? String(item.device_info.service_state)
        : '';

      if (hasCoords) {
        syncedCount++;
      }

      vehicles.set(plate, {
        displayBks: String(item.license_plate || plate),
        synced: hasCoords,
        activity: mapped.activity,
        activityLabel: mapped.label,
        unsyncedReason: hasCoords
          ? null
          : serviceState === 'expired'
            ? `Thiết bị BKS ${plate} trên VTracking2 đã hết hạn dịch vụ.`
            : `Thiết bị BKS ${plate} trên VTracking2 chưa gửi tọa độ GPS hợp lệ.`,
        lat: hasCoords ? lat : null,
        lng: hasCoords ? lng : null,
        address,
        speedKmh,
        headingDeg,
        engineOn,
        gpsValid: hasCoords && rawStatus.toLowerCase() !== 'badgps',
        driverName,
        deviceUpdatedAt: parseTimestampMs(datas?.timestamp ?? attrs.get('timestamp')),
        syncedAt: nowIso,
        statusDuration: null,
        portalDeviceId: item.id ? String(item.id) : null,
        rawStatusText: [
          rawStatus ? `status=${rawStatus}` : null,
          serviceState ? `service=${serviceState}` : null,
        ]
          .filter(Boolean)
          .join(', '),
      });
    }

    return {
      state:
        syncedCount === group.plates.length
          ? 'synced'
          : syncedCount > 0
            ? 'partial'
            : 'error',
      message: `Đã kết nối trực tiếp Viettel VTracking2 · Đồng bộ ${syncedCount}/${group.plates.length} xe`,
      vehicles,
    };
  } catch (err: any) {
    vt2SessionCache.delete(getCacheKey(cred));
    const msg = String(err?.message || 'Không thể đồng bộ từ Viettel VTracking2.');
    const state: PortalSyncState = msg.startsWith('CAPTCHA_REQUIRED:')
      ? 'captcha_required'
      : msg.startsWith('AUTH_BLOCKED:')
        ? 'blocked_auth'
        : 'error';
    const cleanMsg = msg.replace(/^(CAPTCHA_REQUIRED|AUTH_BLOCKED):\s*/, '');

    for (const plate of group.plates) {
      vehicles.set(plate, {
        synced: false,
        activity: 'unsynced',
        activityLabel: 'Chưa đồng bộ (VTracking2)',
        unsyncedReason: cleanMsg,
      });
    }

    return {
      state,
      message: cleanMsg,
      vehicles,
    };
  }
}

function buildSegmentsFromPoints(
  rawPoints: Array<RouteHistoryPoint & { isRunning: boolean; tsMs: number }>,
): RouteTripSegment[] {
  if (rawPoints.length < 2) return [];
  const segments: RouteTripSegment[] = [];

  let segStartIdx = 0;
  let segDistanceKm = 0;
  let speedSum = rawPoints[0].speedKmh ?? 0;
  let speedCount = rawPoints[0].speedKmh !== null ? 1 : 0;
  let maxSpeed = rawPoints[0].speedKmh ?? 0;

  const flushSegment = (endIdx: number) => {
    const first = rawPoints[segStartIdx];
    const last = rawPoints[endIdx];
    const durationSec = Math.max(0, Math.round((last.tsMs - first.tsMs) / 1000));
    const segType: 'run' | 'stop' = first.isRunning ? 'run' : 'stop';
    if (durationSec === 0 && endIdx === segStartIdx) return;

    segments.push({
      type: segType,
      startTime: first.timestamp,
      endTime: last.timestamp,
      durationSec,
      distanceKm: segType === 'run' ? Number(segDistanceKm.toFixed(2)) : 0,
      avgSpeedKmh:
        segType === 'run' && speedCount > 0 ? Math.round(speedSum / speedCount) : 0,
      maxSpeedKmh: segType === 'run' ? Math.round(maxSpeed) : 0,
      startLat: first.lat,
      startLng: first.lng,
      endLat: last.lat,
      endLng: last.lng,
      startAddress: first.address,
      endAddress: last.address,
      label: segType === 'run' ? 'Chặng di chuyển' : 'Chặng dừng đỗ',
    });
  };

  for (let i = 1; i < rawPoints.length; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];

    if (curr.isRunning !== prev.isRunning) {
      flushSegment(i - 1);
      segStartIdx = i;
      segDistanceKm = 0;
      speedSum = curr.speedKmh ?? 0;
      speedCount = curr.speedKmh !== null ? 1 : 0;
      maxSpeed = curr.speedKmh ?? 0;
    } else {
      if (curr.isRunning) {
        const stepKm = haversineKm(prev.lat, prev.lng, curr.lat, curr.lng);
        if (stepKm < 25) {
          segDistanceKm += stepKm;
        }
      }
      if (curr.speedKmh !== null) {
        speedSum += curr.speedKmh;
        speedCount++;
        if (curr.speedKmh > maxSpeed) maxSpeed = curr.speedKmh;
      }
    }
  }
  flushSegment(rawPoints.length - 1);

  return segments;
}

export async function fetchVTracking2History(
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
  const plate = normalizePlate(bks);
  let session = await ensureVt2Session(cred);
  let vehicleId = session.vehicleIdByPlate.get(plate);

  if (!vehicleId) {
    const found = await queryVt2Vehicles(cred, plate, 20);
    session = found.session;
    vehicleId = session.vehicleIdByPlate.get(plate);
  }

  if (!vehicleId) {
    return {
      available: false,
      message: `Không tìm thấy thiết bị VTracking2 cho xe ${bks}.`,
      points: [],
      segments: [],
    };
  }

  // VTracking2 limits each /getHistoryTracking call to max 2 days (48h)
  const slices = splitDateRangeIntoSlices(startDate, endDate, 46 * 60 * 60 * 1000);
  let activeSession = session;
  let refreshPromise: Promise<VTracking2Session> | null = null;

  const refreshVt2SessionLocked = async (): Promise<VTracking2Session> => {
    if (!refreshPromise) {
      refreshPromise = (async () => {
        vt2SessionCache.delete(getCacheKey(cred));
        const next = await ensureVt2Session(cred, true);
        activeSession = next;
        return next;
      })().finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  };

  const sliceOutputs = await runWithConcurrency(slices, 3, async (slice) => {
    const fromDate = formatVt2DateTime(slice.start);
    const toDate = formatVt2DateTime(slice.end);
    const sliceLogs: any[] = [];
    let after = '';

    for (let page = 0; page < 8; page++) {
      const res = await fetchVt2Json(
        '/getHistoryTracking',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Cookie: activeSession.cookieHeader,
          },
          body: JSON.stringify({
            id: vehicleId,
            fromDate,
            toDate,
            after,
            before: '',
            limit: 5000,
          }),
        },
        22000,
      );

      if ((res.status === 401 || res.data?.status === 401) && !activeSession.fromManualToken && page === 0) {
        await refreshVt2SessionLocked();
        page = -1;
        continue;
      }

      if (res.status >= 400 || !res.data?.success) {
        const errText = String(res.data?.errorString || `HTTP ${res.status}`);
        return { ok: false as const, errText, logs: sliceLogs };
      }

      const pageLogs: any[] = Array.isArray(res.data?.content?.logs)
        ? res.data.content.logs
        : [];
      sliceLogs.push(...pageLogs);

      const nextAfter = res.data?.content?.after ? String(res.data.content.after) : '';
      if (!nextAfter || nextAfter === after || pageLogs.length === 0) {
        break;
      }
      after = nextAfter;
    }

    return { ok: true as const, errText: '', logs: sliceLogs };
  });

  const anySliceOk = sliceOutputs.some((s) => s.ok);
  if (!anySliceOk) {
    const errText = sliceOutputs.find((s) => !s.ok)?.errText || 'Lỗi không xác định';
    return {
      available: false,
      message: `Không tải được lịch sử hành trình VTracking2 cho xe ${bks} (${errText}).`,
      points: [],
      segments: [],
    };
  }

  const parsed: Array<RouteHistoryPoint & { isRunning: boolean; tsMs: number }> = [];
  for (const sliceOut of sliceOutputs) {
    if (!sliceOut.ok) continue;
    for (const log of sliceOut.logs) {
      const val = log?.value;
      if (!val || typeof val !== 'object') continue;
      const lat = Number(val.latitude);
      const lng = Number(val.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) < 0.1 || Math.abs(lng) < 0.1) {
        continue;
      }
      const tsRaw = Number(log.ts ?? val.timestamp);
      if (!Number.isFinite(tsRaw) || tsRaw <= 0) continue;
      const tsMs = tsRaw < 1e12 ? tsRaw * 1000 : tsRaw;
      const iso = new Date(tsMs).toISOString();

      const speed =
        val.speed !== undefined && val.speed !== null && Number.isFinite(Number(val.speed))
          ? Number(val.speed)
          : null;
      const heading =
        val.direction !== undefined && val.direction !== null && Number.isFinite(Number(val.direction))
          ? Number(val.direction)
          : null;
      const rawSt = String(val.status || '').toLowerCase();
      const mapped = mapVt2StatusLabel(rawSt, speed);
      const isRunning = mapped.activity === 'running';

      parsed.push({
        lat,
        lng,
        timestamp: iso,
        speedKmh: speed,
        headingDeg: heading,
        address: val.geocoding && String(val.geocoding).trim() ? String(val.geocoding).trim() : null,
        statusLabel: mapped.label,
        engineOn: isRunning ? true : rawSt === 'stop' ? true : false,
        isRunning,
        tsMs,
      });
    }
  }

  parsed.sort((a, b) => a.tsMs - b.tsMs);

  // Deduplicate boundary overlap points from adjacent slices
  const deduped: Array<RouteHistoryPoint & { isRunning: boolean; tsMs: number }> = [];
  for (const pt of parsed) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      prev.tsMs === pt.tsMs &&
      Math.abs(prev.lat - pt.lat) < 1e-6 &&
      Math.abs(prev.lng - pt.lng) < 1e-6
    ) {
      continue;
    }
    deduped.push(pt);
  }

  const segments = buildSegmentsFromPoints(deduped);
  const cleanPoints: RouteHistoryPoint[] = deduped.map((p) => ({
    lat: p.lat,
    lng: p.lng,
    timestamp: p.timestamp,
    speedKmh: p.speedKmh,
    headingDeg: p.headingDeg,
    address: p.address,
    statusLabel: p.statusLabel,
    engineOn: p.engineOn,
  }));
  const points = smartDownsampleHistoryPoints(cleanPoints, MAX_HISTORY_POINTS);

  return {
    available: true,
    message:
      deduped.length > 0
        ? points.length < deduped.length
          ? `Tải thành công ${deduped.length.toLocaleString('vi-VN')} điểm gốc (${segments.length} chặng, hiển thị ${points.length.toLocaleString('vi-VN')} điểm chi tiết) từ Viettel VTracking2.`
          : `Tải thành công ${deduped.length.toLocaleString('vi-VN')} điểm hành trình (${segments.length} chặng) từ Viettel VTracking2.`
        : 'Xe không có dữ liệu hành trình trong khoảng thời gian đã chọn.',
    points,
    segments,
  };
}
