import {
  findGroupByPlate,
  FLEET_GROUPS,
  getGroupById,
  normalizePlate,
} from '../data/fleetCatalog';
import type {
  ContainerVehicle,
  FleetGroupId,
  FleetGroupMeta,
  FleetStatusResponse,
  PortalSyncState,
  RouteHistoryPoint,
  RouteTripSegment,
  SanitizedPortalAccount,
  VehicleActivityState,
  VehicleHistoryResponse,
} from '../types/fleet';
import {
  dedupeAndSortHistoryPoints,
  formatHistorySummaryMessage,
  MAX_HISTORY_POINTS,
  MAX_HISTORY_RANGE_MS,
  runWithConcurrency,
  smartDownsampleHistoryPoints,
  splitDateRangeIntoSlices,
} from '../utils/historySampling';

export interface BrowserPortalCredential {
  id: FleetGroupId;
  companyCode: string;
  username: string;
  password: string;
  apiToken: string;
}

interface GroupStatusRecord {
  state: PortalSyncState;
  message: string;
  lastCheckedAt: string | null;
  syncedCount: number;
}

const CREDENTIALS_STORAGE_KEY = 'conttrack_browser_credentials_v1';

const CTMS_LOGIN_URL = 'https://slt.ctms.vn/Eup_Login_SOAP/Eup_Login_SOAP';
const CTMS_REALTIME_URL = 'https://slt.ctms.vn/Eup_RealTime_SOAP/Eup_RealTime_SOAP';
const CTMS_STATS_URL = 'https://slt.ctms.vn/Eup_Statistics_SOAP/Eup_Statistics_SOAP';

const ADSUN_LOGIN_URL = 'https://auth.adsun.vn/Auth/LoginV4';
const ADSUN_COMPANIES_URL = 'https://systemroute.adsun.vn/api/Company/GetAllCompany';
const ADSUN_DEVICES_URL = 'https://systemroute.adsun.vn/api/Device/GetDeviceStatusByCompanyId';
const ADSUN_TRIP_URL = 'https://systemroute.adsun.vn/api/device/GetDeviceTripBySerial';

const TRUC_API_BASE = 'https://gps.gotrack.vn/api';
const TRUC_APP_ID = 'Mr2n4FaCO8XdS7K6x4sHbIT6L+Gumltq7dy/EW0eIXQ=';

function formatVnDateTimeParam(date: Date): string {
  const vnTime = new Date(date.getTime() + 7 * 3600 * 1000);
  return vnTime.toISOString().slice(0, 19).replace('T', ' ');
}

function parseCtmsTimestamp(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('T')) return trimmed;
  const d = new Date(trimmed.replace(' ', 'T') + '+07:00');
  return Number.isNaN(d.getTime()) ? trimmed : d.toISOString();
}

function parseAdsunTime(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed.endsWith('Z') || trimmed.includes('+') ? trimmed : `${trimmed}+07:00`);
  return Number.isNaN(d.getTime()) ? trimmed : d.toISOString();
}

function parseUtcSeconds(raw: unknown): string | null {
  const sec = Number(raw);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const d = new Date(sec * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 12000,
): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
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
  if (code === 10) {
    return { activity: 'idle', label: 'Dừng nổ máy', engineInferred: true };
  }
  if (code === 0) {
    return io1On === true
      ? { activity: 'idle', label: 'Dừng nổ máy', engineInferred: true }
      : { activity: 'stopped', label: 'Đang dừng', engineInferred: true };
  }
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

interface CtmsSession {
  custImid: string;
  custId: string;
  teamId: string;
  sessionId: string;
  carUnicodeByPlate: Map<string, { unicode: string; driverName: string | null; displayPlate: string }>;
  expiresAt: number;
}

interface AdsunSession {
  token: string;
  companyIds: number[];
  deviceMetaByPlate: Map<string, { companyId: number; serial: string }>;
  expiresAt: number;
}

interface TrucSession {
  token: string;
  deviceIdByPlate: Map<string, string>;
  expiresAt: number;
}

class BrowserFleetClient {
  private vehicleMap = new Map<string, ContainerVehicle>();
  private groupStatusMap = new Map<FleetGroupId, GroupStatusRecord>();
  private credentials = new Map<FleetGroupId, BrowserPortalCredential>();
  private lastSyncAt: string | null = null;

  private ctmsCache = new Map<string, CtmsSession>();
  private adsunCache = new Map<string, AdsunSession>();
  private trucCache = new Map<string, TrucSession>();
  private snapshotLoaded = false;
  private hasSnapshotForGroup = new Set<FleetGroupId>();

  constructor() {
    this.loadCredentials();
    this.initializeBaseline();
  }

  private async ensureSnapshotLoaded(): Promise<void> {
    if (this.snapshotLoaded || typeof window === 'undefined') return;
    this.snapshotLoaded = true;
    try {
      const res = await fetch('./fleet-snapshot.json', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) return;
      const data = (await res.json()) as FleetStatusResponse;
      if (!Array.isArray(data?.vehicles) || !Array.isArray(data?.accounts)) return;

      for (const v of data.vehicles) {
        if (v?.bks && this.vehicleMap.has(v.bks)) {
          this.vehicleMap.set(v.bks, v);
        }
      }

      for (const acc of data.accounts) {
        if (!acc?.id) continue;
        if (acc.syncedCount > 0) {
          this.hasSnapshotForGroup.add(acc.id);
        }
        this.groupStatusMap.set(acc.id, {
          state: acc.syncState,
          message: acc.syncMessage,
          lastCheckedAt: acc.lastCheckedAt,
          syncedCount: acc.syncedCount,
        });
        const existingCred = this.getCred(acc.id);
        if (!existingCred.companyCode && !existingCred.username) {
          this.credentials.set(acc.id, {
            ...existingCred,
            companyCode: acc.companyCode || '',
            username: acc.username || '',
          });
        }
      }
      if (data.lastSyncAt) {
        this.lastSyncAt = data.lastSyncAt;
      }
    } catch {
      // Snapshot is optional on static builds
    }
  }

  private loadCredentials(): void {
    let saved: Partial<Record<FleetGroupId, Partial<BrowserPortalCredential>>> = {};
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem(CREDENTIALS_STORAGE_KEY) : null;
      if (raw) {
        saved = JSON.parse(raw);
      }
    } catch {
      saved = {};
    }

    for (const group of FLEET_GROUPS) {
      const item = saved?.[group.id];
      this.credentials.set(group.id, {
        id: group.id,
        companyCode: typeof item?.companyCode === 'string' ? item.companyCode : '',
        username: typeof item?.username === 'string' ? item.username : '',
        password: typeof item?.password === 'string' ? item.password : '',
        apiToken: typeof item?.apiToken === 'string' ? item.apiToken : '',
      });
    }
  }

  private persistCredentials(): void {
    if (typeof window === 'undefined') return;
    try {
      const out: Record<string, BrowserPortalCredential> = {};
      for (const [id, cred] of this.credentials.entries()) {
        out[id] = cred;
      }
      window.localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify(out));
    } catch {
      // Ignore storage quota errors
    }
  }

  private initializeBaseline(): void {
    for (const group of FLEET_GROUPS) {
      const cred = this.getCred(group.id);
      const hasAuth = this.hasCredentials(group, cred);
      this.groupStatusMap.set(group.id, {
        state: group.provider === 'vtracking2' ? 'error' : hasAuth ? 'pending' : 'pending',
        message:
          group.provider === 'vtracking2'
            ? 'Cổng Viettel VTracking2 yêu cầu máy chủ Backend (CORS/Cookie). Nhập URL máy chủ Backend ở phía trên để đồng bộ.'
            : hasAuth
              ? 'Sẵn sàng đồng bộ trực tiếp từ trình duyệt.'
              : 'Chưa có thông tin đăng nhập trên trình duyệt. Nhập tài khoản bên dưới và bấm "Lưu & Đồng bộ".',
        lastCheckedAt: null,
        syncedCount: 0,
      });

      for (const plate of group.plates) {
        this.vehicleMap.set(plate, this.createBaseVehicle(group, plate));
      }
    }
  }

  private hasCredentials(group: FleetGroupMeta, cred: BrowserPortalCredential): boolean {
    if (group.provider === 'ctms') {
      return Boolean(cred.companyCode.trim() && cred.username.trim() && cred.password);
    }
    return Boolean((cred.username.trim() && cred.password) || cred.apiToken.trim());
  }

  private getCred(id: FleetGroupId): BrowserPortalCredential {
    return (
      this.credentials.get(id) ?? {
        id,
        companyCode: '',
        username: '',
        password: '',
        apiToken: '',
      }
    );
  }

  private createBaseVehicle(group: FleetGroupMeta, plate: string): ContainerVehicle {
    return {
      bks: plate,
      displayBks: plate,
      groupId: group.id,
      groupName: group.name,
      groupColor: group.colorHex,
      provider: group.provider,
      providerLabel: group.providerLabel,
      portalUrl: group.portalUrl,
      synced: false,
      activity: 'unsynced',
      activityLabel: 'Chưa đồng bộ',
      unsyncedReason:
        group.provider === 'vtracking2'
          ? 'Viettel VTracking2 yêu cầu URL máy chủ Backend.'
          : 'Chưa nhập thông tin đăng nhập cổng trên trình duyệt.',
      lat: null,
      lng: null,
      address: null,
      speedKmh: null,
      headingDeg: null,
      engineOn: null,
      gpsValid: null,
      driverName: null,
      deviceUpdatedAt: null,
      syncedAt: null,
      statusDuration: null,
      portalDeviceId: null,
      rawStatusText: null,
    };
  }

  getSnapshot(): FleetStatusResponse {
    const vehicles = Array.from(this.vehicleMap.values());
    const accounts: SanitizedPortalAccount[] = FLEET_GROUPS.map((group) => {
      const cred = this.getCred(group.id);
      const st = this.groupStatusMap.get(group.id) ?? {
        state: 'pending' as PortalSyncState,
        message: 'Chưa đồng bộ',
        lastCheckedAt: null,
        syncedCount: 0,
      };
      return {
        id: group.id,
        name: group.name,
        provider: group.provider,
        providerLabel: group.providerLabel,
        portalUrl: group.portalUrl,
        colorHex: group.colorHex,
        companyCode: cred.companyCode,
        username: cred.username,
        hasPassword: cred.password.length > 0,
        hasApiToken: cred.apiToken.length > 0,
        plates: [...group.plates],
        syncState: st.state,
        syncMessage: st.message,
        lastCheckedAt: st.lastCheckedAt,
        syncedCount: st.syncedCount,
      };
    });

    let synced = 0;
    let unsynced = 0;
    let running = 0;
    let stopped = 0;
    let lostSignal = 0;

    for (const v of vehicles) {
      if (v.synced) synced++;
      else unsynced++;

      if (v.activity === 'running') running++;
      else if (v.activity === 'stopped' || v.activity === 'idle') stopped++;
      else if (v.activity === 'lost_signal') lostSignal++;
    }

    return {
      vehicles,
      accounts,
      lastSyncAt: this.lastSyncAt,
      summary: {
        total: vehicles.length,
        synced,
        unsynced,
        running,
        stopped,
        lostSignal,
      },
    };
  }

  updateCredential(
    id: FleetGroupId,
    patch: {
      companyCode?: string;
      username?: string;
      password?: string;
      apiToken?: string;
      clearApiToken?: boolean;
    },
  ): void {
    const current = this.getCred(id);
    const next: BrowserPortalCredential = {
      ...current,
      companyCode:
        typeof patch.companyCode === 'string' ? patch.companyCode.trim() : current.companyCode,
      username: typeof patch.username === 'string' ? patch.username.trim() : current.username,
      password:
        typeof patch.password === 'string' && patch.password.length > 0
          ? patch.password
          : current.password,
      apiToken: patch.clearApiToken
        ? ''
        : typeof patch.apiToken === 'string' && patch.apiToken.trim().length > 0
          ? patch.apiToken.trim()
          : current.apiToken,
    };
    this.credentials.set(id, next);
    this.persistCredentials();
  }

  private async postCtms(url: string, param: Record<string, unknown>, timeoutMs = 12000): Promise<any> {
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

  private async ensureCtmsSession(cred: BrowserPortalCredential): Promise<CtmsSession> {
    const cacheKey = `${cred.id}:${cred.companyCode}:${cred.username}:${cred.password}`;
    const cached = this.ctmsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }

    const loginRes = await this.postCtms(CTMS_LOGIN_URL, {
      MethodName: 'Login',
      CoName: cred.companyCode,
      Account: cred.username,
      Password: cred.password,
      DeviceType: 1,
      ProgVer: 'v1.78.29.1',
      deviceId: `conttrack-web-${cred.id}`,
      osVersion: 'Browser',
      browserVersion: 'Chrome',
      Cust_SystemKind: null,
    });

    if (loginRes?.status !== 1 || !Array.isArray(loginRes?.result) || !loginRes.result[0]) {
      const errMsg = loginRes?.error || loginRes?.result?.[0]?.Cust_Msg || 'Đăng nhập CTMS thất bại';
      throw new Error(String(errMsg));
    }

    const info = loginRes.result[0];
    if (!loginRes.SESSION_ID) {
      throw new Error('Không nhận được SESSION_ID hợp lệ từ CTMS.');
    }

    const carDataRes = await this.postCtms(CTMS_LOGIN_URL, {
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
    this.ctmsCache.set(cacheKey, session);
    return session;
  }

  private async ensureAdsunSession(cred: BrowserPortalCredential): Promise<AdsunSession> {
    const cacheKey = `${cred.id}:${cred.username}:${cred.password}:${cred.apiToken}`;
    const cached = this.adsunCache.get(cacheKey);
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
        throw new Error(loginRes?.Description || 'Đăng nhập cổng Adsun không thành công.');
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
    this.adsunCache.set(cacheKey, session);
    return session;
  }

  private async ensureTrucSession(cred: BrowserPortalCredential): Promise<TrucSession> {
    const cacheKey = `${cred.id}:${cred.username}:${cred.password}:${cred.apiToken}`;
    const cached = this.trucCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }

    let token = cred.apiToken?.trim() || '';
    if (!token) {
      const loginRes = await fetchJsonWithTimeout(`${TRUC_API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: cred.username,
          password: cred.password,
          type: 3,
          appId: TRUC_APP_ID,
        }),
      });
      if (loginRes?.status !== 200 || !loginRes?.result?.token) {
        throw new Error(loginRes?.message || 'Đăng nhập cổng Truc GPS không thành công.');
      }
      token = String(loginRes.result.token);
    }

    const session: TrucSession = {
      token,
      deviceIdByPlate: new Map(),
      expiresAt: Date.now() + 15 * 60 * 1000,
    };
    this.trucCache.set(cacheKey, session);
    return session;
  }

  private async syncSingleGroup(group: FleetGroupMeta): Promise<void> {
    const cred = this.getCred(group.id);
    const checkedAt = new Date().toISOString();

    if (group.provider === 'vtracking2') {
      if (this.hasSnapshotForGroup.has(group.id)) {
        const existingStatus = this.groupStatusMap.get(group.id);
        const syncedCount = group.plates.filter((p) => this.vehicleMap.get(p)?.synced).length;
        this.groupStatusMap.set(group.id, {
          state: syncedCount > 0 ? 'partial' : 'error',
          message: `Đang hiển thị vị trí đồng bộ lúc deploy (${syncedCount}/${group.plates.length} xe). Nhập URL máy chủ Backend ở trên để cập nhật thời gian thực.`,
          lastCheckedAt: existingStatus?.lastCheckedAt ?? checkedAt,
          syncedCount,
        });
        return;
      }
      const msg =
        'Cổng Viettel VTracking2 chặn CORS trình duyệt và yêu cầu Cookie phiên. Cần nhập URL máy chủ Backend trong Cài đặt cổng để đồng bộ.';
      for (const plate of group.plates) {
        this.vehicleMap.set(plate, {
          ...this.createBaseVehicle(group, plate),
          unsyncedReason: msg,
        });
      }
      this.groupStatusMap.set(group.id, {
        state: 'error',
        message: msg,
        lastCheckedAt: checkedAt,
        syncedCount: 0,
      });
      return;
    }

    if (!this.hasCredentials(group, cred)) {
      if (this.hasSnapshotForGroup.has(group.id)) {
        const existingStatus = this.groupStatusMap.get(group.id);
        const syncedCount = group.plates.filter((p) => this.vehicleMap.get(p)?.synced).length;
        this.groupStatusMap.set(group.id, {
          state: syncedCount === group.plates.length ? 'synced' : syncedCount > 0 ? 'partial' : 'pending',
          message: `Dữ liệu đồng bộ lúc deploy (${syncedCount}/${group.plates.length} xe). Nhập mật khẩu bên dưới rồi bấm "Lưu & Đồng bộ" để cập nhật trực tiếp mỗi 30s.`,
          lastCheckedAt: existingStatus?.lastCheckedAt ?? checkedAt,
          syncedCount,
        });
        return;
      }
      const msg =
        'Chưa có thông tin đăng nhập trên trình duyệt. Nhập tài khoản bên dưới và bấm "Lưu & Đồng bộ".';
      for (const plate of group.plates) {
        this.vehicleMap.set(plate, {
          ...this.createBaseVehicle(group, plate),
          unsyncedReason: msg,
        });
      }
      this.groupStatusMap.set(group.id, {
        state: 'pending',
        message: msg,
        lastCheckedAt: checkedAt,
        syncedCount: 0,
      });
      return;
    }

    let state: PortalSyncState = 'error';
    let message = '';
    const patches = new Map<string, Partial<ContainerVehicle>>();

    try {
      if (group.provider === 'ctms') {
        const session = await this.ensureCtmsSession(cred);
        const rtRes = await this.postCtms(CTMS_REALTIME_URL, {
          MethodName: 'GetCarStatus',
          custImid: session.custImid,
          Cust_IMID: session.custImid,
          Cust_ID: session.custId,
          Team_ID: session.teamId,
          teamId: session.teamId,
          SESSION_ID: session.sessionId,
        });

        if (rtRes?.status !== 1 || !Array.isArray(rtRes?.result)) {
          this.ctmsCache.clear();
          throw new Error(rtRes?.error || 'CTMS trả về dữ liệu không hợp lệ.');
        }

        const statusByUnicode = new Map<string, any>();
        for (const row of rtRes.result) {
          if (row?.Car_Unicode) statusByUnicode.set(String(row.Car_Unicode), row);
        }

        let matched = 0;
        for (const plate of group.plates) {
          const carMeta = session.carUnicodeByPlate.get(plate);
          const row = carMeta ? statusByUnicode.get(carMeta.unicode) : undefined;
          if (!carMeta || !row) continue;

          const lat = Number(row.Log_GISY);
          const lng = Number(row.Log_GISX);
          const hasCoords =
            Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) > 0.1 && Math.abs(lng) > 0.1;
          const speed =
            row.Log_Speed !== null && row.Log_Speed !== undefined ? Number(row.Log_Speed) : null;
          const io1On = typeof row.Log_IO1 === 'boolean' ? row.Log_IO1 : null;
          const mapped = mapCtmsStatus(row.CarStatus, speed, row.LostContactType, row.IsLostAcc, io1On);
          if (hasCoords) matched++;

          patches.set(plate, {
            displayBks: carMeta.displayPlate || plate,
            synced: hasCoords,
            activity: hasCoords ? mapped.activity : 'lost_signal',
            activityLabel: hasCoords ? mapped.label : 'Mất tín hiệu GPS',
            unsyncedReason: hasCoords ? null : 'Thiết bị chưa có tọa độ GPS hợp lệ.',
            lat: hasCoords ? lat : null,
            lng: hasCoords ? lng : null,
            address: row.Address ? String(row.Address).trim() : null,
            speedKmh: Number.isFinite(speed) ? speed : null,
            headingDeg:
              row.Log_Direct !== null && row.Log_Direct !== undefined ? Number(row.Log_Direct) : null,
            engineOn: mapped.engineInferred,
            gpsValid: row.Log_Status === 'A' ? true : row.Log_Status === 'V' ? false : null,
            driverName:
              (row.currentDriverName && String(row.currentDriverName).trim()) ||
              (row.Car_Driver && String(row.Car_Driver).trim()) ||
              carMeta.driverName,
            deviceUpdatedAt: parseCtmsTimestamp(row.Log_DTime),
            syncedAt: checkedAt,
            statusDuration: row.StatusKeepTime ? String(row.StatusKeepTime).trim() || null : null,
            portalDeviceId: carMeta.unicode,
            rawStatusText: `CarStatus=${row.CarStatus ?? ''}`,
          });
        }
        state = matched === group.plates.length ? 'synced' : matched > 0 ? 'partial' : 'error';
        message = `Kết nối trực tiếp trình duyệt (CTMS) · Đồng bộ ${matched}/${group.plates.length} xe`;
      } else if (group.provider === 'adsun') {
        const session = await this.ensureAdsunSession(cred);
        const deviceByPlate = new Map<string, any>();
        for (const companyId of session.companyIds) {
          const devRes = await fetchJsonWithTimeout(
            `${ADSUN_DEVICES_URL}?companyId=${encodeURIComponent(String(companyId))}`,
            { headers: { 'x-access-token': session.token, token: session.token } },
          );
          for (const row of devRes?.Datas || []) {
            const norm = normalizePlate(row?.Bs);
            if (norm) {
              deviceByPlate.set(norm, row);
              if (row?.Serial) {
                session.deviceMetaByPlate.set(norm, { companyId, serial: String(row.Serial) });
              }
            }
          }
        }

        let matched = 0;
        for (const plate of group.plates) {
          const row = deviceByPlate.get(plate);
          if (!row) continue;

          const lat = Number(row?.Location?.Lat);
          const lng = Number(row?.Location?.Lng);
          const hasCoords =
            Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) > 0.1 && Math.abs(lng) > 0.1;
          const speed = row?.speed !== null && row?.speed !== undefined ? Number(row.speed) : null;
          const engineOn = typeof row?.trangThaiMay === 'boolean' ? row.trangThaiMay : null;
          const parked = Boolean(row?.dungDo);

          let activity: VehicleActivityState = 'stopped';
          let activityLabel = 'Đang đỗ';
          if (row?.lostgsm) {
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
          }
          if (hasCoords) matched++;

          patches.set(plate, {
            displayBks: String(row.Bs || plate),
            synced: hasCoords,
            activity,
            activityLabel,
            unsyncedReason: hasCoords ? null : 'Thiết bị Adsun chưa có tọa độ GPS.',
            lat: hasCoords ? lat : null,
            lng: hasCoords ? lng : null,
            address: row?.Location?.Address ? String(row.Location.Address).trim() : null,
            speedKmh: Number.isFinite(speed) ? speed : null,
            headingDeg: row?.Angle !== null && row?.Angle !== undefined ? Number(row.Angle) : null,
            engineOn,
            gpsValid: typeof row?.statusGps === 'boolean' ? row.statusGps : null,
            driverName: row?.nameDriver ? String(row.nameDriver).trim() || null : null,
            deviceUpdatedAt: parseAdsunTime(row?.timeUpdate),
            syncedAt: checkedAt,
            portalDeviceId: row?.Serial ? String(row.Serial) : null,
          });
        }
        state = matched === group.plates.length ? 'synced' : matched > 0 ? 'partial' : 'error';
        message = `Kết nối trực tiếp trình duyệt (Adsun) · Đồng bộ ${matched}/${group.plates.length} xe`;
      } else if (group.provider === 'truc') {
        const session = await this.ensureTrucSession(cred);
        const trackRes = await fetchJsonWithTimeout(`${TRUC_API_BASE}/map/tracking`, {
          headers: { Authorization: session.token },
        });
        if (trackRes?.status !== 200) {
          this.trucCache.clear();
          throw new Error(trackRes?.message || 'Không lấy được dữ liệu Truc GPS.');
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
            if (item?.id) session.deviceIdByPlate.set(norm, String(item.id));
          }
        }

        let matched = 0;
        for (const plate of group.plates) {
          const row = byPlate.get(plate);
          if (!row) continue;

          const lat = Number(row.lat);
          const lng = Number(row.lng);
          const hasCoords =
            Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) > 0.1 && Math.abs(lng) > 0.1;
          const speed = row.speed !== null && row.speed !== undefined ? Number(row.speed) : null;
          const rawSt = String(row.status || '').toLowerCase();

          let activity: VehicleActivityState = 'stopped';
          let activityLabel = 'Đang đỗ';
          if (!hasCoords || rawSt === 'lost_gps') {
            activity = 'lost_signal';
            activityLabel = 'Mất tín hiệu GPS';
          } else if (rawSt.includes('lost')) {
            activity = 'lost_signal';
            activityLabel = 'Mất tín hiệu thiết bị';
          } else if (rawSt === 'run' || (speed ?? 0) > 0) {
            activity = 'running';
            activityLabel = (speed ?? 0) > 0 ? `Đang chạy · ${Math.round(speed!)} km/h` : 'Đang chạy';
          } else if (rawSt === 'idle') {
            activity = 'idle';
            activityLabel = 'Dừng nổ máy';
          }
          if (hasCoords) matched++;

          patches.set(plate, {
            displayBks: String(row.numberPlate || plate),
            synced: hasCoords,
            activity,
            activityLabel,
            unsyncedReason: hasCoords ? null : 'Thiết bị Truc chưa trả về tọa độ hợp lệ.',
            lat: hasCoords ? lat : null,
            lng: hasCoords ? lng : null,
            address: row.address ? String(row.address).trim() : null,
            speedKmh: Number.isFinite(speed) ? speed : null,
            headingDeg: row.direction !== null && row.direction !== undefined ? Number(row.direction) : null,
            engineOn: rawSt === 'run' ? true : rawSt === 'stop' ? false : null,
            gpsValid: row.gps !== undefined ? Number(row.gps) > 0 : hasCoords,
            driverName:
              row?.driverInfo?.hasDriver !== false && row?.driverInfo?.name
                ? String(row.driverInfo.name).trim() || null
                : null,
            deviceUpdatedAt: parseUtcSeconds(row.updatetimeUTC || row.timestampUTC),
            syncedAt: checkedAt,
            portalDeviceId: row.id ? String(row.id) : null,
          });
        }
        state = matched === group.plates.length ? 'synced' : matched > 0 ? 'partial' : 'error';
        message = `Kết nối trực tiếp trình duyệt (Truc GPS) · Đồng bộ ${matched}/${group.plates.length} xe`;
      }
    } catch (err: any) {
      state = 'error';
      message = String(err?.message || 'Lỗi kết nối cổng định vị từ trình duyệt.');
    }

    let syncedCount = 0;
    for (const plate of group.plates) {
      const base = this.createBaseVehicle(group, plate);
      const patch = patches.get(plate);
      const merged: ContainerVehicle = patch
        ? { ...base, ...patch }
        : {
            ...base,
            synced: false,
            activity: 'unsynced',
            activityLabel: 'Chưa đồng bộ',
            unsyncedReason: message,
          };
      if (merged.synced) syncedCount++;
      this.vehicleMap.set(plate, merged);
    }

    this.groupStatusMap.set(group.id, {
      state,
      message,
      lastCheckedAt: checkedAt,
      syncedCount,
    });
  }

  async syncAll(): Promise<FleetStatusResponse> {
    await this.ensureSnapshotLoaded();
    await Promise.all(FLEET_GROUPS.map((g) => this.syncSingleGroup(g)));
    if (!this.lastSyncAt) {
      this.lastSyncAt = new Date().toISOString();
    }
    return this.getSnapshot();
  }

  async syncGroupById(groupId: FleetGroupId): Promise<FleetStatusResponse> {
    await this.ensureSnapshotLoaded();
    const group = getGroupById(groupId);
    if (!group) throw new Error(`Nhóm xe không tồn tại: ${groupId}`);
    await this.syncSingleGroup(group);
    this.lastSyncAt = new Date().toISOString();
    return this.getSnapshot();
  }

  async getVehicleHistory(
    bksInput: string,
    startDate: Date,
    endDate: Date,
  ): Promise<VehicleHistoryResponse> {
    await this.ensureSnapshotLoaded();
    const plate = normalizePlate(bksInput);
    const group = findGroupByPlate(plate);
    if (!group) {
      throw new Error(`Biển kiểm soát ${bksInput} không thuộc danh sách 25 xe Cont theo dõi.`);
    }
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      throw new Error('Định dạng thời gian không hợp lệ.');
    }
    if (startDate >= endDate) {
      throw new Error('Thời gian bắt đầu phải nhỏ hơn thời gian kết thúc.');
    }
    if (endDate.getTime() - startDate.getTime() > MAX_HISTORY_RANGE_MS) {
      throw new Error('Khoảng thời gian tra cứu hành trình tối đa là 31 ngày (1 tháng).');
    }

    const cred = this.getCred(group.id);

    const empty = (message: string): VehicleHistoryResponse => ({
      bks: plate,
      groupId: group.id,
      groupName: group.name,
      providerLabel: group.providerLabel,
      startTime: startDate.toISOString(),
      endTime: endDate.toISOString(),
      available: false,
      message,
      points: [],
      segments: [],
    });

    if (group.provider === 'vtracking2') {
      return empty(
        'Viettel VTracking2 yêu cầu máy chủ Backend (CORS/Cookie). Vui lòng gắn URL máy chủ Backend ngay bên dưới để tra cứu hành trình.',
      );
    }

    if (!this.hasCredentials(group, cred)) {
      return empty(
        'Chưa có tài khoản cổng định vị trên trình duyệt. Bạn có thể gắn URL Backend hoặc đăng nhập nhanh ngay bên dưới.',
      );
    }

    try {
      if (group.provider === 'ctms') {
        const session = await this.ensureCtmsSession(cred);
        const carMeta = session.carUnicodeByPlate.get(plate);
        if (!carMeta) return empty(`Không tìm thấy xe ${plate} trên tài khoản CTMS.`);

        const slices = splitDateRangeIntoSlices(startDate, endDate, 7 * 24 * 60 * 60 * 1000);
        const sliceResults = await runWithConcurrency(slices, 3, async (slice) =>
          this.postCtms(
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
              StartTime: formatVnDateTimeParam(slice.start),
              EndTime: formatVnDateTimeParam(slice.end),
              BackUp_Data: null,
              isCassandra: false,
            },
            25000,
          ),
        );

        const anySucceeded = sliceResults.some((res) => res?.status === 1 && Array.isArray(res?.result));
        if (!anySucceeded) {
          const firstErr = sliceResults.find((res) => res?.error)?.error;
          return empty(firstErr || 'CTMS chưa trả về dữ liệu hành trình.');
        }

        const validPoints: RouteHistoryPoint[] = [];
        for (const res of sliceResults) {
          if (res?.status !== 1 || !Array.isArray(res?.result)) continue;
          for (const row of res.result) {
            let lat = Number(row.Log_GISY);
            let lng = Number(row.Log_GISX);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
            if (Math.abs(lat) > 90) lat /= 1e6;
            if (Math.abs(lng) > 180) lng /= 1e6;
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
          bks: plate,
          groupId: group.id,
          groupName: group.name,
          providerLabel: group.providerLabel,
          startTime: startDate.toISOString(),
          endTime: endDate.toISOString(),
          available: true,
          message: formatHistorySummaryMessage('CTMS', sortedPoints.length, points.length),
          points,
          segments: [],
        };
      }

      if (group.provider === 'adsun') {
        const session = await this.ensureAdsunSession(cred);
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
        if (!meta) return empty(`Không tìm thấy serial thiết bị Adsun cho xe ${plate}.`);

        const slices = splitDateRangeIntoSlices(startDate, endDate, 7 * 24 * 60 * 60 * 1000);
        const sliceResults = await runWithConcurrency(slices, 3, async (slice) => {
          const url = `${ADSUN_TRIP_URL}?companyId=${encodeURIComponent(
            String(meta.companyId),
          )}&serial=${encodeURIComponent(meta.serial)}&beginTime=${encodeURIComponent(
            formatVnDateTimeParam(slice.start),
          )}&endTime=${encodeURIComponent(formatVnDateTimeParam(slice.end))}`;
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
          bks: plate,
          groupId: group.id,
          groupName: group.name,
          providerLabel: group.providerLabel,
          startTime: startDate.toISOString(),
          endTime: endDate.toISOString(),
          available: true,
          message: formatHistorySummaryMessage('Adsun', sortedPoints.length, points.length),
          points,
          segments: [],
        };
      }

      // Truc GPS
      const session = await this.ensureTrucSession(cred);
      let deviceId = session.deviceIdByPlate.get(plate);
      if (!deviceId) {
        const trackRes = await fetchJsonWithTimeout(`${TRUC_API_BASE}/map/tracking`, {
          headers: { Authorization: session.token },
        });
        for (const item of trackRes?.result || []) {
          if (normalizePlate(item?.numberPlate || item?.name) === plate && item?.id) {
            deviceId = String(item.id);
            session.deviceIdByPlate.set(plate, deviceId);
            break;
          }
        }
      }
      if (!deviceId) return empty(`Không tìm thấy thiết bị Truc cho xe ${plate}.`);

      const segments: RouteTripSegment[] = [];
      const points: RouteHistoryPoint[] = [];
      const seenSegKeys = new Set<string>();
      const pageSize = 200;

      for (let pageNumber = 1; pageNumber <= 25; pageNumber++) {
        const routeRes = await fetchJsonWithTimeout(
          `${TRUC_API_BASE}/report/route?deviceId=${encodeURIComponent(
            deviceId,
          )}&timeFrom=${encodeURIComponent(formatVnDateTimeParam(startDate))}&timeTo=${encodeURIComponent(
            formatVnDateTimeParam(endDate),
          )}&pageNumber=${pageNumber}&pageSize=${pageSize}`,
          { headers: { Authorization: session.token } },
          25000,
        );
        if (routeRes?.status !== 200) {
          if (pageNumber === 1) {
            return empty(routeRes?.message || 'Không tải được dữ liệu hành trình từ Truc GPS.');
          }
          break;
        }

        const dayBuckets: any[] = Array.isArray(routeRes?.result?.content) ? routeRes.result.content : [];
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
            const hasStart = Number.isFinite(sLat) && Number.isFinite(sLng) && Math.abs(sLat) > 0.1;
            const hasEnd = Number.isFinite(eLat) && Number.isFinite(eLng) && Math.abs(eLat) > 0.1;
            const segType: 'run' | 'stop' = String(seg.type).toLowerCase() === 'run' ? 'run' : 'stop';
            const startTime = parseUtcSeconds(seg.from) || String(seg.fromUtc || '');
            const endTime = parseUtcSeconds(seg.to) || String(seg.toUtc || '');
            const segKey = `${segType}_${startTime}_${endTime}`;
            if (seenSegKeys.has(segKey)) continue;
            seenSegKeys.add(segKey);
            addedInPage++;

            const avgSpeedKmh = Number.isFinite(Number(seg.avgspeed)) ? Number(seg.avgspeed) : null;

            segments.push({
              type: segType,
              startTime,
              endTime,
              durationSec: Number.isFinite(Number(seg.duration)) ? Number(seg.duration) : null,
              distanceKm: Number.isFinite(Number(seg.distance)) ? Number(seg.distance) : null,
              avgSpeedKmh,
              maxSpeedKmh: Number.isFinite(Number(seg.maxspeed)) ? Number(seg.maxspeed) : null,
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
        bks: plate,
        groupId: group.id,
        groupName: group.name,
        providerLabel: group.providerLabel,
        startTime: startDate.toISOString(),
        endTime: endDate.toISOString(),
        available: true,
        message:
          segments.length > 0
            ? `Tải thành công ${segments.length} chặng hành trình (${sortedPoints.length} điểm) từ Truc GPS.`
            : 'Xe không có chặng di chuyển trong khoảng thời gian đã chọn.',
        points: sortedPoints,
        segments,
      };
    } catch (err: any) {
      return empty(err?.message || 'Lỗi khi tải lịch sử hành trình từ trình duyệt.');
    }
  }
}

export const browserFleetClient = new BrowserFleetClient();
