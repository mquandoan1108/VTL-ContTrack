export {
  ALL_TARGET_PLATES,
  findGroupByPlate,
  FLEET_GROUPS,
  getGroupById,
  normalizePlate,
} from '../src/data/fleetCatalog.js';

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

export function isAllowedPortalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_PORTAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}
