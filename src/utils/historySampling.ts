import type { RouteHistoryPoint } from '../types/fleet.js';

export const MAX_HISTORY_RANGE_DAYS = 31;
export const MAX_HISTORY_RANGE_MS = MAX_HISTORY_RANGE_DAYS * 24 * 60 * 60 * 1000;
export const MAX_HISTORY_POINTS = 12000;

export interface TimeSlice {
  start: Date;
  end: Date;
}

export function splitDateRangeIntoSlices(
  startDate: Date,
  endDate: Date,
  maxSliceMs: number,
): TimeSlice[] {
  const startMs = startDate.getTime();
  const endMs = endDate.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    return [];
  }
  const slices: TimeSlice[] = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const next = Math.min(endMs, cursor + maxSliceMs);
    slices.push({
      start: new Date(cursor),
      end: new Date(next),
    });
    cursor = next;
  }
  return slices;
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) break;
      results[current] = await worker(items[current], current);
    }
  });

  await Promise.all(runners);
  return results;
}

function getTimestampMs(raw: string): number {
  if (!raw) return 0;
  const t = new Date(raw).getTime();
  return Number.isFinite(t) ? t : 0;
}

export function dedupeAndSortHistoryPoints(points: RouteHistoryPoint[]): RouteHistoryPoint[] {
  if (points.length <= 1) return points;
  const withTs = points.map((pt, idx) => ({
    pt,
    idx,
    ts: getTimestampMs(pt.timestamp),
  }));

  withTs.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.idx - b.idx;
  });

  const out: RouteHistoryPoint[] = [];
  for (const item of withTs) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.timestamp === item.pt.timestamp &&
      Math.abs(prev.lat - item.pt.lat) < 1e-6 &&
      Math.abs(prev.lng - item.pt.lng) < 1e-6
    ) {
      continue;
    }
    out.push(item.pt);
  }
  return out;
}

function isMovingPoint(pt: RouteHistoryPoint): boolean {
  if (pt.speedKmh !== null && pt.speedKmh > 0) return true;
  const label = pt.statusLabel.toLowerCase();
  return label.includes('chạy') || label.includes('tốc độ');
}

function headingDeltaDeg(a: number, b: number): number {
  const diff = Math.abs(((a - b) % 360 + 540) % 360 - 180);
  return diff;
}

function geometricTurnDeg(prev: RouteHistoryPoint, curr: RouteHistoryPoint, next: RouteHistoryPoint): number {
  const dx1 = curr.lng - prev.lng;
  const dy1 = curr.lat - prev.lat;
  const dx2 = next.lng - curr.lng;
  const dy2 = next.lat - curr.lat;
  const m1 = Math.hypot(dx1, dy1);
  const m2 = Math.hypot(dx2, dy2);
  if (m1 < 1e-6 || m2 < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (dx1 * dx2 + dy1 * dy2) / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

export function smartDownsampleHistoryPoints(
  points: RouteHistoryPoint[],
  maxPoints = MAX_HISTORY_POINTS,
): RouteHistoryPoint[] {
  const n = points.length;
  if (n <= maxPoints || maxPoints < 3) {
    return points;
  }

  const mustKeep = new Uint8Array(n);
  mustKeep[0] = 1;
  mustKeep[n - 1] = 1;

  let prevTs = getTimestampMs(points[0].timestamp);
  let prevMoving = isMovingPoint(points[0]);
  let lastKeptHeading = points[0].headingDeg;
  let lastKeptSpeed = points[0].speedKmh ?? 0;

  for (let i = 1; i < n - 1; i++) {
    const curr = points[i];
    const currMoving = isMovingPoint(curr);
    const currTs = getTimestampMs(curr.timestamp);
    const currSpeed = curr.speedKmh ?? 0;

    let keep = false;
    if (currMoving !== prevMoving || curr.engineOn !== points[i - 1].engineOn) {
      keep = true;
    } else if (prevTs > 0 && currTs > 0 && currTs - prevTs >= 10 * 60 * 1000) {
      keep = true;
    } else if (Math.abs(currSpeed - lastKeptSpeed) >= 22) {
      keep = true;
    } else if (
      currMoving &&
      curr.headingDeg !== null &&
      lastKeptHeading !== null &&
      headingDeltaDeg(curr.headingDeg, lastKeptHeading) >= 16
    ) {
      keep = true;
    } else if (currMoving && geometricTurnDeg(points[i - 1], curr, points[i + 1]) >= 20) {
      keep = true;
    }

    if (keep) {
      mustKeep[i] = 1;
      lastKeptHeading = curr.headingDeg;
      lastKeptSpeed = currSpeed;
    }
    prevTs = currTs;
    prevMoving = currMoving;
  }

  let mustCount = 0;
  for (let i = 0; i < n; i++) {
    if (mustKeep[i] === 1) mustCount++;
  }

  // If mandatory turns/transitions alone exceed maxPoints, keep transitions & thin evenly
  if (mustCount >= maxPoints) {
    const kept: RouteHistoryPoint[] = [];
    const stride = mustCount / maxPoints;
    let seen = 0;
    let nextPick = 0;
    for (let i = 0; i < n; i++) {
      if (mustKeep[i] !== 1) continue;
      if (i === 0 || i === n - 1 || seen >= nextPick) {
        kept.push(points[i]);
        nextPick += stride;
      }
      seen++;
    }
    return kept;
  }

  // Fill remaining budget evenly so straight highway corridors keep smooth breadcrumbs
  const remainingBudget = maxPoints - mustCount;
  const unselectedIndices: number[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (mustKeep[i] === 0) unselectedIndices.push(i);
  }
  const fillStride = unselectedIndices.length / remainingBudget;
  for (let k = 0; k < remainingBudget; k++) {
    const idx = unselectedIndices[Math.min(unselectedIndices.length - 1, Math.floor(k * fillStride))];
    mustKeep[idx] = 1;
  }

  const result: RouteHistoryPoint[] = [];
  for (let i = 0; i < n; i++) {
    if (mustKeep[i] === 1) {
      result.push(points[i]);
    }
  }
  return result;
}

export function formatHistorySummaryMessage(
  providerLabel: string,
  rawCount: number,
  keptCount: number,
): string {
  if (rawCount === 0) {
    return `Xe không có bản ghi di chuyển trong khoảng thời gian đã chọn (${providerLabel}).`;
  }
  if (keptCount < rawCount) {
    return `Tải thành công ${rawCount.toLocaleString('vi-VN')} điểm gốc (hiển thị ${keptCount.toLocaleString('vi-VN')} điểm chi tiết) từ ${providerLabel}.`;
  }
  return `Tải thành công ${rawCount.toLocaleString('vi-VN')} điểm hành trình từ ${providerLabel}.`;
}
