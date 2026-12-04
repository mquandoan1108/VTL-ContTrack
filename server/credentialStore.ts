import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  FleetGroupId,
  PortalSyncState,
  SanitizedPortalAccount,
} from '../src/types/fleet.js';
import { FLEET_GROUPS } from './fleetCatalog.js';

export interface StoredPortalCredential {
  id: FleetGroupId;
  companyCode: string;
  username: string;
  password: string;
  apiToken: string;
  updatedAt: string;
}

interface EncryptedPayload {
  iv: string;
  tag: string;
  data: string;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const CREDENTIALS_FILE = path.join(DATA_DIR, 'portal-accounts.enc.json');
const MASTER_KEY_FILE = path.join(DATA_DIR, '.master.key');

const INITIAL_BOOTSTRAP: Record<
  FleetGroupId,
  { companyCode: string; username: string; password: string; apiToken: string }
> = {
  cont_treo: {
    companyCode: process.env.CTMS_TREO_COMPANY || 'hoangminhexpress',
    username: process.env.CTMS_TREO_USERNAME || 'contviettel',
    password: process.env.CTMS_TREO_PASSWORD || 'viettel1997',
    apiToken: process.env.CTMS_TREO_TOKEN || '',
  },
  cont_dien: {
    companyCode: process.env.CTMS_DIEN_COMPANY || 'viettelpost40',
    username: process.env.CTMS_DIEN_USERNAME || 'viettelpost40',
    password: process.env.CTMS_DIEN_PASSWORD || '123456#A',
    apiToken: process.env.CTMS_DIEN_TOKEN || '',
  },
  cont_howo: {
    companyCode: '',
    username: process.env.ADSUN_HOWO_USERNAME || 'viettelpost',
    password: process.env.ADSUN_HOWO_PASSWORD || '12345',
    apiToken: process.env.ADSUN_HOWO_TOKEN || '',
  },
  cont_chenglong: {
    companyCode: '',
    username: process.env.TRUC_CHENGLONG_USERNAME || 'Thuananhn',
    password: process.env.TRUC_CHENGLONG_PASSWORD || '123456',
    apiToken: process.env.TRUC_CHENGLONG_TOKEN || '',
  },
  cont_hoa_phat: {
    companyCode: '',
    username: process.env.VT2_HOAPHAT_USERNAME || 'vtp_highwayvietnam',
    password: process.env.VT2_HOAPHAT_PASSWORD || 'Viettel@2025',
    apiToken: process.env.VT2_HOAPHAT_TOKEN || '',
  },
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function getMasterKey(): Buffer {
  const envKey = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (envKey) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  ensureDataDir();
  if (fs.existsSync(MASTER_KEY_FILE)) {
    const hex = fs.readFileSync(MASTER_KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(MASTER_KEY_FILE, key.toString('hex'), { mode: 0o600 });
  return key;
}

function encryptCredentials(records: StoredPortalCredential[]): EncryptedPayload {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(records);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: encrypted.toString('hex'),
  };
}

function decryptCredentials(payload: EncryptedPayload): StoredPortalCredential[] | null {
  try {
    const key = getMasterKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(payload.iv, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.data, 'hex')),
      decipher.final(),
    ]);
    const parsed = JSON.parse(decrypted.toString('utf8'));
    if (!Array.isArray(parsed)) return null;
    return parsed as StoredPortalCredential[];
  } catch {
    return null;
  }
}

class CredentialStore {
  private credentials = new Map<FleetGroupId, StoredPortalCredential>();

  constructor() {
    this.loadOrSeed();
  }

  private loadOrSeed(): void {
    ensureDataDir();
    if (fs.existsSync(CREDENTIALS_FILE)) {
      try {
        const raw = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8')) as EncryptedPayload;
        const decoded = decryptCredentials(raw);
        if (decoded && decoded.length > 0) {
          for (const item of decoded) {
            this.credentials.set(item.id, item);
          }
        }
      } catch {
        // Re-seed if encrypted store is corrupted or key rotated
      }
    }

    let changed = false;
    const now = new Date().toISOString();
    for (const group of FLEET_GROUPS) {
      if (!this.credentials.has(group.id)) {
        const seed = INITIAL_BOOTSTRAP[group.id];
        this.credentials.set(group.id, {
          id: group.id,
          companyCode: seed.companyCode,
          username: seed.username,
          password: seed.password,
          apiToken: seed.apiToken,
          updatedAt: now,
        });
        changed = true;
      }
    }
    if (changed || !fs.existsSync(CREDENTIALS_FILE)) {
      this.persist();
    }
  }

  private persist(): void {
    ensureDataDir();
    const payload = encryptCredentials(Array.from(this.credentials.values()));
    fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  }

  get(id: FleetGroupId): StoredPortalCredential {
    const found = this.credentials.get(id);
    if (!found) {
      throw new Error(`Không tìm thấy nhóm tài khoản: ${id}`);
    }
    return { ...found };
  }

  update(
    id: FleetGroupId,
    patch: {
      companyCode?: string;
      username?: string;
      password?: string;
      apiToken?: string;
      clearApiToken?: boolean;
    },
  ): StoredPortalCredential {
    const current = this.get(id);
    const next: StoredPortalCredential = {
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
      updatedAt: new Date().toISOString(),
    };
    this.credentials.set(id, next);
    this.persist();
    return { ...next };
  }

  toSanitizedList(
    statusMap: Map<
      FleetGroupId,
      { state: PortalSyncState; message: string; lastCheckedAt: string | null; syncedCount: number }
    >,
  ): SanitizedPortalAccount[] {
    return FLEET_GROUPS.map((group) => {
      const cred = this.get(group.id);
      const st = statusMap.get(group.id) ?? {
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
  }
}

export const credentialStore = new CredentialStore();
