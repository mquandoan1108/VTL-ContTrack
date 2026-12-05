import type {
  FleetGroupId,
  FleetStatusResponse,
  PlaceGroundingResponse,
  VehicleHistoryResponse,
} from '../types/fleet';
import { browserFleetClient } from './browserFleetClient';

const BACKEND_URL_STORAGE_KEY = 'conttrack_backend_url';

export type ConnectionMode = 'backend' | 'static';

class StaticHostingFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaticHostingFallbackError';
  }
}

let activeConnectionMode: ConnectionMode = 'backend';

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
  return typeof envUrl === 'string' && envUrl.trim() ? envUrl.trim().replace(/\/+$/, '') : '';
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

async function fetchBackendJson<T>(path: string, init?: RequestInit): Promise<T> {
  const baseUrl = getConfiguredBackendUrl();
  const targetUrl = `${baseUrl}${path}`;

  let res: Response;
  try {
    res = await fetch(targetUrl, init);
  } catch (err: any) {
    if (!baseUrl) {
      throw new StaticHostingFallbackError(err?.message || 'Không tìm thấy máy chủ API.');
    }
    throw new Error(`Không thể kết nối tới máy chủ Backend (${baseUrl}).`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!baseUrl) {
      throw new StaticHostingFallbackError(
        `Máy chủ tĩnh trả về HTTP ${res.status} (không phải JSON).`,
      );
    }
    throw new Error(`Máy chủ Backend (${baseUrl}) trả về định dạng không hợp lệ (HTTP ${res.status}).`);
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
