import type {
  ContainerVehicle,
  FleetGroupId,
  FleetGroupMeta,
  FleetStatusResponse,
  PortalSyncState,
  VehicleHistoryResponse,
} from '../src/types/fleet.js';
import { fetchAdsunHistory, syncAdsunGroup } from './connectors/adsunConnector.js';
import { fetchCtmsHistory, syncCtmsGroup } from './connectors/ctmsConnector.js';
import { fetchTrucHistory, syncTrucGroup } from './connectors/trucConnector.js';
import { fetchVTracking2History, syncVTracking2Group } from './connectors/vtracking2Connector.js';
import { credentialStore } from './credentialStore.js';
import {
  findGroupByPlate,
  FLEET_GROUPS,
  getGroupById,
  normalizePlate,
} from './fleetCatalog.js';

interface GroupStatusRecord {
  state: PortalSyncState;
  message: string;
  lastCheckedAt: string | null;
  syncedCount: number;
}

class FleetSyncService {
  private vehicleMap = new Map<string, ContainerVehicle>();
  private groupStatusMap = new Map<FleetGroupId, GroupStatusRecord>();
  private lastSyncAt: string | null = null;
  private syncInFlight: Promise<FleetStatusResponse> | null = null;

  constructor() {
    this.initializeBaselineFleet();
  }

  private initializeBaselineFleet(): void {
    for (const group of FLEET_GROUPS) {
      this.groupStatusMap.set(group.id, {
        state: 'pending',
        message: 'Đang chờ đồng bộ lần đầu...',
        lastCheckedAt: null,
        syncedCount: 0,
      });

      for (const plate of group.plates) {
        this.vehicleMap.set(plate, this.createBaseVehicle(group, plate));
      }
    }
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
      activityLabel: 'Đang chờ đồng bộ',
      unsyncedReason: 'Chưa nhận dữ liệu từ cổng định vị.',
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

  private async syncSingleGroup(group: FleetGroupMeta): Promise<void> {
    const cred = credentialStore.get(group.id);
    let result: {
      state: PortalSyncState;
      message: string;
      vehicles: Map<string, Partial<ContainerVehicle>>;
    };

    switch (group.provider) {
      case 'ctms':
        result = await syncCtmsGroup(group, cred);
        break;
      case 'adsun':
        result = await syncAdsunGroup(group, cred);
        break;
      case 'truc':
        result = await syncTrucGroup(group, cred);
        break;
      case 'vtracking2':
        result = await syncVTracking2Group(group, cred);
        break;
    }

    const checkedAt = new Date().toISOString();
    let syncedCount = 0;

    for (const plate of group.plates) {
      const base = this.createBaseVehicle(group, plate);
      const patch = result.vehicles.get(plate);
      const merged: ContainerVehicle = patch
        ? {
            ...base,
            ...patch,
          }
        : {
            ...base,
            synced: false,
            activity: 'unsynced',
            activityLabel: 'Chưa đồng bộ',
            unsyncedReason: result.message,
          };

      if (merged.synced) {
        syncedCount++;
      }
      this.vehicleMap.set(plate, merged);
    }

    this.groupStatusMap.set(group.id, {
      state: result.state,
      message: result.message,
      lastCheckedAt: checkedAt,
      syncedCount,
    });
  }

  async syncAll(): Promise<FleetStatusResponse> {
    if (this.syncInFlight) {
      return this.syncInFlight;
    }

    this.syncInFlight = (async () => {
      try {
        await Promise.all(FLEET_GROUPS.map((group) => this.syncSingleGroup(group)));
        this.lastSyncAt = new Date().toISOString();
        return this.getSnapshot();
      } finally {
        this.syncInFlight = null;
      }
    })();

    return this.syncInFlight;
  }

  async syncGroupById(groupId: FleetGroupId): Promise<FleetStatusResponse> {
    const group = getGroupById(groupId);
    if (!group) {
      throw new Error(`Nhóm xe không tồn tại: ${groupId}`);
    }
    await this.syncSingleGroup(group);
    this.lastSyncAt = new Date().toISOString();
    return this.getSnapshot();
  }

  getSnapshot(): FleetStatusResponse {
    const vehicles = Array.from(this.vehicleMap.values());
    const accounts = credentialStore.toSanitizedList(this.groupStatusMap);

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

  async getVehicleHistory(
    bksInput: string,
    startDate: Date,
    endDate: Date,
  ): Promise<VehicleHistoryResponse> {
    const plate = normalizePlate(bksInput);
    const group = findGroupByPlate(plate);
    if (!group) {
      throw new Error(`Biển kiểm soát ${bksInput} không thuộc danh sách 25 xe Cont theo dõi.`);
    }

    const cred = credentialStore.get(group.id);
    let hist: {
      available: boolean;
      message: string;
      points: VehicleHistoryResponse['points'];
      segments: VehicleHistoryResponse['segments'];
    };

    try {
      switch (group.provider) {
        case 'ctms':
          hist = await fetchCtmsHistory(cred, plate, startDate, endDate);
          break;
        case 'adsun':
          hist = await fetchAdsunHistory(cred, plate, startDate, endDate);
          break;
        case 'truc':
          hist = await fetchTrucHistory(cred, plate, startDate, endDate);
          break;
        case 'vtracking2':
          hist = await fetchVTracking2History(cred, plate, startDate, endDate);
          break;
      }
    } catch (err: any) {
      hist = {
        available: false,
        message: String(err?.message || 'Lỗi khi truy xuất lịch sử hành trình từ cổng định vị.'),
        points: [],
        segments: [],
      };
    }

    return {
      bks: plate,
      groupId: group.id,
      groupName: group.name,
      providerLabel: group.providerLabel,
      startTime: startDate.toISOString(),
      endTime: endDate.toISOString(),
      available: hist.available,
      message: hist.message,
      points: hist.points,
      segments: hist.segments,
    };
  }
}

export const fleetSyncService = new FleetSyncService();
