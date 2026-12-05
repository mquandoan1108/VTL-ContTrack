import type {
  FleetGroupId,
  FleetStatusResponse,
  PlaceGroundingResponse,
  VehicleHistoryResponse,
} from '../types/fleet';
import { browserFleetClient } from './browserFleetClient';

const BACKEND_URL_STORAGE_KEY = 'conttrack_backend_url';
export const DEFAULT_STATIC_BACKEND_URL = 'https://conttrack-vn-backend.onrender.com';

export type ConnectionMode = 'backend' | 'static';

class StaticHostingFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaticHostingFallbackError';
  }
}

let activeConnectionMode: ConnectionMode = 'backend';
let sessionApiAccessKey = '';

export function getConfiguredBackendUrl(): string {
  try {
    const saved =
      typeof window !== 'undefined' ? window.localStorage.getItem(BACKEND_URL_STORAGE_KEY) : null;
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore localStorage access failures
  }
  const envUrl = import.meta.env.VITE_API_BASE_URL;
  if (typeof envUrl === 'string' && envUrl.trim()) {
    return envUrl.trim().replace(/\/+$/, '');
  }
  if (isKnownStaticHost()) {
    return DEFAULT_STATIC_BACKEND_URL;
  }
  return '';
}

export function getConfiguredApiAccessKey(): string {
  if (sessionApiAccessKey.trim()) return sessionApiAccessKey.trim();
  const envKey = import.meta.env.VITE_API_ACCESS_KEY;
  return typeof envKey === 'string' && envKey.trim() ? envKey.trim() : '';
}

export function setConfiguredApiAccessKey(key: string): void {
  sessionApiAccessKey = key.trim();
}

export function setConfiguredBackendUrl(url: string): string {
  const normalized = url.trim().replace(/\/+$/, '');
  try {
    if (typeof window !== 'undefined') {
      if (normalized) {
        window.localStorage.setItem(BACKEND_URL_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(BACKEND_URL_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage failures
  }
  activeConnectionMode = 'backend';
  return normalized;
}

export function getConnectionMode(): ConnectionMode {
  return activeConnectionMode;
}

function isKnownStaticHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return host.endsWith('github.io') || host.endsWith('pages.dev') || window.location.protocol === 'file:';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildBackendHeaders(initHeaders?: HeadersInit): Headers {
  const headers = new Headers(initHeaders);
  const apiKey = getConfiguredApiAccessKey();
  if (apiKey && !headers.has('X-API-Key')) {
    headers.set('X-API-Key', apiKey);
  }
  return headers;
}

export async function testBackendHealth(
  url: string,
): Promise<{ ok: boolean; synced?: number; total?: number; message: string }> {
  const normalized = url.trim().replace(/\/+$/, '');
  if (!normalized) {
    return { ok: false, message: 'Vui lòng nhập URL máy chủ Backend hợp lệ.' };
  }
  try {
    const res = await fetch(`${normalized}/api/health`);
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return {
        ok: false,
        message: `Máy chủ phản hồi HTTP ${res.status} tại /api/health.`,
      };
    }
    const json = await res.json();
    return {
      ok: Boolean(json?.ok),
      synced: json?.summary?.synced,
      total: json?.summary?.total,
      message: `Kết nối Backend thành công (${json?.summary?.synced ?? 0}/${json?.summary?.total ?? 25} xe đã đồng bộ).`,
    };
  } catch {
    return {
      ok: false,
      message: `Không thể kết nối tới ${normalized}/api/health. Hãy kiểm tra URL hoặc CORS trên Backend.`,
    };
  }
}

async function fetchBackendJson<T>(path: string, init?: RequestInit): Promise<T> {
  const baseUrl = getConfiguredBackendUrl();
  const targetUrl = `${baseUrl}${path}`;
  const reqInit: RequestInit = {
    ...init,
    headers: buildBackendHeaders(init?.headers),
  };

  let res: Response | null = null;
  let lastError: any = null;
  const maxAttempts = baseUrl ? 5 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      res = await fetch(targetUrl, reqInit);
      if (baseUrl && (res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts - 1) {
        await sleep(3000 + attempt * 1000);
        continue;
      }
      break;
    } catch (err: any) {
      lastError = err;
      if (baseUrl && attempt < maxAttempts - 1) {
        await sleep(3000 + attempt * 1000);
        continue;
      }
    }
  }

  if (!res) {
    if (!baseUrl && isKnownStaticHost()) {
      throw new StaticHostingFallbackError(lastError?.message || 'Không tìm thấy máy chủ API.');
    }
    throw new Error(
      baseUrl
        ? `Không thể kết nối tới máy chủ Backend (${baseUrl}). Nếu dùng gói miễn phí, máy chủ có thể đang khởi động lại.`
        : lastError?.message || 'Lỗi kết nối máy chủ API.',
    );
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!baseUrl && (res.status === 404 || isKnownStaticHost())) {
      throw new StaticHostingFallbackError(
        `Máy chủ tĩnh trả về HTTP ${res.status} (không phải JSON).`,
      );
    }
    throw new Error(
      baseUrl
        ? `Máy chủ Backend (${baseUrl}) đang khởi động hoặc trả về HTTP ${res.status}.`
        : `Máy chủ trả về phản hồi không hợp lệ (HTTP ${res.status}). Vui lòng thử đồng bộ lại.`,
    );
  }

  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error || `Lỗi máy chủ (HTTP ${res.status}).`);
  }
  activeConnectionMode = 'backend';
  return json as T;
}

export async function fetchFleetStatus(): Promise<FleetStatusResponse> {
  if (activeConnectionMode === 'static' && !getConfiguredBackendUrl()) {
    return browserFleetClient.getSnapshot();
  }
  try {
    return await fetchBackendJson<FleetStatusResponse>('/api/fleet/status');
  } catch (err) {
    if (err instanceof StaticHostingFallbackError) {
      activeConnectionMode = 'static';
      return browserFleetClient.syncAll();
    }
    throw err;
  }
}

export async function syncFleet(groupId?: FleetGroupId): Promise<FleetStatusResponse> {
  if (activeConnectionMode === 'static' && !getConfiguredBackendUrl()) {
    return groupId ? browserFleetClient.syncGroupById(groupId) : browserFleetClient.syncAll();
  }
  try {
    return await fetchBackendJson<FleetStatusResponse>('/api/fleet/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(groupId ? { groupId } : {}),
    });
  } catch (err) {
    if (err instanceof StaticHostingFallbackError) {
      activeConnectionMode = 'static';
      return groupId ? browserFleetClient.syncGroupById(groupId) : browserFleetClient.syncAll();
    }
    throw err;
  }
}

export async function fetchVehicleHistory(
  bks: string,
  startDate: Date,
  endDate: Date,
): Promise<VehicleHistoryResponse> {
  if (activeConnectionMode === 'static' && !getConfiguredBackendUrl()) {
    return browserFleetClient.getVehicleHistory(bks, startDate, endDate);
  }
  const params = new URLSearchParams({
    startTime: startDate.toISOString(),
    endTime: endDate.toISOString(),
  });
  try {
    return await fetchBackendJson<VehicleHistoryResponse>(
      `/api/fleet/history/${encodeURIComponent(bks)}?${params.toString()}`,
    );
  } catch (err) {
    if (err instanceof StaticHostingFallbackError) {
      activeConnectionMode = 'static';
      return browserFleetClient.getVehicleHistory(bks, startDate, endDate);
    }
    throw err;
  }
}

export async function updatePortalAccount(
  accountId: FleetGroupId,
  payload: {
    companyCode?: string;
    username?: string;
    password?: string;
    apiToken?: string;
    clearApiToken?: boolean;
  },
): Promise<FleetStatusResponse> {
  if (activeConnectionMode === 'static' && !getConfiguredBackendUrl()) {
    browserFleetClient.updateCredential(accountId, payload);
    return browserFleetClient.syncGroupById(accountId);
  }
  try {
    return await fetchBackendJson<FleetStatusResponse>(
      `/api/accounts/${encodeURIComponent(accountId)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
  } catch (err) {
    if (err instanceof StaticHostingFallbackError) {
      activeConnectionMode = 'static';
      browserFleetClient.updateCredential(accountId, payload);
      return browserFleetClient.syncGroupById(accountId);
    }
    throw err;
  }
}

export async function testPortalAccount(accountId: FleetGroupId): Promise<FleetStatusResponse> {
  if (activeConnectionMode === 'static' && !getConfiguredBackendUrl()) {
    return browserFleetClient.syncGroupById(accountId);
  }
  try {
    return await fetchBackendJson<FleetStatusResponse>(
      `/api/accounts/${encodeURIComponent(accountId)}/test`,
      { method: 'POST' },
    );
  } catch (err) {
    if (err instanceof StaticHostingFallbackError) {
      activeConnectionMode = 'static';
      return browserFleetClient.syncGroupById(accountId);
    }
    throw err;
  }
}

export async function lookupPlaceContext(params: {
  bks: string;
  lat: number;
  lng: number;
  address?: string | null;
}): Promise<PlaceGroundingResponse> {
  if (activeConnectionMode === 'static' && !getConfiguredBackendUrl()) {
    throw new Error(
      'Tính năng tra cứu Google Maps AI yêu cầu URL máy chủ Backend (trong Cài đặt cổng). Bạn vẫn có thể bấm "Mở tọa độ trên Google Maps" bên dưới.',
    );
  }
  try {
    return await fetchBackendJson<PlaceGroundingResponse>('/api/maps/place-context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
  } catch (err) {
    if (err instanceof StaticHostingFallbackError) {
      activeConnectionMode = 'static';
      throw new Error(
        'Tính năng tra cứu Google Maps AI yêu cầu URL máy chủ Backend (trong Cài đặt cổng). Bạn vẫn có thể bấm "Mở tọa độ trên Google Maps" bên dưới.',
      );
    }
    throw err;
  }
}
