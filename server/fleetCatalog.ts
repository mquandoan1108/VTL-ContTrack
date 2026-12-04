import type { FleetGroupId, FleetGroupMeta } from '../src/types/fleet.js';

export const ALLOWED_PORTAL_HOSTS = new Set<string>([
  'www.ctms.vn',
  'fms.ctms.vn',
  'slt.ctms.vn',
  'dinhvi.adsun.vn',
  'auth.adsun.vn',
  'systemroute.adsun.vn',
  'realtimedata.adsun.vn',
  'gps.truc.com.vn',
  'gps.gotrack.vn',
  'vtracking2.viettel.vn',
]);

export function normalizePlate(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export const FLEET_GROUPS: FleetGroupMeta[] = [
  {
    id: 'cont_treo',
    name: 'Cont Treo',
    provider: 'ctms',
    providerLabel: 'CTMS (EUP)',
    portalUrl: 'https://www.ctms.vn/?Logout=true#elogin.html',
    colorHex: '#2563EB',
    plates: [
      '29K04302',
      '29K04410',
      '29K04483',
      '29K04522',
      '29K04689',
      '29K04802',
      '29K04835',
    ],
  },
  {
    id: 'cont_dien',
    name: 'Cont Điện',
    provider: 'ctms',
    providerLabel: 'CTMS (EUP)',
    portalUrl: 'https://www.ctms.vn/?Logout=true#elogin.html',
    colorHex: '#0D9488',
    plates: [
      '29KT01984',
      '29KT01987',
      '29KT01990',
      '29KT01992',
      '29KT01995',
      '29KT01996',
      '29KT01998',
      '29KT02000',
      '29KT02006',
      '29KT02008',
      '29KT02016',
      '29KT02022',
    ],
  },
  {
    id: 'cont_howo',
    name: 'Cont Howo',
    provider: 'adsun',
    providerLabel: 'Adsun GPS',
    portalUrl: 'https://dinhvi.adsun.vn/',
    colorHex: '#D97706',
    plates: ['26H03708', '15H30918'],
  },
  {
    id: 'cont_chenglong',
    name: 'Cont ChengLong',
    provider: 'truc',
    providerLabel: 'Truc GPS',
    portalUrl: 'https://gps.truc.com.vn/',
    colorHex: '#7C3AED',
    plates: ['89H07643', '89H07661', '89H07665'],
  },
  {
    id: 'cont_hoa_phat',
    name: 'Cont Hòa Phát',
    provider: 'vtracking2',
    providerLabel: 'Viettel VTracking2',
    portalUrl: 'https://vtracking2.viettel.vn/',
    colorHex: '#DC2626',
    plates: ['29E51730'],
  },
];

export const ALL_TARGET_PLATES: string[] = FLEET_GROUPS.flatMap((g) => g.plates);

export function getGroupById(groupId: FleetGroupId): FleetGroupMeta | undefined {
  return FLEET_GROUPS.find((g) => g.id === groupId);
}

export function findGroupByPlate(bks: string): FleetGroupMeta | undefined {
  const norm = normalizePlate(bks);
  return FLEET_GROUPS.find((g) => g.plates.includes(norm));
}

export function isAllowedPortalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_PORTAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}
