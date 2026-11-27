import type { Household } from '../types';
import { getGoogleMapsSearchUrl, getTanagyoRouteUrl, type TanagyoRouteSegment } from './calendarUtils';

export const NENSHI_HEADERS = [
  '年始月参り対象',
  '年始月参り訪問マップ番号',
  '年始月参り訪問順番',
] as const;

export function parsePositiveInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(String(value).trim());
  if (!Number.isSafeInteger(num) || num <= 0) return undefined;
  return num;
}

export function parseNenshiVisitFlag(value: unknown): boolean {
  const s = String(value ?? '').trim();
  if (!s) return false;
  return (
    s === '対象' ||
    s === '年始' ||
    s === '年始月参り' ||
    s === '月参り' ||
    s === '月廻り' ||
    s === '有' ||
    s === '1' ||
    s.toLowerCase() === 'true' ||
    (s.includes('対象') && !s.includes('未'))
  );
}

/**
 * 年始月参り対象フラグの切替（ON/OFF切替時に古いマップ番号・順番をクリア、住所や緯度経度・棚経項目は保持）
 */
export function setNenshiParticipation<T extends Partial<Household>>(household: T, enabled: boolean): T {
  if (!!household.nenshiMonthlyVisit === enabled) return household;
  return {
    ...household,
    nenshiMonthlyVisit: enabled,
    nenshiMapNumber: undefined,
    nenshiVisitOrder: undefined,
  };
}

/**
 * 年始月参りの割当更新（マップ番号変更・解除時は順番をクリア。座標更新のみの場合は対象フラグも順番も維持）
 */
export function updateNenshiAssignment(h: Household, updates: Partial<Household>): Household {
  const next: Household = { ...h, ...updates };
  const mapChanged =
    'nenshiMapNumber' in updates && updates.nenshiMapNumber !== h.nenshiMapNumber;
  if (mapChanged) {
    next.nenshiVisitOrder = undefined;
  }
  if (!next.nenshiMapNumber || !Number.isSafeInteger(next.nenshiMapNumber) || next.nenshiMapNumber <= 0) {
    next.nenshiMapNumber = undefined;
    next.nenshiVisitOrder = undefined;
  }
  return next;
}

export function nextNenshiOrder(households: Household[]): number {
  return (
    households.reduce(
      (max, h) =>
        Number.isSafeInteger(h.nenshiVisitOrder) && h.nenshiVisitOrder! > max
          ? h.nenshiVisitOrder!
          : max,
      0
    ) + 1
  );
}

export function numberUnassignedNenshi(
  households: Household[],
  targetIds: Set<string>,
  id: string
): Household[] {
  const target = households.find((h) => h.id === id && targetIds.has(h.id));
  if (
    !target ||
    !target.nenshiMonthlyVisit ||
    !target.nenshiMapNumber ||
    (target.nenshiVisitOrder ?? 0) > 0
  ) {
    return households;
  }
  const order = nextNenshiOrder(households.filter((h) => targetIds.has(h.id)));
  return households.map((h) => (h.id === id ? { ...h, nenshiVisitOrder: order } : h));
}

export function resetNenshiNumbers(households: Household[], targetIds: Set<string>): Household[] {
  return households.map((h) => (targetIds.has(h.id) ? { ...h, nenshiVisitOrder: undefined } : h));
}

/**
 * 世帯のマップ訪問ポイント（緯度経度があれば優先、なければ棚経伺い先住所→通常住所）
 */
export function getHouseholdVisitPoint(h: Pick<Household, 'latitude' | 'longitude' | 'tanagyoAddress' | 'address'>): string {
  if (
    typeof h.latitude === 'number' &&
    !isNaN(h.latitude) &&
    typeof h.longitude === 'number' &&
    !isNaN(h.longitude)
  ) {
    return `${h.latitude},${h.longitude}`;
  }
  return (h.tanagyoAddress || h.address || '').trim();
}

export function getHouseholdSingleMapUrl(h: Pick<Household, 'latitude' | 'longitude' | 'tanagyoAddress' | 'address'>): string {
  const point = getHouseholdVisitPoint(h);
  if (!point) return 'https://maps.google.com';
  return getGoogleMapsSearchUrl(point);
}

/**
 * 10地点制限に対応したGoogleマップ経路分割（緯度経度優先・住所フォールバック）
 */
export function getNenshiRouteSegments(
  households: Pick<Household, 'familyHead' | 'address' | 'tanagyoAddress' | 'latitude' | 'longitude'>[]
): TanagyoRouteSegment[] {
  const total = households.length;
  if (total === 0) return [];

  if (total <= 10) {
    const points = households.map(getHouseholdVisitPoint).filter(Boolean);
    const startName = households[0]?.familyHead || '';
    const endName = households[total - 1]?.familyHead || '';
    const label = total === 1 ? '1件目' : `1〜${total}件目`;
    return [
      {
        segmentIndex: 0,
        startNumber: 1,
        endNumber: total,
        label,
        startFamilyHead: startName,
        endFamilyHead: endName,
        routeUrl: getTanagyoRouteUrl(points),
        count: total,
      },
    ];
  }

  const segments: TanagyoRouteSegment[] = [];
  let k = 0;

  while (true) {
    const startIndex = k * 9;
    const endIndex = Math.min(startIndex + 9, total - 1);
    const startNum = startIndex + 1;
    const endNum = endIndex + 1;

    const slice = households.slice(startIndex, endIndex + 1);
    const points = slice.map(getHouseholdVisitPoint).filter(Boolean);
    const startName = slice[0]?.familyHead || '';
    const endName = slice[slice.length - 1]?.familyHead || '';

    segments.push({
      segmentIndex: k,
      startNumber: startNum,
      endNumber: endNum,
      label: `${startNum}〜${endNum}件目`,
      startFamilyHead: startName,
      endFamilyHead: endName,
      routeUrl: getTanagyoRouteUrl(points),
      count: slice.length,
    });

    if (endIndex >= total - 1) {
      break;
    }
    k++;
  }

  return segments;
}

/**
 * 年始・月参りマップ番号一覧を解決（デフォルト 1〜3 と割当済み最大番号・手動追加番号を統合昇順）
 */
export function buildMapNumberList(households: Household[], extraMapNumbers: number[] = []): number[] {
  let maxNum = 3;
  households.forEach((h) => {
    if (Number.isSafeInteger(h.nenshiMapNumber) && h.nenshiMapNumber! > maxNum) {
      maxNum = h.nenshiMapNumber!;
    }
  });
  extraMapNumbers.forEach((n) => {
    if (Number.isSafeInteger(n) && n > maxNum) {
      maxNum = n;
    }
  });
  const list: number[] = [];
  for (let i = 1; i <= maxNum; i++) {
    list.push(i);
  }
  return list;
}
