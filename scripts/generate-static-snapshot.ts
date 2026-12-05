import fs from 'fs';
import path from 'path';
import { fleetSyncService } from '../server/fleetSyncService.js';

async function main() {
  const outPath = path.resolve(process.cwd(), 'public', 'fleet-snapshot.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  console.log('[ContTrack] Syncing all 5 portals for GitHub Pages static snapshot...');
  const snapshot = await fleetSyncService.syncAll();

  // Double-check no secrets are ever included in static snapshot
  const sanitized = {
    ...snapshot,
    accounts: snapshot.accounts.map((acc) => ({
      ...acc,
      hasPassword: false,
      hasApiToken: false,
    })),
  };

  fs.writeFileSync(outPath, JSON.stringify(sanitized), 'utf8');
  console.log(
    `[ContTrack] Wrote ${outPath}: ${sanitized.summary.synced}/${sanitized.summary.total} vehicles synced.`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.warn('[ContTrack] Snapshot generation warning:', err?.message || err);
    const fallback = fleetSyncService.getSnapshot();
    const outPath = path.resolve(process.cwd(), 'public', 'fleet-snapshot.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(fallback), 'utf8');
    process.exit(0);
  });
