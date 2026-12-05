import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import type { FleetGroupId } from './src/types/fleet.js';
import { credentialStore } from './server/credentialStore.js';
import { findGroupByPlate, getGroupById } from './server/fleetCatalog.js';
import { fleetSyncService } from './server/fleetSyncService.js';
import { lookupVehiclePlaceContext } from './server/mapsGroundingService.js';
import { MAX_HISTORY_RANGE_MS } from './src/utils/historySampling.js';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const DEFAULT_ALLOWED_ORIGINS = new Set<string>([
  'https://mquandoan1108.github.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

function isAllowedOrigin(origin: string, hostHeader?: string): boolean {
  const configuredRaw = process.env.ALLOWED_ORIGINS?.trim();
  if (configuredRaw) {
    if (configuredRaw === '*') return true;
    const configured = configuredRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (configured.includes(origin)) return true;
  }

  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) return true;

  try {
    const parsed = new URL(origin);
    if (hostHeader && parsed.host.toLowerCase() === hostHeader.toLowerCase()) {
      return true;
    }
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.run.app')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Origin-checked CORS for GitHub Pages and configured frontends
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowedOrigin(origin, req.headers.host)) {
        if (req.method === 'OPTIONS') {
          return res.sendStatus(403);
        }
        return res.status(403).json({ error: 'Origin không được phép truy cập API này.' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    return next();
  });

  // Health check for Cloud Run / Render / Docker (exempt from optional API_ACCESS_KEY)
  app.get('/api/health', (_req, res) => {
    const snap = fleetSyncService.getSnapshot();
    return res.json({
      ok: true,
      service: 'conttrack-backend',
      lastSyncAt: snap.lastSyncAt,
      summary: snap.summary,
    });
  });

  // Optional shared API key guard when API_ACCESS_KEY is configured on server
  app.use('/api', (req, res, next) => {
    const expectedKey = process.env.API_ACCESS_KEY?.trim();
    if (!expectedKey) return next();

    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerKey = String(req.headers['x-api-key'] || '').trim();
    const provided = bearer || headerKey;

    if (!provided || !timingSafeMatch(provided, expectedKey)) {
      return res.status(401).json({ error: 'Thiếu hoặc sai API Access Key của máy chủ Backend.' });
    }
    return next();
  });

  // Current fleet snapshot (triggers initial sync if never synced yet)
  app.get('/api/fleet/status', async (_req, res) => {
    try {
      const current = fleetSyncService.getSnapshot();
      if (!current.lastSyncAt) {
        const synced = await fleetSyncService.syncAll();
        return res.json(synced);
      }
      return res.json(current);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Không thể lấy trạng thái đội xe.' });
    }
  });

  // Trigger manual live sync across all 5 accounts or one group
  app.post('/api/fleet/sync', async (req, res) => {
    try {
      const groupId = req.body?.groupId as FleetGroupId | undefined;
      if (groupId) {
        if (!getGroupById(groupId)) {
          return res.status(400).json({ error: 'Nhóm tài khoản không hợp lệ.' });
        }
        const data = await fleetSyncService.syncGroupById(groupId);
        return res.json(data);
      }
      const data = await fleetSyncService.syncAll();
      return res.json(data);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Đồng bộ dữ liệu thất bại.' });
    }
  });

  // Fetch 24h (or custom range) route history for one of the 25 container trucks
  app.get('/api/fleet/history/:bks', async (req, res) => {
    try {
      const bks = String(req.params.bks || '').trim();
      if (!findGroupByPlate(bks)) {
        return res.status(404).json({
          error: `Biển kiểm soát ${bks} không nằm trong danh sách 25 xe theo dõi.`,
        });
      }

      const endParam = req.query.endTime ? String(req.query.endTime) : '';
      const startParam = req.query.startTime ? String(req.query.startTime) : '';

      const endDate = endParam ? new Date(endParam) : new Date();
      const startDate = startParam
        ? new Date(startParam)
        : new Date(endDate.getTime() - 24 * 60 * 60 * 1000);

      if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
        return res.status(400).json({ error: 'Định dạng thời gian không hợp lệ.' });
      }
      if (startDate >= endDate) {
        return res.status(400).json({ error: 'Thời gian bắt đầu phải nhỏ hơn thời gian kết thúc.' });
      }
      // Limit query range to 31 days (1 month) max
      if (endDate.getTime() - startDate.getTime() > MAX_HISTORY_RANGE_MS) {
        return res.status(400).json({ error: 'Khoảng thời gian tra cứu hành trình tối đa là 31 ngày (1 tháng).' });
      }

      const history = await fleetSyncService.getVehicleHistory(bks, startDate, endDate);
      return res.json(history);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Không thể tải lịch sử hành trình.' });
    }
  });

  // Read sanitized portal accounts (no passwords or tokens exposed)
  app.get('/api/accounts', (_req, res) => {
    const snap = fleetSyncService.getSnapshot();
    return res.json({ accounts: snap.accounts });
  });

  // Update portal account credentials securely on server and immediately re-test sync
  app.put('/api/accounts/:accountId', async (req, res) => {
    try {
      const accountId = String(req.params.accountId || '') as FleetGroupId;
      const group = getGroupById(accountId);
      if (!group) {
        return res.status(404).json({ error: 'Không tìm thấy tài khoản định vị.' });
      }

      const { companyCode, username, password, apiToken, clearApiToken } = req.body ?? {};
      if (typeof username === 'string' && username.trim().length === 0) {
        return res.status(400).json({ error: 'Tên đăng nhập không được để trống.' });
      }

      credentialStore.update(accountId, {
        companyCode: typeof companyCode === 'string' ? companyCode : undefined,
        username: typeof username === 'string' ? username : undefined,
        password: typeof password === 'string' ? password : undefined,
        apiToken: typeof apiToken === 'string' ? apiToken : undefined,
        clearApiToken: Boolean(clearApiToken),
      });

      const snapshot = await fleetSyncService.syncGroupById(accountId);
      return res.json(snapshot);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Không thể cập nhật tài khoản.' });
    }
  });

  // Test single portal connection
  app.post('/api/accounts/:accountId/test', async (req, res) => {
    try {
      const accountId = String(req.params.accountId || '') as FleetGroupId;
      if (!getGroupById(accountId)) {
        return res.status(404).json({ error: 'Không tìm thấy tài khoản định vị.' });
      }
      const snapshot = await fleetSyncService.syncGroupById(accountId);
      return res.json(snapshot);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Kiểm tra kết nối thất bại.' });
    }
  });

  // Gemini Maps Grounding lookup around verified vehicle coordinates
  app.post('/api/maps/place-context', async (req, res) => {
    try {
      const bks = String(req.body?.bks || '').trim();
      const lat = Number(req.body?.lat);
      const lng = Number(req.body?.lng);
      const address = typeof req.body?.address === 'string' ? req.body.address.trim() : null;

      if (!bks || !findGroupByPlate(bks)) {
        return res.status(400).json({ error: 'Biển kiểm soát không hợp lệ.' });
      }
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return res.status(400).json({ error: 'Tọa độ GPS không hợp lệ.' });
      }

      const result = await lookupVehiclePlaceContext({ bks, lat, lng, address });
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({
        error: err?.message || 'Không thể tra cứu thông tin địa điểm từ Google Maps.',
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    if (fs.existsSync(indexHtml)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(indexHtml);
      });
    } else {
      app.get('/', (_req, res) => {
        res.json({
          ok: true,
          service: 'ContTrack VN API Backend',
          health: '/api/health',
        });
      });
    }
  }

  // Trigger warm background sync on startup so first visitor sees immediate results
  fleetSyncService.syncAll().catch((err) => {
    console.error('Initial fleet sync warning:', err?.message || err);
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ContTrack VN server listening on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
