import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import L from 'leaflet';
import {
  X,
  MapPin,
  ArrowUpDown,
  CheckCircle2,
  ExternalLink,
  Layers,
  Plus,
  Navigation,
  RefreshCw,
  Maximize2,
  RotateCcw,
  Check,
  AlertTriangle,
} from 'lucide-react';
import { Household, TempleInfo, TempleProfile } from '../types';
import { LatLng, batchGeocodeAddresses, geocodeAddressWithGSI } from '../utils/geocoding';
import { getHouseholdSponsorName } from '../utils/memorialCalculator';
import {
  buildMapNumberList,
  getNenshiRouteSegments,
  nextNenshiOrder,
  numberUnassignedNenshi,
  resetNenshiNumbers,
  updateNenshiAssignment,
} from '../utils/nenshiVisitAssignment';
import { TEMPLE_BORDER_PALETTE } from './TanagyoPatronMapModal';
import { SaveConfirmModal } from './SaveConfirmModal';

interface NenshiPatronMapModalProps {
  isOpen: boolean;
  onClose: () => void;
  households: Household[];
  templeInfo: TempleInfo;
  temples?: TempleProfile[];
  onBatchUpdateHouseholds: (updatedHouseholds: Household[], actionDescription?: string) => void;
  extraMapNumbers?: number[];
  onAddMapNumber?: (mapNumber: number) => void;
  initialMapNumber?: number;
}

// マップ番号ごとの識別カラーパレット（16色ループ）
const MAP_NUMBER_COLORS = [
  '#2563EB', // 1: 青
  '#16A34A', // 2: 緑
  '#9333EA', // 3: 紫
  '#EA580C', // 4: 橙
  '#0891B2', // 5: シアン
  '#D97706', // 6: アンバー
  '#DB2777', // 7: ピンク
  '#4F46E5', // 8: インディゴ
  '#0D9488', // 9: ティール
  '#65A30D', // 10: ライム
  '#7C3AED', // 11: バイオレット
  '#C2410C', // 12: 濃橙
  '#0284C7', // 13: スカイ
  '#B91C1C', // 14: 深赤
  '#047857', // 15: エメラルド
  '#A21CAF', // 16: フューシャ
];

export function getNenshiMapColor(mapNumber?: number): string {
  if (!mapNumber || mapNumber <= 0) return '#DC2626'; // 未割当: 赤
  return MAP_NUMBER_COLORS[(mapNumber - 1) % MAP_NUMBER_COLORS.length];
}

// 棚経マップと共通のピン位置永続キャッシュキー
const PIN_CACHE_KEY = 'temple_patron_custom_pins_v1';

function getPinCache(): Record<string, { lat: number; lng: number }> {
  try {
    const raw = localStorage.getItem(PIN_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePinCoordToCache(householdId: string, lat: number, lng: number): void {
  try {
    const cache = getPinCache();
    cache[householdId] = { lat, lng };
    localStorage.setItem(PIN_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore
  }
}

function removePinCoordFromCache(householdId: string): void {
  try {
    const cache = getPinCache();
    delete cache[householdId];
    localStorage.setItem(PIN_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore
  }
}

export const NenshiPatronMapModal: React.FC<NenshiPatronMapModalProps> = ({
  isOpen,
  onClose,
  households,
  templeInfo,
  temples = [],
  onBatchUpdateHouseholds,
  extraMapNumbers = [],
  onAddMapNumber,
  initialMapNumber,
}) => {
  const getTempleBorderColor = useCallback(
    (templeId?: string) => {
      const mainTemple = temples.find((t) => t.isMain) || temples[0];
      const targetId = templeId || mainTemple?.id || templeInfo.id || 'temple-main';
      const idx = temples.findIndex((t) => t.id === targetId);
      if (idx >= 0) {
        return TEMPLE_BORDER_PALETTE[idx % TEMPLE_BORDER_PALETTE.length];
      }
      return '#F59E0B';
    },
    [temples, templeInfo.id]
  );

  // 2ステップ構成: 1 = マップ番号割当, 2 = 巡回順番
  const [activeStep, setActiveStep] = useState<1 | 2>(1);
  const [localHouseholds, setLocalHouseholds] = useState<Household[]>([]);
  const [localExtraMaps, setLocalExtraMaps] = useState<number[]>(extraMapNumbers);
  const [hasChanges, setHasChanges] = useState(false);

  // 寺院フィルター
  const [selectedTempleFilter, setSelectedTempleFilter] = useState<string>('ALL');

  // ステップ1: 選択中マップ番号（null のときは「未割当に戻す」モード）
  const [step1SelectedMap, setStep1SelectedMap] = useState<number | null>(1);
  // ステップ2: 順番設定対象のマップ番号
  const [step2FilterMap, setStep2FilterMap] = useState<number>(1);
  const [isNumberingMode, setIsNumberingMode] = useState(false);

  // 地図タイル・座標状態
  const [tileType, setTileType] = useState<'std' | 'pale' | 'photo'>('std');
  const [coordinates, setCoordinates] = useState<Record<string, LatLng>>({});
  const [templeCoord, setTempleCoord] = useState<LatLng>({ lat: 35.6586, lng: 139.7454 });
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [geocodingProgress, setGeocodingProgress] = useState({ current: 0, total: 0 });
  const [selectedHouseholdId, setSelectedHouseholdId] = useState<string | null>(null);

  // 確認モーダル状態
  const [showSaveConfirm, setShowSaveConfirm] = useState(false);
  const [showResetAllConfirm, setShowResetAllConfirm] = useState(false);
  const [showResetNumbersConfirm, setShowResetNumbersConfirm] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersGroupRef = useRef<L.LayerGroup | null>(null);
  const routePolylineRef = useRef<L.Polyline | null>(null);
  const initialHouseholdsRef = useRef<Household[]>([]);
  const prevIsOpenRef = useRef<boolean>(false);
  const isFirstFitDoneRef = useRef<boolean>(false);
  const prevFilterKeyRef = useRef<string>('');

  // モーダルを開いた瞬間の初期化
  useEffect(() => {
    if (isOpen && !prevIsOpenRef.current) {
      const cache = getPinCache();
      const normalized = households.map((h) => {
        let lat = typeof h.latitude === 'number' && !isNaN(h.latitude) ? h.latitude : (h.latitude ? Number(h.latitude) : undefined);
        let lng = typeof h.longitude === 'number' && !isNaN(h.longitude) ? h.longitude : (h.longitude ? Number(h.longitude) : undefined);
        if (lat !== undefined && (isNaN(lat) || lat < -90 || lat > 90)) lat = undefined;
        if (lng !== undefined && (isNaN(lng) || lng < -180 || lng > 180)) lng = undefined;

        const cachedPin = cache[h.id];
        if ((lat === undefined || lng === undefined) && cachedPin) {
          lat = cachedPin.lat;
          lng = cachedPin.lng;
        } else if (lat !== undefined && lng !== undefined) {
          savePinCoordToCache(h.id, lat, lng);
        }

        return {
          ...h,
          latitude: lat,
          longitude: lng,
        };
      });

      initialHouseholdsRef.current = JSON.parse(JSON.stringify(normalized));
      setLocalHouseholds(JSON.parse(JSON.stringify(normalized)));
      setLocalExtraMaps(extraMapNumbers);
      setHasChanges(false);
      setIsNumberingMode(false);
      setStatusNotice(null);

      const firstAssigned = normalized.find((h) => h.nenshiMonthlyVisit && h.nenshiMapNumber);
      const targetMap = initialMapNumber || firstAssigned?.nenshiMapNumber || 1;
      setStep1SelectedMap(targetMap);
      setStep2FilterMap(targetMap);

      if (initialMapNumber) {
        setActiveStep(2);
      } else if (normalized.some((h) => h.nenshiMonthlyVisit && h.nenshiMapNumber && h.nenshiVisitOrder)) {
        setActiveStep(2);
      } else {
        setActiveStep(1);
      }

      isFirstFitDoneRef.current = false;
      prevFilterKeyRef.current = '';
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen, households, extraMapNumbers, initialMapNumber]);

  // マップ番号一覧（1〜最大番号、任意追加可能）
  const mapNumberList = useMemo(
    () => buildMapNumberList(localHouseholds, localExtraMaps),
    [localHouseholds, localExtraMaps]
  );

  // 年始・月参り対象の檀家一覧（寺院フィルタ適用）
  const nenshiPatrons = useMemo(() => {
    const mainTemple = temples.find((t) => t.isMain) || temples[0];
    const mainTempleId = mainTemple?.id || templeInfo.id || 'temple-main';
    return localHouseholds.filter((h) => {
      if (!h.nenshiMonthlyVisit) return false;
      if (selectedTempleFilter !== 'ALL') {
        const hTempleId = h.templeId || mainTempleId;
        if (hTempleId !== selectedTempleFilter) return false;
      }
      return true;
    });
  }, [localHouseholds, selectedTempleFilter, temples, templeInfo.id]);

  // 寺院座標取得
  useEffect(() => {
    if (!isOpen) return;
    const addr = templeInfo.address || '東京都港区芝公園4-7-●●';
    geocodeAddressWithGSI(addr).then((coord) => {
      if (coord) setTempleCoord(coord);
    });
  }, [isOpen, templeInfo.address]);

  // 座標未設定の年始・月参り対象者の住所を一括ジオコーディング（tanagyoAddress優先）
  useEffect(() => {
    if (!isOpen) return;
    const addresses = Array.from(
      new Set(
        nenshiPatrons
          .filter((h) => typeof h.latitude !== 'number' || typeof h.longitude !== 'number')
          .map((h) => (h.tanagyoAddress || h.address || '').trim())
          .filter((a) => a.length > 0)
      )
    );
    if (addresses.length === 0) return;

    let cancelled = false;
    setIsGeocoding(true);
    setGeocodingProgress({ current: 0, total: addresses.length });

    batchGeocodeAddresses(addresses, (current, total) => {
      if (!cancelled) setGeocodingProgress({ current, total });
    })
      .then((results) => {
        if (!cancelled) {
          setCoordinates((prev) => ({ ...prev, ...results }));
        }
      })
      .finally(() => {
        if (!cancelled) setIsGeocoding(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, nenshiPatrons]);

  // Leaflet マップ初期化
  useEffect(() => {
    if (!isOpen || !mapContainerRef.current) return;

    if (mapInstanceRef.current) {
      mapInstanceRef.current.remove();
      mapInstanceRef.current = null;
    }

    const map = L.map(mapContainerRef.current, {
      center: [templeCoord.lat, templeCoord.lng],
      zoom: 14,
      zoomControl: false,
    });

    L.control.zoom({ position: 'topright' }).addTo(map);

    const getTileUrl = (type: 'std' | 'pale' | 'photo') => {
      if (type === 'pale') return 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png';
      if (type === 'photo') return 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg';
      return 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png';
    };

    L.tileLayer(getTileUrl(tileType), {
      attribution:
        '&copy; <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">国土地理院</a>',
      maxZoom: 18,
    }).addTo(map);

    const markersGroup = L.layerGroup().addTo(map);
    markersGroupRef.current = markersGroup;

    const polyline = L.polyline([], {
      color: '#4338CA',
      weight: 4,
      opacity: 0.85,
      dashArray: '6, 8',
      lineCap: 'round',
    }).addTo(map);
    routePolylineRef.current = polyline;

    mapInstanceRef.current = map;

    setTimeout(() => {
      map.invalidateSize();
    }, 200);

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, [isOpen, templeCoord]);

  // タイル種別切替
  useEffect(() => {
    if (!mapInstanceRef.current) return;
    mapInstanceRef.current.eachLayer((layer) => {
      if (layer instanceof L.TileLayer) {
        let url = 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png';
        if (tileType === 'pale') url = 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png';
        if (tileType === 'photo') url = 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg';
        layer.setUrl(url);
      }
    });
  }, [tileType]);

  // 緯度・経度のみ更新（対象フラグやマップ割当には一切触れない）
  const updateHouseholdCoordinates = useCallback(
    (householdId: string, latitude?: number, longitude?: number) => {
      setLocalHouseholds((prev) =>
        prev.map((h) => (h.id === householdId ? { ...h, latitude, longitude } : h))
      );
      setHasChanges(true);
    },
    []
  );

  // 年始・月参りの割当情報のみ更新
  const applyNenshiUpdate = useCallback(
    (householdId: string, updates: Partial<Household>) => {
      setLocalHouseholds((prev) =>
        prev.map((h) => (h.id === householdId ? updateNenshiAssignment(h, updates) : h))
      );
      setHasChanges(true);
    },
    []
  );

  // マップ番号追加（現在の最大+1を任意に増やせる）
  const handleAddNextMapNumber = () => {
    const nextNum = (mapNumberList[mapNumberList.length - 1] || 0) + 1;
    setLocalExtraMaps((prev) => (prev.includes(nextNum) ? prev : [...prev, nextNum]));
    onAddMapNumber?.(nextNum);
    setStep1SelectedMap(nextNum);
    setStep2FilterMap(nextNum);
    setStatusNotice(`マップ ${nextNum} を追加しました。`);
  };

  // ステップ2の対象世帯（選択中のマップ番号で絞り込み、順番昇順）
  const step2TargetHouseholds = useMemo(() => {
    return nenshiPatrons
      .filter((h) => h.nenshiMapNumber === step2FilterMap)
      .sort((a, b) => {
        const ordA = a.nenshiVisitOrder ?? 99999;
        const ordB = b.nenshiVisitOrder ?? 99999;
        if (ordA !== ordB) return ordA - ordB;
        return (a.tanagyoAddress || a.address || '').localeCompare(b.tanagyoAddress || b.address || '', 'ja');
      });
  }, [nenshiPatrons, step2FilterMap]);

  const nextOrderNum = nextNenshiOrder(step2TargetHouseholds);

  useEffect(() => {
    setIsNumberingMode(false);
  }, [activeStep, step2FilterMap, selectedTempleFilter]);

  // 順番入れ替え（▲▼）
  const handleMoveOrder = (index: number, direction: 'up' | 'down') => {
    const swapIdx = direction === 'up' ? index - 1 : index + 1;
    if (swapIdx < 0 || swapIdx >= step2TargetHouseholds.length) return;

    const reordered = [...step2TargetHouseholds];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(swapIdx, 0, moved);

    const orderMap = new Map<string, number>();
    reordered.forEach((h, i) => orderMap.set(h.id, i + 1));

    setLocalHouseholds((prev) =>
      prev.map((h) => (orderMap.has(h.id) ? { ...h, nenshiVisitOrder: orderMap.get(h.id) } : h))
    );
    setHasChanges(true);
  };

  // 表示順で1から連番採番
  const handleAutoNumberCurrentMap = () => {
    if (step2TargetHouseholds.length === 0) return;
    const orderMap = new Map<string, number>();
    step2TargetHouseholds.forEach((h, i) => orderMap.set(h.id, i + 1));
    setLocalHouseholds((prev) =>
      prev.map((h) => (orderMap.has(h.id) ? { ...h, nenshiVisitOrder: orderMap.get(h.id) } : h))
    );
    setHasChanges(true);
    setStatusNotice(`マップ ${step2FilterMap} の全 ${step2TargetHouseholds.length} 軒に 1〜${step2TargetHouseholds.length} の順番を採番しました。`);
  };

  // 選択中マップの順番リセット
  const handleConfirmResetCurrentNumbers = () => {
    const targetIds = new Set(step2TargetHouseholds.map((h) => h.id));
    setLocalHouseholds((prev) => resetNenshiNumbers(prev, targetIds));
    setHasChanges(true);
    setShowResetNumbersConfirm(false);
    setStatusNotice(`マップ ${step2FilterMap} の訪問順番をリセットしました。`);
  };

  // 全割当リセット（対象フラグと緯度経度は維持、マップ番号と順番のみクリア）
  const handleConfirmResetAllAssignments = () => {
    const targetIds = new Set(nenshiPatrons.map((h) => h.id));
    setLocalHouseholds((prev) =>
      prev.map((h) =>
        targetIds.has(h.id) ? { ...h, nenshiMapNumber: undefined, nenshiVisitOrder: undefined } : h
      )
    );
    setHasChanges(true);
    setShowResetAllConfirm(false);
    setStatusNotice('表示中対象世帯のマップ番号・訪問順番をすべて未割当にリセットしました。');
  };

  // 全ピンが収まるようにフィット
  const handleFitBounds = useCallback(() => {
    if (!mapInstanceRef.current) return;
    const displayPatrons =
      activeStep === 2 ? step2TargetHouseholds : nenshiPatrons;

    const bounds = L.latLngBounds([]);
    let count = 0;
    displayPatrons.forEach((h) => {
      let lat = h.latitude;
      let lng = h.longitude;
      if (typeof lat !== 'number' || typeof lng !== 'number') {
        const addr = (h.tanagyoAddress || h.address || '').trim();
        const coord = coordinates[addr];
        if (coord) {
          lat = coord.lat;
          lng = coord.lng;
        }
      }
      if (typeof lat === 'number' && typeof lng === 'number') {
        bounds.extend([lat, lng]);
        count++;
      }
    });

    if (count > 0) {
      mapInstanceRef.current.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
    } else {
      mapInstanceRef.current.setView([templeCoord.lat, templeCoord.lng], 14);
    }
  }, [activeStep, step2TargetHouseholds, nenshiPatrons, coordinates, templeCoord]);

  // 地図マーカーとルート線の描画
  useEffect(() => {
    if (!mapInstanceRef.current || !markersGroupRef.current) return;
    const map = mapInstanceRef.current;
    const group = markersGroupRef.current;
    group.clearLayers();

    const latLngBounds = L.latLngBounds([]);
    let validCoordCount = 0;

    const displayPatrons = activeStep === 2 ? step2TargetHouseholds : nenshiPatrons;
    const routeCoords: [number, number][] = [];

    interface ResolvedPin {
      household: Household;
      baseCoord: { lat: number; lng: number };
      isCustom: boolean;
      displayCoord: { lat: number; lng: number };
      isOffset: boolean;
    }

    const resolvedPins: ResolvedPin[] = [];
    const pinCache = getPinCache();

    displayPatrons.forEach((h) => {
      let baseCoord: { lat: number; lng: number } | null = null;
      let isCustom = false;

      let lat = typeof h.latitude === 'number' ? h.latitude : (h.latitude ? Number(h.latitude) : undefined);
      let lng = typeof h.longitude === 'number' ? h.longitude : (h.longitude ? Number(h.longitude) : undefined);
      if (lat !== undefined && (isNaN(lat) || lat < -90 || lat > 90)) lat = undefined;
      if (lng !== undefined && (isNaN(lng) || lng < -180 || lng > 180)) lng = undefined;

      if (lat === undefined || lng === undefined) {
        const cached = pinCache[h.id];
        if (cached) {
          lat = cached.lat;
          lng = cached.lng;
        }
      }

      if (lat !== undefined && lng !== undefined) {
        baseCoord = { lat, lng };
        isCustom = true;
      } else {
        const addr = (h.tanagyoAddress || h.address || '').trim();
        const geoCoord = coordinates[addr];
        if (geoCoord) {
          baseCoord = { lat: geoCoord.lat, lng: geoCoord.lng };
        }
      }

      if (baseCoord) {
        resolvedPins.push({
          household: h,
          baseCoord,
          isCustom,
          displayCoord: { ...baseCoord },
          isOffset: false,
        });
      }
    });

    // 同一座標のピンを円形オフセット分散
    const coordGroups = new Map<string, ResolvedPin[]>();
    resolvedPins.forEach((p) => {
      const key = `${p.baseCoord.lat.toFixed(5)}_${p.baseCoord.lng.toFixed(5)}`;
      if (!coordGroups.has(key)) coordGroups.set(key, []);
      coordGroups.get(key)!.push(p);
    });

    coordGroups.forEach((pinsAtSameSpot) => {
      if (pinsAtSameSpot.length > 1) {
        const radius = 0.00018;
        pinsAtSameSpot.forEach((pin, idx) => {
          const angle = (2 * Math.PI * idx) / pinsAtSameSpot.length;
          pin.displayCoord = {
            lat: pin.baseCoord.lat + radius * Math.cos(angle),
            lng: pin.baseCoord.lng + radius * Math.sin(angle) * 1.25,
          };
          pin.isOffset = true;
        });
      }
    });

    resolvedPins.forEach((pin) => {
      const h = pin.household;
      const coord = pin.displayCoord;
      const addr = (h.tanagyoAddress || h.address || '').trim();
      const sponsorName = getHouseholdSponsorName(h) || h.familyHead;
      const shortName = sponsorName.length > 4 ? sponsorName.slice(0, 4) : sponsorName;
      const borderColor = getTempleBorderColor(h.templeId);

      latLngBounds.extend([coord.lat, coord.lng]);
      validCoordCount++;

      let pinBg = getNenshiMapColor(h.nenshiMapNumber);
      let badgeText = h.nenshiMapNumber ? `M${h.nenshiMapNumber}` : '未';
      let isEmphasized = selectedHouseholdId === h.id;

      if (activeStep === 1) {
        if (step1SelectedMap !== null && h.nenshiMapNumber === step1SelectedMap) {
          isEmphasized = true;
        }
      } else if (activeStep === 2) {
        pinBg = getNenshiMapColor(step2FilterMap);
        badgeText = h.nenshiVisitOrder ? `${h.nenshiVisitOrder}` : '?';
        if (h.nenshiVisitOrder) {
          routeCoords.push([coord.lat, coord.lng]);
        }
      }

      const pinSize = isEmphasized ? 34 : 28;
      const customDotHtml = pin.isCustom
        ? `<div title="位置保存済" style="position:absolute;top:-3px;right:-3px;width:9px;height:9px;border-radius:50%;background:#10B981;border:1.5px solid white;"></div>`
        : '';

      const iconHtml = `
        <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);pointer-events:auto;">
          <div style="position:relative;min-width:${pinSize}px;height:${pinSize}px;padding:0 5px;border-radius:9999px;background:${pinBg};color:#FFFFFF;border:3px solid ${borderColor};box-shadow:0 2px 6px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:${isEmphasized ? 12 : 11}px;font-family:monospace;${isEmphasized ? 'outline:2px solid #FACC15;' : ''}">
            ${badgeText}
            ${customDotHtml}
          </div>
          <div style="margin-top:2px;background:rgba(255,255,255,0.94);color:#111827;padding:1px 5px;border-radius:3px;font-size:10px;font-weight:800;white-space:nowrap;border:1px solid ${pinBg};box-shadow:0 1px 2px rgba(0,0,0,0.2);">
            ${shortName}
          </div>
        </div>
      `;

      const customIcon = L.divIcon({
        html: iconHtml,
        className: 'nenshi-custom-pin',
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([coord.lat, coord.lng], {
        icon: customIcon,
        draggable: true,
        autoPan: true,
      }).addTo(group);

      let isDraggingMarker = false;

      marker.on('dragstart', () => {
        isDraggingMarker = true;
        marker.closePopup();
      });

      marker.on('dragend', (e: any) => {
        const newLatLng = e.target.getLatLng();
        const newLat = Math.round(newLatLng.lat * 1000000) / 1000000;
        const newLng = Math.round(newLatLng.lng * 1000000) / 1000000;

        savePinCoordToCache(h.id, newLat, newLng);
        updateHouseholdCoordinates(h.id, newLat, newLng);

        setTimeout(() => {
          isDraggingMarker = false;
        }, 250);
      });

      marker.on('click', () => {
        if (isDraggingMarker) return;
        setSelectedHouseholdId(h.id);

        if (activeStep === 1) {
          if (step1SelectedMap === null) {
            applyNenshiUpdate(h.id, { nenshiMapNumber: undefined, nenshiVisitOrder: undefined });
          } else {
            const nextMap = h.nenshiMapNumber === step1SelectedMap ? undefined : step1SelectedMap;
            applyNenshiUpdate(h.id, { nenshiMapNumber: nextMap });
          }
        } else if (activeStep === 2) {
          if (isNumberingMode) {
            const targetIds = new Set(step2TargetHouseholds.map((p) => p.id));
            setLocalHouseholds((prev) => numberUnassignedNenshi(prev, targetIds, h.id));
            setHasChanges(true);
          }
        }
      });

      const popupHtml = `
        <div style="font-size:12px;font-family:sans-serif;min-width:210px;line-height:1.4;">
          <div style="font-weight:bold;font-size:14px;border-bottom:1px solid #ccc;padding-bottom:3px;margin-bottom:5px;">
            ${sponsorName} 様
          </div>
          <div style="color:#4B5563;font-size:11px;margin-bottom:4px;">
            📍 ${addr || '住所未登録'}
          </div>
          <div style="margin-top:6px;padding:4px 6px;background:#EEF2FF;border-radius:4px;">
            <div>🗺️ マップ番号: <strong>${h.nenshiMapNumber ? `マップ ${h.nenshiMapNumber}` : '未割当'}</strong></div>
            <div>🔢 訪問順番: <strong>${h.nenshiVisitOrder ? `No.${h.nenshiVisitOrder}` : '未採番'}</strong></div>
          </div>
          ${
            pin.isCustom
              ? `
            <div style="margin-top:6px;padding:5px;background:#ECFDF5;border:1px solid #A7F3D0;border-radius:4px;font-size:11px;">
              <div style="color:#065F46;font-weight:bold;">📍 正確な位置を保存済（棚経マップ共通）</div>
              <div style="color:#047857;font-size:10px;margin-top:2px;">
                緯度: ${h.latitude?.toFixed(6)}, 経度: ${h.longitude?.toFixed(6)}
              </div>
              <button
                id="nenshi-reset-pin-pos-${h.id}"
                type="button"
                style="margin-top:5px;width:100%;padding:3px 6px;font-size:10px;background:white;border:1px solid #D1D5DB;border-radius:3px;cursor:pointer;color:#4B5563;font-weight:500;"
              >
                ↺ 住所の自動位置に戻す
              </button>
            </div>
          `
              : `
            <div style="margin-top:6px;padding:4px 6px;background:#F9FAFB;border:1px solid #E5E7EB;border-radius:4px;font-size:10.5px;color:#4B5563;">
              💡 <strong>ピンをドラッグ</strong>して正確な位置を保存できます（棚経マップとも自動共有）。
            </div>
          `
          }
        </div>
      `;

      marker.bindPopup(popupHtml);

      marker.on('popupopen', () => {
        const resetBtn = document.getElementById(`nenshi-reset-pin-pos-${h.id}`);
        if (resetBtn) {
          resetBtn.onclick = (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            removePinCoordFromCache(h.id);
            updateHouseholdCoordinates(h.id, undefined, undefined);
            marker.closePopup();
          };
        }
      });
    });

    if (routePolylineRef.current) {
      if (activeStep === 2 && routeCoords.length > 1) {
        routePolylineRef.current.setLatLngs(routeCoords);
      } else {
        routePolylineRef.current.setLatLngs([]);
      }
    }

    const filterKey = `${activeStep}-${step2FilterMap}-${selectedTempleFilter}`;
    if (validCoordCount > 0 && (!isFirstFitDoneRef.current || prevFilterKeyRef.current !== filterKey)) {
      map.fitBounds(latLngBounds, { padding: [45, 45], maxZoom: 16 });
      isFirstFitDoneRef.current = true;
      prevFilterKeyRef.current = filterKey;
    }
  }, [
    nenshiPatrons,
    step2TargetHouseholds,
    coordinates,
    activeStep,
    step1SelectedMap,
    step2FilterMap,
    selectedHouseholdId,
    isNumberingMode,
    selectedTempleFilter,
    getTempleBorderColor,
    updateHouseholdCoordinates,
    applyNenshiUpdate,
  ]);

  // 保存処理
  const handleSaveAndClose = () => {
    const initialMap = new Map(initialHouseholdsRef.current.map((h) => [h.id, h]));
    const changed = localHouseholds.filter((h) => {
      const orig = initialMap.get(h.id);
      if (!orig) return true;
      return (
        h.nenshiMapNumber !== orig.nenshiMapNumber ||
        h.nenshiVisitOrder !== orig.nenshiVisitOrder ||
        h.latitude !== orig.latitude ||
        h.longitude !== orig.longitude
      );
    });

    if (changed.length > 0) {
      onBatchUpdateHouseholds(
        changed,
        `年始・月廻り等訪問マップで ${changed.length} 世帯の割当・座標を更新`
      );
    }
    setHasChanges(false);
    setShowSaveConfirm(false);
    onClose();
  };

  const handleRequestClose = () => {
    if (hasChanges) {
      setShowSaveConfirm(true);
    } else {
      onClose();
    }
  };

  if (!isOpen) return null;

  // 統計
  const unassignedCount = nenshiPatrons.filter((h) => !h.nenshiMapNumber).length;
  const mapCounts = new Map<number, number>();
  nenshiPatrons.forEach((h) => {
    if (h.nenshiMapNumber) {
      mapCounts.set(h.nenshiMapNumber, (mapCounts.get(h.nenshiMapNumber) || 0) + 1);
    }
  });

  const routeSegments = getNenshiRouteSegments(step2TargetHouseholds);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 font-sans">
      <div className="bg-[#FAF7F0] w-full max-w-[1440px] h-[94vh] flex flex-col border-2 border-[#1A1A1A] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="bg-[#1A1A1A] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0 border-b-2 border-[#D4AF37]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-indigo-900 border border-[#D4AF37] flex items-center justify-center rounded-xs">
              <MapPin className="w-5 h-5 text-[#D4AF37]" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-serif font-bold tracking-wider">
                年始・月廻り等 訪問マップ（地図上で計画・割当）
              </h2>
              <p className="text-[11px] text-gray-300">
                ステップ1でマップ番号を振り分け、ステップ2で各マップの巡回順番を決定します（ピン位置は棚経マップと自動共有）
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* 寺院フィルター */}
            {temples.length > 1 && (
              <select
                value={selectedTempleFilter}
                onChange={(e) => setSelectedTempleFilter(e.target.value)}
                className="bg-[#2D2D2D] text-white border border-gray-600 text-xs font-bold px-2.5 py-1.5 rounded-xs"
              >
                <option value="ALL">全寺院（{localHouseholds.filter((h) => h.nenshiMonthlyVisit).length}軒）</option>
                {temples.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.isMain ? `【本寺】${t.name}` : `【兼務】${t.name}`}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={handleSaveAndClose}
              className="px-4 py-1.5 bg-[#D4AF37] hover:bg-[#c29f2f] text-[#1A1A1A] font-black text-xs rounded-xs flex items-center gap-1.5 shadow cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>変更を保存して閉じる</span>
            </button>
            <button
              type="button"
              onClick={handleRequestClose}
              className="p-1.5 text-gray-400 hover:text-white hover:bg-gray-800 rounded-xs cursor-pointer"
              title="閉じる"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Step Navigation Bar */}
        <div className="bg-white border-b border-[#D1CEC7] px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveStep(1)}
              className={`px-3.5 py-1.5 text-xs font-bold border rounded-xs flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeStep === 1
                  ? 'bg-indigo-900 text-white border-indigo-900 shadow-xs'
                  : 'bg-[#FAF7F0] text-gray-700 border-[#D1CEC7] hover:bg-indigo-50'
              }`}
            >
              <span className="px-1.5 py-0.2 bg-white/20 rounded-xs font-mono">STEP 1</span>
              <span>マップ番号の割当（全 {nenshiPatrons.length} 軒 / 未割当 {unassignedCount} 軒）</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveStep(2)}
              className={`px-3.5 py-1.5 text-xs font-bold border rounded-xs flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeStep === 2
                  ? 'bg-indigo-900 text-white border-indigo-900 shadow-xs'
                  : 'bg-[#FAF7F0] text-gray-700 border-[#D1CEC7] hover:bg-indigo-50'
              }`}
            >
              <span className="px-1.5 py-0.2 bg-white/20 rounded-xs font-mono">STEP 2</span>
              <span>マップ毎の巡回順番・ルート設定</span>
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            {isGeocoding && (
              <span className="text-indigo-700 font-bold flex items-center gap-1 bg-indigo-50 border border-indigo-200 px-2 py-1 rounded-xs">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                地理院地図で位置検索中... ({geocodingProgress.current}/{geocodingProgress.total})
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowResetAllConfirm(true)}
              className="px-2.5 py-1 bg-white hover:bg-red-50 text-red-700 border border-red-300 font-bold rounded-xs flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>全割当を未割当にリセット</span>
            </button>
          </div>
        </div>

        {statusNotice && (
          <div className="bg-emerald-50 border-b border-emerald-200 px-4 py-1.5 text-xs font-bold text-emerald-900 flex items-center justify-between shrink-0">
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body: Left Sidebar + Right Map */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Left Control Panel */}
          <div className="w-full lg:w-[390px] bg-white border-b lg:border-b-0 lg:border-r border-[#D1CEC7] flex flex-col min-h-0 max-h-[42vh] lg:max-h-none shrink-0">
            {activeStep === 1 ? (
              <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
                <div className="bg-indigo-50 border border-indigo-200 p-2.5 text-xs text-indigo-950 leading-relaxed">
                  <strong>【操作手順】</strong>
                  下で割り当てたい<strong>マップ番号</strong>を選び、地図上の檀家ピンをクリックするとそのマップ番号が割り当てられます（同じ番号を再クリックで未割当に戻ります）。ピンはドラッグして正確な位置を保存できます。
                </div>

                {/* マップ番号選択ボタン一覧 + 追加 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-[#1A1A1A]">割り当てるマップ番号を選択</span>
                    <button
                      type="button"
                      onClick={handleAddNextMapNumber}
                      className="px-2.5 py-1 bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold rounded-xs flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>マップ追加</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {mapNumberList.map((num) => {
                      const count = mapCounts.get(num) || 0;
                      const color = getNenshiMapColor(num);
                      const isSelected = step1SelectedMap === num;
                      return (
                        <button
                          key={num}
                          type="button"
                          onClick={() => setStep1SelectedMap(num)}
                          className={`px-2.5 py-2 text-xs font-bold border rounded-xs flex items-center justify-between cursor-pointer transition-all ${
                            isSelected
                              ? 'ring-2 ring-offset-1 ring-indigo-600 shadow-xs'
                              : 'bg-white hover:bg-gray-50'
                          }`}
                          style={{
                            borderColor: isSelected ? color : '#D1CEC7',
                            backgroundColor: isSelected ? `${color}18` : '#FFFFFF',
                          }}
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              className="w-3.5 h-3.5 rounded-full inline-block shrink-0"
                              style={{ backgroundColor: color }}
                            />
                            <span className="text-[#1A1A1A]">マップ {num}</span>
                          </span>
                          <span className="font-mono text-[11px] text-gray-600">{count}軒</span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => setStep1SelectedMap(null)}
                      className={`px-2.5 py-2 text-xs font-bold border rounded-xs flex items-center justify-between cursor-pointer ${
                        step1SelectedMap === null
                          ? 'bg-red-50 border-red-600 text-red-900 ring-2 ring-red-400'
                          : 'bg-white border-[#D1CEC7] text-red-700 hover:bg-red-50'
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="w-3.5 h-3.5 rounded-full inline-block bg-red-600" />
                        <span>未割当に戻す</span>
                      </span>
                      <span className="font-mono text-[11px]">{unassignedCount}軒</span>
                    </button>
                  </div>
                </div>

                {/* 未割当世帯リスト（クリックでもマップ割当可能） */}
                <div className="space-y-1.5 border-t border-gray-200 pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-gray-700">
                      未割当の檀信徒（{unassignedCount} 軒）
                    </span>
                    <span className="text-[10px] text-gray-500">クリックで選択中マップへ割当</span>
                  </div>
                  <div className="max-h-60 overflow-y-auto divide-y divide-gray-100 border border-gray-200">
                    {nenshiPatrons
                      .filter((h) => !h.nenshiMapNumber)
                      .map((h) => {
                        const sponsor = getHouseholdSponsorName(h) || h.familyHead;
                        const addr = (h.tanagyoAddress || h.address || '住所未登録').trim();
                        return (
                          <div
                            key={h.id}
                            className="p-2 hover:bg-indigo-50/70 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-[#1A1A1A] truncate">{sponsor} 様</div>
                              <div className="text-[10px] text-gray-500 truncate">{addr}</div>
                            </div>
                            {step1SelectedMap !== null && (
                              <button
                                type="button"
                                onClick={() => applyNenshiUpdate(h.id, { nenshiMapNumber: step1SelectedMap })}
                                className="px-2 py-1 text-[10px] font-bold text-white rounded-xs shrink-0 cursor-pointer"
                                style={{ backgroundColor: getNenshiMapColor(step1SelectedMap) }}
                              >
                                マップ{step1SelectedMap}へ
                              </button>
                            )}
                          </div>
                        );
                      })}
                    {unassignedCount === 0 && (
                      <div className="p-4 text-center text-xs text-emerald-700 font-bold">
                        すべての対象世帯にマップ番号が割り当てられました。STEP 2で巡回順番を設定してください。
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                <div className="p-3.5 space-y-3 border-b border-gray-200 shrink-0">
                  {/* マップ番号選択 */}
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-black text-[#1A1A1A] whitespace-nowrap">対象マップ:</label>
                    <select
                      value={step2FilterMap}
                      onChange={(e) => setStep2FilterMap(Number(e.target.value))}
                      className="flex-1 border border-indigo-400 bg-indigo-50/50 px-2.5 py-1.5 text-xs font-black text-indigo-950 rounded-xs"
                    >
                      {mapNumberList.map((num) => (
                        <option key={num} value={num}>
                          マップ {num}（{mapCounts.get(num) || 0} 軒）
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleAddNextMapNumber}
                      className="px-2 py-1.5 bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-300 text-xs font-bold rounded-xs cursor-pointer"
                      title="新しいマップ番号を追加"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* 連番採番モード & 一括採番 & リセット */}
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() => setIsNumberingMode((v) => !v)}
                      className={`w-full py-2 px-3 text-xs font-black rounded-xs border flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                        isNumberingMode
                          ? 'bg-amber-500 text-[#1A1A1A] border-amber-600 shadow'
                          : 'bg-indigo-900 hover:bg-indigo-800 text-white border-indigo-900'
                      }`}
                    >
                      <ArrowUpDown className="w-4 h-4" />
                      <span>
                        {isNumberingMode
                          ? `地図クリック採番モード実行中（次は No.${nextOrderNum}）`
                          : '地図のピンをクリックして順番採番を開始'}
                      </span>
                    </button>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={handleAutoNumberCurrentMap}
                        disabled={step2TargetHouseholds.length === 0}
                        className="py-1.5 px-2 bg-white hover:bg-gray-50 border border-gray-300 text-xs font-bold text-gray-800 rounded-xs disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                        <span>表示順で1〜採番</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowResetNumbersConfirm(true)}
                        disabled={step2TargetHouseholds.every((h) => !h.nenshiVisitOrder)}
                        className="py-1.5 px-2 bg-white hover:bg-red-50 border border-red-300 text-xs font-bold text-red-700 rounded-xs disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>順番をリセット</span>
                      </button>
                    </div>
                  </div>

                  {/* Google Maps 10件分割ルート出力 */}
                  {routeSegments.length > 0 && (
                    <div className="bg-blue-50 border border-blue-200 p-2 rounded-xs space-y-1">
                      <div className="text-[11px] font-bold text-blue-900 flex items-center gap-1">
                        <Navigation className="w-3.5 h-3.5" />
                        <span>Googleマップ 巡回ルート（10地点分割対応）</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {routeSegments.map((seg) => (
                          <a
                            key={seg.segmentIndex}
                            href={seg.routeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-bold rounded-xs inline-flex items-center gap-1"
                          >
                            <span>区間{seg.segmentIndex + 1} ({seg.label})</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* 巡回リスト（▲▼並び替え） */}
                <div className="flex-1 overflow-y-auto divide-y divide-gray-200">
                  {step2TargetHouseholds.length === 0 ? (
                    <div className="p-6 text-center text-xs text-gray-500">
                      マップ {step2FilterMap} に割り当てられた世帯はありません。STEP 1 でピンをクリックして割り当ててください。
                    </div>
                  ) : (
                    step2TargetHouseholds.map((h, idx) => {
                      const sponsor = getHouseholdSponsorName(h) || h.familyHead;
                      const addr = (h.tanagyoAddress || h.address || '住所未登録').trim();
                      return (
                        <div
                          key={h.id}
                          onClick={() => setSelectedHouseholdId(h.id)}
                          className={`p-2.5 flex items-center justify-between gap-2 text-xs cursor-pointer ${
                            selectedHouseholdId === h.id ? 'bg-amber-50' : 'hover:bg-gray-50'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-6 h-6 rounded-full text-white font-mono font-black text-[11px] flex items-center justify-center shrink-0"
                              style={{ backgroundColor: getNenshiMapColor(step2FilterMap) }}
                            >
                              {h.nenshiVisitOrder ?? '-'}
                            </span>
                            <div className="min-w-0">
                              <div className="font-bold text-[#1A1A1A] truncate">{sponsor} 様</div>
                              <div className="text-[10px] text-gray-500 truncate">{addr}</div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => handleMoveOrder(idx, 'up')}
                              disabled={idx === 0}
                              className="px-1.5 py-0.5 bg-white border border-gray-300 rounded-xs text-[10px] font-bold disabled:opacity-30 cursor-pointer hover:bg-gray-100"
                              title="上へ"
                            >
                              ▲
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveOrder(idx, 'down')}
                              disabled={idx === step2TargetHouseholds.length - 1}
                              className="px-1.5 py-0.5 bg-white border border-gray-300 rounded-xs text-[10px] font-bold disabled:opacity-30 cursor-pointer hover:bg-gray-100"
                              title="下へ"
                            >
                              ▼
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Right Map Area */}
          <div className="flex-1 relative min-h-[300px] bg-stone-200">
            <div ref={mapContainerRef} className="w-full h-full" />

            {/* Map Overlay Controls */}
            <div className="absolute top-3 left-3 z-[400] flex flex-wrap items-center gap-1.5">
              <div className="bg-white/95 border border-gray-300 shadow-md rounded-xs flex overflow-hidden text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setTileType('std')}
                  className={`px-2.5 py-1.5 cursor-pointer flex items-center gap-1 ${
                    tileType === 'std' ? 'bg-[#1A1A1A] text-[#D4AF37]' : 'text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>標準地図</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTileType('pale')}
                  className={`px-2.5 py-1.5 border-l border-gray-200 cursor-pointer ${
                    tileType === 'pale' ? 'bg-[#1A1A1A] text-[#D4AF37]' : 'text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  淡色地図
                </button>
                <button
                  type="button"
                  onClick={() => setTileType('photo')}
                  className={`px-2.5 py-1.5 border-l border-gray-200 cursor-pointer ${
                    tileType === 'photo' ? 'bg-[#1A1A1A] text-[#D4AF37]' : 'text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  航空写真
                </button>
              </div>

              <button
                type="button"
                onClick={handleFitBounds}
                className="bg-white/95 hover:bg-gray-100 border border-gray-300 shadow-md rounded-xs px-2.5 py-1.5 text-xs font-bold text-gray-800 flex items-center gap-1 cursor-pointer"
                title="表示中のピン全体が収まるように縮尺を調整"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>全体表示</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Save Confirm Modal */}
      <SaveConfirmModal
        isOpen={showSaveConfirm}
        onSaveAndClose={handleSaveAndClose}
        onDiscardAndClose={() => {
          setShowSaveConfirm(false);
          onClose();
        }}
        onCancel={() => setShowSaveConfirm(false)}
        title="マップ編集内容の保存確認"
        message="変更したマップ番号・巡回順番・ピン位置を保存して閉じますか？"
      />

      {/* Reset All Confirm Dialog */}
      {showResetAllConfirm && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border-2 border-[#1A1A1A] max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-red-700 font-black text-base">
              <AlertTriangle className="w-5 h-5" />
              <span>全割当のリセット確認</span>
            </div>
            <p className="text-xs text-gray-700 leading-relaxed">
              表示中の年始・月参り対象世帯（{nenshiPatrons.length}軒）の<strong>マップ番号と訪問順番</strong>をすべて未割当にリセットします。よろしいですか？（対象チェックや保存済みピン位置・棚経予定には影響しません）
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowResetAllConfirm(false)}
                className="px-4 py-1.5 border border-gray-300 text-xs font-bold text-gray-700 bg-white hover:bg-gray-50 cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleConfirmResetAllAssignments}
                className="px-4 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-bold cursor-pointer"
              >
                リセットする
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Current Map Numbers Confirm Dialog */}
      {showResetNumbersConfirm && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border-2 border-[#1A1A1A] max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-red-700 font-black text-base">
              <AlertTriangle className="w-5 h-5" />
              <span>マップ {step2FilterMap} の順番リセット確認</span>
            </div>
            <p className="text-xs text-gray-700 leading-relaxed">
              マップ {step2FilterMap} に割り当てられている世帯（{step2TargetHouseholds.length}軒）の訪問順番をすべて未採番に戻しますか？
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowResetNumbersConfirm(false)}
                className="px-4 py-1.5 border border-gray-300 text-xs font-bold text-gray-700 bg-white hover:bg-gray-50 cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleConfirmResetCurrentNumbers}
                className="px-4 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-bold cursor-pointer"
              >
                順番をリセット
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
