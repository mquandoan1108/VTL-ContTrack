export type FleetGroupId =
  | 'cont_treo'
  | 'cont_dien'
  | 'cont_howo'
  | 'cont_chenglong'
  | 'cont_hoa_phat';

export type PortalProvider = 'ctms' | 'adsun' | 'truc' | 'vtracking2';

export type PortalSyncState =
  | 'synced'
  | 'partial'
  | 'captcha_required'
  | 'blocked_auth'
  | 'error'
  | 'pending';

export type VehicleActivityState =
  | 'running'
  | 'idle'
  | 'stopped'
  | 'lost_signal'
  | 'unsynced';

export interface FleetGroupMeta {
  id: FleetGroupId;
  name: string;
  provider: PortalProvider;
  providerLabel: string;
  portalUrl: string;
  colorHex: string;
  plates: string[];
}

export interface SanitizedPortalAccount {
  id: FleetGroupId;
  name: string;
  provider: PortalProvider;
  providerLabel: string;
  portalUrl: string;
  colorHex: string;
  companyCode: string;
  username: string;
  hasPassword: boolean;
  hasApiToken: boolean;
  plates: string[];
  syncState: PortalSyncState;
  syncMessage: string;
  lastCheckedAt: string | null;
  syncedCount: number;
}

export interface ContainerVehicle {
  bks: string;
  displayBks: string;
  groupId: FleetGroupId;
  groupName: string;
  groupColor: string;
  provider: PortalProvider;
  providerLabel: string;
  portalUrl: string;
  synced: boolean;
  activity: VehicleActivityState;
  activityLabel: string;
  unsyncedReason: string | null;
  lat: number | null;
  lng: number | null;
  address: string | null;
  speedKmh: number | null;
  headingDeg: number | null;
  engineOn: boolean | null;
  gpsValid: boolean | null;
  driverName: string | null;
  deviceUpdatedAt: string | null;
  syncedAt: string | null;
  statusDuration: string | null;
  portalDeviceId: string | null;
  rawStatusText: string | null;
}

export interface FleetStatusResponse {
  vehicles: ContainerVehicle[];
  accounts: SanitizedPortalAccount[];
  lastSyncAt: string | null;
  summary: {
    total: number;
    synced: number;
    unsynced: number;
    running: number;
    stopped: number;
    lostSignal: number;
  };
}

export interface RouteHistoryPoint {
  lat: number;
  lng: number;
  timestamp: string;
  speedKmh: number | null;
  headingDeg: number | null;
  address: string | null;
  statusLabel: string;
  engineOn: boolean | null;
}

export interface RouteTripSegment {
  type: 'run' | 'stop';
  startTime: string;
  endTime: string;
  durationSec: number | null;
  distanceKm: number | null;
  avgSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  startLat: number | null;
  startLng: number | null;
  endLat: number | null;
  endLng: number | null;
  startAddress: string | null;
  endAddress: string | null;
  label: string;
}

export interface VehicleHistoryResponse {
  bks: string;
  groupId: FleetGroupId;
  groupName: string;
  providerLabel: string;
  startTime: string;
  endTime: string;
  available: boolean;
  message: string;
  points: RouteHistoryPoint[];
  segments: RouteTripSegment[];
}

export interface GroundingPlaceLink {
  title: string;
  uri: string;
  reviewSnippets: string[];
}

export interface PlaceGroundingResponse {
  bks: string;
  lat: number;
  lng: number;
  summaryMarkdown: string;
  places: GroundingPlaceLink[];
}
