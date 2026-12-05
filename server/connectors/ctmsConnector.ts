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

const CTMS_LOGIN_URL = 'https://slt.ctms.vn/Eup_Login_SOAP/Eup_Login_SOAP';
const CTMS_REALTIME_URL = 'https://slt.ctms.vn/Eup_RealTime_SOAP/Eup_RealTime_SOAP';
const CTMS_STATS_URL = 'https://slt.ctms.vn/Eup_Statistics_SOAP/Eup_Statistics_SOAP';

interface CtmsSession {
  custImid: string;
  custId: string;
  teamId: string;
  sessionId: string;
  carUnicodeByPlate: Map<string, { unicode: string; driverName: string | null; displayPlate: string }>;
  expiresAt: number;
}

const sessionCache = new Map<string, CtmsSession>();

async function postCtms(url: string, param: Record<string, unknown>, timeoutMs = 12000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      },
      body: 'Param=' + encodeURIComponent(JSON.stringify(param)),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} từ CTMS`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function mapCtmsStatus(
  carStatus: unknown,
  speedKmh: number | null,
  lostContactType: unknown,
  isLostAcc: unknown = false,
  io1On: boolean | null = null,
): { activity: VehicleActivityState; label: string; engineInferred: boolean | null } {
  const code = Number(carStatus);
  const spd = speedKmh ?? 0;

  // Priority 1: Genuine lost contact / power disconnect from CTMS takes precedence over stale last speed
  if (code === 5 || Number(lostContactType) === 1) {
    return {
      activity: 'lost_signal',
      label: 'Mất kết nối thiết bị (GPRS)',
      engineInferred: null,
    };
  }
  if (code === 18 || Boolean(isLostAcc)) {
    return {
      activity: 'lost_signal',
      label: 'Mất nguồn thiết bị',
      engineInferred: false,
    };
  }

  // Priority 2: Moving / active work / overspeed (CarStatus 0=Normal, 1=Working, 4=Overspeed)
  if (code === 4) {
    return {
      activity: 'running',
      label: spd > 0 ? `Quá tốc độ · ${Math.round(spd)} km/h` : 'Quá tốc độ',
      engineInferred: true,
    };
  }
  if (spd > 0 || code === 1) {
    return {
      activity: 'running',
      label: spd > 0 ? `Đang chạy · ${Math.round(spd)} km/h` : 'Đang chạy',
      engineInferred: true,
    };
  }

  // Priority 3: Stopped with engine running (CarStatus 10 = 停不熄火)
  if (code === 10) {
    return { activity: 'idle', label: 'Dừng nổ máy', engineInferred: true };
  }

  // Priority 4: Normal online at 0 km/h (CarStatus 0 = 正常)
  if (code === 0) {
    return io1On === true
      ? { activity: 'idle', label: 'Dừng nổ máy', engineInferred: true }
      : { activity: 'stopped', label: 'Đang dừng', engineInferred: true };
  }

  // Priority 5: Engine off (CarStatus 2 = 熄火, 3 = 熄火過久)
  if (code === 2) {
    return { activity: 'stopped', label: 'Đang đỗ (tắt máy)', engineInferred: false };
  }
  if (code === 3) {
    return { activity: 'stopped', label: 'Đang đỗ lâu', engineInferred: false };
  }

  return {
    activity: 'stopped',
    label: code === 8 ? 'Đang chờ lệnh' : 'Đang dừng',
    engineInferred: io1On,
  };
}

function formatCtmsDateTime(date: Date): string {
  // CTMS expects Asia/Ho_Chi_Minh YYYY-MM-DD HH:mm:ss
  const vnTime = new Date(date.getTime() + 7 * 3600 * 1000);
  return vnTime.toISOString().slice(0, 19).replace('T', ' ');
}

function parseCtmsTimestamp(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('T')) return trimmed;
  // Convert "2026-12-04 15:20:00" (VN UTC+7) to ISO string
  const isoCandidate = trimmed.replace(' ', 'T') + '+07:00';
  const d = new Date(isoCandidate);
  return Number.isNaN(d.getTime()) ? trimmed : d.toISOString();
}

async function ensureCtmsSession(cred: StoredPortalCredential): Promise<CtmsSession> {
  const cacheKey = `${cred.id}:${cred.companyCode}:${cred.username}:${cred.password}`;
  const cached = sessionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  const loginRes = await postCtms(CTMS_LOGIN_URL, {
    MethodName: 'Login',
    CoName: cred.companyCode,
    Account: cred.username,
    Password: cred.password,
    DeviceType: 1,
    ProgVer: 'v1.78.29.1',
    deviceId: `conttrack-${cred.id}`,
    osVersion: 'Linux',
    browserVersion: 'Chrome',
    Cust_SystemKind: null,
  });

  if (loginRes?.status !== 1 || !Array.isArray(loginRes?.result) || !loginRes.result[0]) {
    const errMsg = loginRes?.error || loginRes?.result?.[0]?.Cust_Msg || 'Đăng nhập CTMS thất bại';
    throw new Error(String(errMsg));
  }

  const info = loginRes.result[0];
  if (info.Cust_Msg === 'NEED_OTP' || info.RestrictedToken) {
    throw new Error('AUTH_BLOCKED: Tài khoản CTMS yêu cầu xác thực OTP hoặc bị giới hạn quyền.');
  }
  if (info.Cust_Disable) {
    throw new Error('AUTH_BLOCKED: Tài khoản CTMS đang bị tạm khóa trên hệ thống.');
  }
  if (!loginRes.SESSION_ID) {
    throw new Error('AUTH_BLOCKED: Không nhận được SESSION_ID hợp lệ từ CTMS.');
  }

  const carDataRes = await postCtms(CTMS_LOGIN_URL, {
    MethodName: 'GetCarData',
    custImid: info.Cust_IMID,
    Cust_IMID: info.Cust_IMID,
    Cust_ID: info.Cust_ID,
    Team_ID: info.Team_ID,
    teamId: info.Team_ID,
    SESSION_ID: loginRes.SESSION_ID,
  });

  const carUnicodeByPlate = new Map<
    string,
    { unicode: string; driverName: string | null; displayPlate: string }
  >();
  if (Array.isArray(carDataRes?.result)) {
    for (const car of carDataRes.result) {
      const norm = normalizePlate(car.Car_Number);
      if (norm && car.Car_Unicode) {
        carUnicodeByPlate.set(norm, {
          unicode: String(car.Car_Unicode),
          driverName: car.Car_Driver ? String(car.Car_Driver).trim() || null : null,
          displayPlate: String(car.Car_Number || norm),
        });
      }
    }
  }

  const session: CtmsSession = {
    custImid: String(info.Cust_IMID),
    custId: String(info.Cust_ID),
    teamId: String(info.Team_ID),
    sessionId: String(loginRes.SESSION_ID),
    carUnicodeByPlate,
    expiresAt: Date.now() + 8 * 60 * 1000,
  };
  sessionCache.set(cacheKey, session);
  return session;
}

export async function syncCtmsGroup(
  group: FleetGroupMeta,
  cred: StoredPortalCredential,
): Promise<{
  state: PortalSyncState;
  message: string;
  vehicles: Map<string, Partial<ContainerVehicle>>;
}> {
  const vehicles = new Map<string, Partial<ContainerVehicle>>();
  try {
    const session = await ensureCtmsSession(cred);
    const rtRes = await postCtms(CTMS_REALTIME_URL, {
      MethodName: 'GetCarStatus',
      custImid: session.custImid,
      Cust_IMID: session.custImid,
      Cust_ID: session.custId,
      Team_ID: session.teamId,
      teamId: session.teamId,
      SESSION_ID: session.sessionId,
    });

    if (rtRes?.status !== 1 || !Array.isArray(rtRes?.result)) {
      // Clear cached session and retry once on invalid session
      sessionCache.clear();
      throw new Error(rtRes?.error || 'CTMS trả về dữ liệu thời gian thực không hợp lệ.');
    }

    const statusByUnicode = new Map<string, any>();
    for (const row of rtRes.result) {
      if (row?.Car_Unicode) {
        statusByUnicode.set(String(row.Car_Unicode), row);
      }
    }

    const nowIso = new Date().toISOString();
    let matchedCount = 0;

    for (const plate of group.plates) {
      const carMeta = session.carUnicodeByPlate.get(plate);
      const row = carMeta ? statusByUnicode.get(carMeta.unicode) : undefined;
      if (!carMeta || !row) {
        vehicles.set(plate, {
          synced: false,
          activity: 'unsynced',
          activityLabel: 'Chưa tìm thấy trên tài khoản CTMS',
          unsyncedReason: `Không tìm thấy BKS ${plate} trong danh sách xe của tài khoản ${cred.companyCode}/${cred.username}.`,
        });
        continue;
      }

      const lat = typeof row.Log_GISY === 'number' ? row.Log_GISY : Number(row.Log_GISY);
      const lng = typeof row.Log_GISX === 'number' ? row.Log_GISX : Number(row.Log_GISX);
      const hasValidCoords =
        Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) > 0.1 && Math.abs(lng) > 0.1;
      const speed =
        row.Log_Speed !== null && row.Log_Speed !== undefined ? Number(row.Log_Speed) : null;
      const io1On = typeof row.Log_IO1 === 'boolean' ? row.Log_IO1 : null;
      const mapped = mapCtmsStatus(row.CarStatus, speed, row.LostContactType, row.IsLostAcc, io1On);
      const gpsValid = row.Log_Status === 'A' ? true : row.Log_Status === 'V' ? false : null;
      const effectiveActivity: VehicleActivityState = hasValidCoords ? mapped.activity : 'lost_signal';
      const effectiveLabel = hasValidCoords ? mapped.label : 'Mất tín hiệu GPS';

      matchedCount++;
      vehicles.set(plate, {
        displayBks: carMeta.displayPlate || plate,
        synced: hasValidCoords,
        activity: effectiveActivity,
        activityLabel: effectiveLabel,
        unsyncedReason: hasValidCoords ? null : 'Thiết bị chưa có tọa độ GPS hợp lệ trên CTMS.',
        lat: hasValidCoords ? lat : null,
        lng: hasValidCoords ? lng : null,
        address: row.Address ? String(row.Address).trim() : null,
        speedKmh: Number.isFinite(speed) ? speed : null,
        headingDeg:
          row.Log_Direct !== null && row.Log_Direct !== undefined ? Number(row.Log_Direct) : null,
        engineOn: mapped.engineInferred,
        gpsValid,
        driverName:
          (row.currentDriverName && String(row.currentDriverName).trim()) ||
          (row.Car_Driver && String(row.Car_Driver).trim()) ||
          carMeta.driverName,
        deviceUpdatedAt: parseCtmsTimestamp(row.Log_DTime),
        syncedAt: nowIso,
        statusDuration: row.StatusKeepTime ? String(row.StatusKeepTime).trim() || null : null,
        portalDeviceId: carMeta.unicode,
        rawStatusText: [
          `CarStatus=${row.CarStatus ?? ''}`,
          Number(row.LostContactType) === 1 ? 'LostContact=1' : null,
          row.IsLostAcc ? 'IsLostAcc=true' : null,
          row.Log_CSQ ? `CSQ=${row.Log_CSQ}` : null,
        ]
          .filter(Boolean)
          .join(', '),
      });
    }

    const state: PortalSyncState =
      matchedCount === group.plates.length
        ? 'synced'
        : matchedCount > 0
          ? 'partial'
          : 'error';
    return {
      state,
      message:
        matchedCount === group.plates.length
          ? `Đã kết nối trực tiếp CTMS · Đồng bộ ${matchedCount}/${group.plates.length} xe`
          : `Đồng bộ ${matchedCount}/${group.plates.length} xe từ CTMS`,
      vehicles,
    };
  } catch (err: any) {
    const msg = String(err?.message || 'Lỗi kết nối CTMS');
    const isAuth = msg.startsWith('AUTH_BLOCKED:') || msg.toLowerCase().includes('password');
    return {
      state: isAuth ? 'blocked_auth' : 'error',
      message: msg.replace(/^AUTH_BLOCKED:\s*/, ''),
      vehicles,
    };
  }
}

export async function fetchCtmsHistory(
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
  const session = await ensureCtmsSession(cred);
  const carMeta = session.carUnicodeByPlate.get(normalizePlate(bks));
  if (!carMeta) {
    return {
      available: false,
      message: `Không tìm thấy xe ${bks} trên tài khoản CTMS ${cred.companyCode}.`,
      points: [],
      segments: [],
    };
  }

  const slices = splitDateRangeIntoSlices(startDate, endDate, 7 * 24 * 60 * 60 * 1000);
  const sliceResults = await runWithConcurrency(slices, 3, async (slice) => {
    const res = await postCtms(
      CTMS_STATS_URL,
      {
        MethodName: 'GetHistoryTrack',
        custImid: session.custImid,
        Cust_IMID: session.custImid,
        Cust_ID: session.custId,
        Team_ID: session.teamId,
        teamId: session.teamId,
        SESSION_ID: session.sessionId,
        Car_Unicode: carMeta.unicode,
        StartTime: formatCtmsDateTime(slice.start),
        EndTime: formatCtmsDateTime(slice.end),
        BackUp_Data: null,
        isCassandra: false,
      },
      25000,
    );
    return res;
  });

  const anySucceeded = sliceResults.some((res) => res?.status === 1 && Array.isArray(res?.result));
  if (!anySucceeded) {
    const firstErr = sliceResults.find((res) => res?.error)?.error;
    return {
      available: false,
      message: firstErr || 'CTMS chưa trả về dữ liệu hành trình trong khoảng thời gian này.',
      points: [],
      segments: [],
    };
  }

  const validPoints: RouteHistoryPoint[] = [];
  for (const res of sliceResults) {
    if (res?.status !== 1 || !Array.isArray(res?.result)) continue;
    for (const row of res.result as any[]) {
      let lat = Number(row.Log_GISY);
      let lng = Number(row.Log_GISX);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      if (Math.abs(lat) > 90) lat = lat / 1e6;
      if (Math.abs(lng) > 180) lng = lng / 1e6;
      if (Math.abs(lat) < 0.1 || Math.abs(lng) < 0.1) continue;

      const speed =
        row.Log_Speed !== null && row.Log_Speed !== undefined ? Number(row.Log_Speed) : null;
      const mapped = mapCtmsStatus(row.CarStatus, speed, null);

      validPoints.push({
        lat,
        lng,
        timestamp: parseCtmsTimestamp(row.Log_DTime) || '',
        speedKmh: Number.isFinite(speed) ? speed : null,
        headingDeg:
          row.Log_Direct !== null && row.Log_Direct !== undefined ? Number(row.Log_Direct) : null,
        address: row.Address ? String(row.Address).trim() : null,
        statusLabel: mapped.label,
        engineOn: speed !== null && speed > 0 ? true : null,
      });
    }
  }

  const sortedPoints = dedupeAndSortHistoryPoints(validPoints);
  const points = smartDownsampleHistoryPoints(sortedPoints, MAX_HISTORY_POINTS);

  return {
    available: true,
    message: formatHistorySummaryMessage('CTMS', sortedPoints.length, points.length),
    points,
    segments: [],
  };
}
