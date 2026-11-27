import React, { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  MapPin,
  Search,
  Printer,
  Coins,
  Mail,
  Navigation,
  ExternalLink,
  Plus,
  RotateCcw,
  ArrowRightLeft,
  X,
  Phone,
  AlertTriangle,
  GripVertical,
  ListOrdered,
  Compass,
} from 'lucide-react';
import { Household, TempleInfo, TempleProfile, Transaction, MasterOptions } from '../types';
import { getHouseholdSponsorName } from '../utils/memorialCalculator';
import { getHouseholdTempleMeta } from '../utils/templeUtils';
import {
  buildMapNumberList,
  getHouseholdSingleMapUrl,
  getNenshiRouteSegments,
  updateNenshiAssignment,
} from '../utils/nenshiVisitAssignment';
import { NenshiPatronMapModal, getNenshiMapColor } from './NenshiPatronMapModal';
import { NenshiNoticeBoardPrintModal } from './NenshiNoticeBoardPrintModal';
import { NenshiEmailModal } from './NenshiEmailModal';
import { NenshiBatchAccountingModal } from './NenshiBatchAccountingModal';

interface NenshiVisitMapTabProps {
  households: Household[];
  templeInfo: TempleInfo;
  temples?: TempleProfile[];
  activeTempleId?: string;
  masterOptions?: MasterOptions;
  templeMasterOptionsMap?: Record<string, MasterOptions>;
  onUpdateHousehold?: (household: Household) => void;
  onBatchUpdateHouseholds?: (households: Household[], desc?: string) => void;
  onAddBatchTransactions?: (transactions: Transaction[]) => void;
  onAddTransaction?: (transaction: Transaction) => void;
}

const EXTRA_MAPS_STORAGE_KEY = 'nenshi_visit_extra_map_numbers_v1';

function loadExtraMapNumbers(): number[] {
  try {
    const raw = localStorage.getItem(EXTRA_MAPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((n) => Number.isSafeInteger(n) && n > 0);
  } catch {
    return [];
  }
}

export const NenshiVisitMapTab: React.FC<NenshiVisitMapTabProps> = ({
  households,
  templeInfo,
  temples = [],
  activeTempleId,
  masterOptions,
  templeMasterOptionsMap,
  onUpdateHousehold,
  onBatchUpdateHouseholds,
  onAddBatchTransactions,
  onAddTransaction,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMapFilter, setSelectedMapFilter] = useState<string>('ALL');
  const [selectedTempleFilter, setSelectedTempleFilter] = useState<string>('ALL');
  const [sectionView, setSectionView] = useState<'all' | 'unassigned' | 'assigned'>('all');

  const [extraMapNumbers, setExtraMapNumbers] = useState<number[]>(loadExtraMapNumbers);
  const [inlineAssignSelection, setInlineAssignSelection] = useState<Record<string, number>>({});

  // Drag & Drop state
  const [draggingHouseholdId, setDraggingHouseholdId] = useState<string | null>(null);
  const [dragOverMapNum, setDragOverMapNum] = useState<number | null>(null);

  // Modals
  const [isMapModalOpen, setIsMapModalOpen] = useState(false);
  const [mapModalInitialMap, setMapModalInitialMap] = useState<number | undefined>(undefined);
  const [isNoticePrintOpen, setIsNoticePrintOpen] = useState(false);
  const [noticePrintInitialMap, setNoticePrintInitialMap] = useState<number | 'ALL'>('ALL');
  const [emailModalMap, setEmailModalMap] = useState<number | null>(null);
  const [isBatchAccountingOpen, setIsBatchAccountingOpen] = useState(false);
  const [moveTargetHousehold, setMoveTargetHousehold] = useState<Household | null>(null);
  const [moveDestinationMap, setMoveDestinationMap] = useState<number>(1);
  const [showResetAllModal, setShowResetAllModal] = useState(false);
  const [routePrintMapNumber, setRoutePrintMapNumber] = useState<number | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(EXTRA_MAPS_STORAGE_KEY, JSON.stringify(extraMapNumbers));
    } catch {
      // ignore
    }
  }, [extraMapNumbers]);

  const applyHouseholdBatch = (updated: Household[], description: string) => {
    if (updated.length === 0) return;
    if (onBatchUpdateHouseholds) {
      onBatchUpdateHouseholds(updated, description);
    } else if (onUpdateHousehold) {
      updated.forEach((h) => onUpdateHousehold(h));
    }
  };

  const applySingleHousehold = (updated: Household, description: string) => {
    if (onBatchUpdateHouseholds) {
      onBatchUpdateHouseholds([updated], description);
    } else if (onUpdateHousehold) {
      onUpdateHousehold(updated);
    }
  };

  const handleBatchAccountingSubmit = (txs: Transaction[]) => {
    if (onAddBatchTransactions) {
      onAddBatchTransactions(txs);
    } else if (onAddTransaction) {
      txs.forEach((tx) => onAddTransaction(tx));
    }
  };

  // 全マップ番号リスト（1〜最大番号、任意追加可能）
  const mapNumberList = useMemo(
    () => buildMapNumberList(households, extraMapNumbers),
    [households, extraMapNumbers]
  );

  const handleAddMapNumber = (explicitNum?: number) => {
    const nextNum = explicitNum ?? (mapNumberList[mapNumberList.length - 1] || 0) + 1;
    setExtraMapNumbers((prev) => (prev.includes(nextNum) ? prev : [...prev, nextNum]));
  };

  // 年始・月参り対象世帯（検索・寺院フィルタ適用）
  const filteredTargetHouseholds = useMemo(() => {
    const mainTemple = temples.find((t) => t.isMain) || temples[0];
    const mainTempleId = mainTemple?.id || templeInfo.id || 'temple-main';
    const q = searchTerm.trim().toLowerCase();

    return households.filter((h) => {
      if (!h.nenshiMonthlyVisit) return false;

      if (selectedTempleFilter !== 'ALL') {
        const hTempleId = h.templeId || mainTempleId;
        if (hTempleId !== selectedTempleFilter) return false;
      }

      if (q) {
        const sponsor = (getHouseholdSponsorName(h) || h.familyHead || '').toLowerCase();
        const furi = (h.furigana || '').toLowerCase();
        const addr = (h.tanagyoAddress || h.address || '').toLowerCase();
        const phone = (h.phone || h.mobile || '').toLowerCase();
        const mapStr = h.nenshiMapNumber ? `マップ${h.nenshiMapNumber} m${h.nenshiMapNumber}` : '';
        if (
          !sponsor.includes(q) &&
          !furi.includes(q) &&
          !addr.includes(q) &&
          !phone.includes(q) &&
          !mapStr.includes(q)
        ) {
          return false;
        }
      }

      return true;
    });
  }, [households, searchTerm, selectedTempleFilter, temples, templeInfo.id]);

  // 未割当世帯（住所順）
  const unassignedList = useMemo(() => {
    return filteredTargetHouseholds
      .filter((h) => !h.nenshiMapNumber)
      .sort((a, b) => {
        const addrA = (a.tanagyoAddress || a.address || '').trim();
        const addrB = (b.tanagyoAddress || b.address || '').trim();
        const cmp = addrA.localeCompare(addrB, 'ja');
        if (cmp !== 0) return cmp;
        return (a.familyHead || '').localeCompare(b.familyHead || '', 'ja');
      });
  }, [filteredTargetHouseholds]);

  // マップ番号別グループ
  const groupedMaps = useMemo(() => {
    const map = new Map<number, Household[]>();
    mapNumberList.forEach((n) => map.set(n, []));

    filteredTargetHouseholds.forEach((h) => {
      if (h.nenshiMapNumber && h.nenshiMapNumber > 0) {
        if (!map.has(h.nenshiMapNumber)) map.set(h.nenshiMapNumber, []);
        map.get(h.nenshiMapNumber)!.push(h);
      }
    });

    const entries = Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([mapNumber, items]) => {
        const sorted = [...items].sort((a, b) => {
          const ordA = a.nenshiVisitOrder ?? 99999;
          const ordB = b.nenshiVisitOrder ?? 99999;
          if (ordA !== ordB) return ordA - ordB;
          return (a.tanagyoAddress || a.address || '').localeCompare(
            b.tanagyoAddress || b.address || '',
            'ja'
          );
        });
        return {
          mapNumber,
          households: sorted,
          routeSegments: getNenshiRouteSegments(sorted),
        };
      });

    if (selectedMapFilter !== 'ALL') {
      const target = Number(selectedMapFilter);
      return entries.filter((e) => e.mapNumber === target);
    }

    // 検索中は該当0件の空マップは隠す（ただし非検索時は追加した空マップも含めて表示しD&D可能にする）
    if (searchTerm.trim()) {
      return entries.filter((e) => e.households.length > 0);
    }
    return entries;
  }, [filteredTargetHouseholds, mapNumberList, selectedMapFilter, searchTerm]);

  const totalTargets = households.filter((h) => !!h.nenshiMonthlyVisit).length;
  const totalAssigned = households.filter((h) => !!h.nenshiMonthlyVisit && !!h.nenshiMapNumber).length;
  const totalUnassigned = totalTargets - totalAssigned;
  const activeMapCount = useMemo(() => {
    const set = new Set<number>();
    households.forEach((h) => {
      if (h.nenshiMonthlyVisit && h.nenshiMapNumber) set.add(h.nenshiMapNumber);
    });
    return set.size;
  }, [households]);

  // 指定マップの末尾順番を計算
  const getNextOrderForMap = (mapNumber: number, excludeId?: string) => {
    const members = households.filter(
      (h) => h.nenshiMonthlyVisit && h.nenshiMapNumber === mapNumber && h.id !== excludeId
    );
    const maxOrder = members.reduce(
      (max, h) => (h.nenshiVisitOrder && h.nenshiVisitOrder > max ? h.nenshiVisitOrder : max),
      0
    );
    return maxOrder + 1;
  };

  // 単一世帯をマップ番号へ割当（または移動）
  const handleAssignToMap = (h: Household, mapNumber: number) => {
    const nextOrder = getNextOrderForMap(mapNumber, h.id);
    const updated: Household = {
      ...h,
      nenshiMonthlyVisit: true,
      nenshiMapNumber: mapNumber,
      nenshiVisitOrder: nextOrder,
    };
    applySingleHousehold(
      updated,
      `${getHouseholdSponsorName(h) || h.familyHead}様をマップ${mapNumber}（No.${nextOrder}）へ割当`
    );
  };

  // マップ割当解除
  const handleUnassign = (h: Household) => {
    const updated = updateNenshiAssignment(h, {
      nenshiMapNumber: undefined,
      nenshiVisitOrder: undefined,
    });
    applySingleHousehold(
      updated,
      `${getHouseholdSponsorName(h) || h.familyHead}様の年始・月参りマップ割当を解除`
    );
  };

  // マップ内で順番を ▲ / ▼ 移動
  const handleReorderInMap = (mapNumber: number, items: Household[], index: number, direction: 'up' | 'down') => {
    const swapIdx = direction === 'up' ? index - 1 : index + 1;
    if (swapIdx < 0 || swapIdx >= items.length) return;
    const reordered = [...items];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(swapIdx, 0, moved);
    const updated = reordered.map((h, i) => ({
      ...h,
      nenshiVisitOrder: i + 1,
    }));
    applyHouseholdBatch(updated, `マップ${mapNumber}の巡回順番を変更`);
  };

  // No.1〜整列
  const handleNormalizeMapOrder = (mapNumber: number, items: Household[]) => {
    if (items.length === 0) return;
    const updated = items.map((h, i) => ({
      ...h,
      nenshiVisitOrder: i + 1,
    }));
    applyHouseholdBatch(updated, `マップ${mapNumber}の訪問順番をNo.1〜${items.length}に整列`);
  };

  // 全割当リセット
  const handleConfirmResetAll = () => {
    const assigned = households.filter((h) => h.nenshiMonthlyVisit && (h.nenshiMapNumber || h.nenshiVisitOrder));
    const updated = assigned.map((h) => ({
      ...h,
      nenshiMapNumber: undefined,
      nenshiVisitOrder: undefined,
    }));
    applyHouseholdBatch(updated, `年始・月参り対象 ${updated.length} 世帯のマップ割当を全リセット`);
    setShowResetAllModal(false);
  };

  // D&D ドロップ処理
  const handleDropOnMap = (targetMapNumber: number) => {
    if (!draggingHouseholdId) return;
    const target = households.find((h) => h.id === draggingHouseholdId);
    setDraggingHouseholdId(null);
    setDragOverMapNum(null);
    if (!target || target.nenshiMapNumber === targetMapNumber) return;
    handleAssignToMap(target, targetMapNumber);
  };

  const emailModalHouseholds = useMemo(() => {
    if (emailModalMap === null) return [];
    const found = groupedMaps.find((g) => g.mapNumber === emailModalMap);
    if (found) return found.households;
    return households
      .filter((h) => h.nenshiMonthlyVisit && h.nenshiMapNumber === emailModalMap)
      .sort((a, b) => (a.nenshiVisitOrder ?? 99999) - (b.nenshiVisitOrder ?? 99999));
  }, [emailModalMap, groupedMaps, households]);

  const routePrintGroup = useMemo(() => {
    if (routePrintMapNumber === null) return null;
    return groupedMaps.find((g) => g.mapNumber === routePrintMapNumber) || null;
  }, [routePrintMapNumber, groupedMaps]);

  return (
    <div className="space-y-5 font-sans">
      {/* Header Control Bar */}
      <div className="bg-white border-2 border-[#D1CEC7] p-4 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E0D8] pb-3">
          <div>
            <h3 className="text-lg font-serif font-black text-[#1A1A1A] flex items-center gap-2">
              <Compass className="w-5 h-5 text-indigo-800" />
              <span>年始、月廻り等訪問マップ 巡回計画</span>
            </h3>
            <p className="text-xs text-[#666666] mt-0.5">
              マップ番号（任意に追加可能）ごとに世帯を振り分け、巡回順番・Googleマップルート・印刷・メールコピー・会計一括入力を一元管理します。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setMapModalInitialMap(undefined);
                setIsMapModalOpen(true);
              }}
              className="px-3.5 py-2 bg-indigo-900 hover:bg-indigo-800 text-white text-xs font-black rounded-xs flex items-center gap-1.5 shadow cursor-pointer"
            >
              <MapPin className="w-4 h-4 text-[#D4AF37]" />
              <span>地図上で計画・割当</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setNoticePrintInitialMap('ALL');
                setIsNoticePrintOpen(true);
              }}
              className="px-3 py-2 bg-white hover:bg-[#FAF7F0] text-[#1A1A1A] border border-[#1A1A1A] text-xs font-bold rounded-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4 text-indigo-800" />
              <span>巡回予定表印刷</span>
            </button>

            <button
              type="button"
              onClick={() => setIsBatchAccountingOpen(true)}
              className="px-3 py-2 bg-[#D4AF37] hover:bg-[#c29f2f] text-[#1A1A1A] text-xs font-black rounded-xs flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Coins className="w-4 h-4" />
              <span>会計一括入力</span>
            </button>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="bg-[#FAF7F0] border border-[#D1CEC7] px-3 py-2">
            <div className="text-[#666666] font-bold">年始・月参り対象</div>
            <div className="text-xl font-black font-mono text-[#1A1A1A]">
              {totalTargets} <span className="text-xs font-normal">軒</span>
            </div>
          </div>
          <div className="bg-indigo-50/70 border border-indigo-200 px-3 py-2">
            <div className="text-indigo-900 font-bold">マップ割当済</div>
            <div className="text-xl font-black font-mono text-indigo-950">
              {totalAssigned} <span className="text-xs font-normal">軒</span>
            </div>
          </div>
          <div className="bg-red-50/70 border border-red-200 px-3 py-2">
            <div className="text-red-800 font-bold">未割当</div>
            <div className="text-xl font-black font-mono text-red-700">
              {totalUnassigned} <span className="text-xs font-normal">軒</span>
            </div>
          </div>
          <div className="bg-emerald-50/70 border border-emerald-200 px-3 py-2">
            <div className="text-emerald-900 font-bold">稼働マップ数 / 登録枠</div>
            <div className="text-xl font-black font-mono text-emerald-950">
              {activeMapCount} <span className="text-xs font-normal text-gray-500">/ {mapNumberList.length} マップ</span>
            </div>
          </div>
        </div>

        {/* Search & Filter Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
            <div className="relative flex-1 max-w-xs">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="施主名・住所・電話番号・マップ番号で検索..."
                className="w-full bg-[#FAF7F0] border border-[#D1CEC7] pl-8 pr-3 py-1.5 text-xs focus:border-[#1A1A1A] focus:outline-none"
              />
            </div>

            <select
              value={selectedMapFilter}
              onChange={(e) => setSelectedMapFilter(e.target.value)}
              className="bg-white border border-[#D1CEC7] px-2.5 py-1.5 text-xs font-bold text-[#1A1A1A]"
            >
              <option value="ALL">全マップ表示</option>
              {mapNumberList.map((n) => (
                <option key={n} value={String(n)}>
                  マップ {n} のみ
                </option>
              ))}
            </select>

            {temples.length > 1 && (
              <select
                value={selectedTempleFilter}
                onChange={(e) => setSelectedTempleFilter(e.target.value)}
                className="bg-white border border-[#D1CEC7] px-2.5 py-1.5 text-xs font-bold text-[#1A1A1A]"
              >
                <option value="ALL">全寺院</option>
                {temples.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.isMain ? `【本寺】${t.name}` : `【兼務】${t.name}`}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => handleAddMapNumber()}
              className="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-300 text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>マップ追加（マップ{(mapNumberList[mapNumberList.length - 1] || 0) + 1}）</span>
            </button>
          </div>

          <div className="flex items-center border border-[#D1CEC7] bg-[#FAF7F0] text-xs font-bold">
            {(
              [
                { id: 'all', label: 'すべて' },
                { id: 'unassigned', label: `未割当 (${unassignedList.length})` },
                { id: 'assigned', label: `巡回表 (${totalAssigned})` },
              ] as const
            ).map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setSectionView(v.id)}
                className={`px-3 py-1.5 cursor-pointer transition-colors ${
                  sectionView === v.id
                    ? 'bg-[#1A1A1A] text-[#D4AF37]'
                    : 'text-[#555555] hover:bg-[#EFECE6]'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Section 1: 未割当の檀信徒一覧 */}
      {(sectionView === 'all' || sectionView === 'unassigned') && (
        <div className="bg-white border-2 border-[#D1CEC7] shadow-xs overflow-hidden">
          <div className="bg-[#FAF7F0] border-b border-[#D1CEC7] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 bg-red-700 text-white text-xs font-black rounded-xs">①</span>
              <h4 className="font-serif font-bold text-sm text-[#1A1A1A]">
                未割当の檀信徒一覧（住所順：{unassignedList.length} 軒）
              </h4>
              <span className="text-[11px] text-[#666666] hidden sm:inline">
                ※各行を下のマップカードへドラッグ＆ドロップするか、マップ番号を選んで割当できます
              </span>
            </div>
            <div className="flex items-center gap-2">
              {totalAssigned > 0 && (
                <button
                  type="button"
                  onClick={() => setShowResetAllModal(true)}
                  className="px-2.5 py-1 bg-white hover:bg-red-50 text-red-700 border border-red-300 text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>全割当を未割当にリセット</span>
                </button>
              )}
            </div>
          </div>

          {unassignedList.length === 0 ? (
            <div className="p-6 text-center text-xs text-gray-500">
              {totalTargets === 0 ? (
                <span>
                  「年始月参り対象」にチェックが入っている世帯がありません。檀信徒名簿から対象にチェックを入れてください。
                </span>
              ) : (
                <span className="text-emerald-700 font-bold">
                  未割当の世帯はありません。すべての対象世帯がマップに割り当てられています。
                </span>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-[#F5F2EB] sticky top-0 z-10 border-b border-[#D1CEC7] text-[#444444]">
                  <tr>
                    <th className="p-2 w-8 text-center"></th>
                    <th className="p-2 w-40">施主名</th>
                    {temples.length > 1 && <th className="p-2 w-24">寺院</th>}
                    <th className="p-2">伺い先住所（棚経住所優先）</th>
                    <th className="p-2 w-28">電話番号</th>
                    <th className="p-2 w-56 text-right">マップ番号へ割当</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {unassignedList.map((h) => {
                    const sponsor = getHouseholdSponsorName(h) || h.familyHead;
                    const addr = (h.tanagyoAddress || h.address || '住所未登録').trim();
                    const templeMeta = getHouseholdTempleMeta(h, temples, templeInfo);
                    const chosenMap = inlineAssignSelection[h.id] ?? mapNumberList[0] ?? 1;
                    return (
                      <tr
                        key={h.id}
                        draggable
                        onDragStart={() => setDraggingHouseholdId(h.id)}
                        onDragEnd={() => {
                          setDraggingHouseholdId(null);
                          setDragOverMapNum(null);
                        }}
                        className="hover:bg-indigo-50/40 cursor-grab active:cursor-grabbing"
                      >
                        <td className="p-2 text-center text-gray-400">
                          <GripVertical className="w-3.5 h-3.5 inline" />
                        </td>
                        <td className="p-2 font-black text-[#1A1A1A]">{sponsor} 様</td>
                        {temples.length > 1 && (
                          <td className="p-2">
                            <span className="px-1.5 py-0.5 text-[10px] font-bold bg-stone-100 border border-stone-300 rounded-xs">
                              {templeMeta.shortBadgeLabel}
                            </span>
                          </td>
                        )}
                        <td className="p-2 text-[#444444]">
                          <span>{addr}</span>
                          {typeof h.latitude === 'number' && typeof h.longitude === 'number' && (
                            <span className="ml-1.5 px-1 py-0.2 bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold rounded-xs">
                              座標済
                            </span>
                          )}
                        </td>
                        <td className="p-2 font-mono text-[#555555]">{h.phone || h.mobile || '-'}</td>
                        <td className="p-2 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <select
                              value={chosenMap}
                              onChange={(e) =>
                                setInlineAssignSelection((prev) => ({
                                  ...prev,
                                  [h.id]: Number(e.target.value),
                                }))
                              }
                              className="bg-white border border-indigo-300 px-2 py-1 text-xs font-bold text-indigo-950 rounded-xs"
                            >
                              {mapNumberList.map((n) => (
                                <option key={n} value={n}>
                                  マップ {n}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => handleAssignToMap(h, chosenMap)}
                              className="px-2.5 py-1 bg-indigo-900 hover:bg-indigo-800 text-white text-xs font-bold rounded-xs cursor-pointer"
                            >
                              割当
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Section 2: マップ番号別 巡回計画表 */}
      {(sectionView === 'all' || sectionView === 'assigned') && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 bg-indigo-900 text-[#D4AF37] text-xs font-black rounded-xs">②</span>
              <h4 className="font-serif font-bold text-base text-[#1A1A1A]">
                マップ番号別 巡回計画表（全 {groupedMaps.length} マップ）
              </h4>
            </div>
            <button
              type="button"
              onClick={() => handleAddMapNumber()}
              className="px-3 py-1.5 bg-white hover:bg-indigo-50 text-indigo-900 border border-indigo-300 text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新しいマップ番号を追加</span>
            </button>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {groupedMaps.map((group) => {
              const mapColor = getNenshiMapColor(group.mapNumber);
              const isDropActive = dragOverMapNum === group.mapNumber;
              return (
                <div
                  key={group.mapNumber}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverMapNum !== group.mapNumber) setDragOverMapNum(group.mapNumber);
                  }}
                  onDragLeave={() => {
                    if (dragOverMapNum === group.mapNumber) setDragOverMapNum(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDropOnMap(group.mapNumber);
                  }}
                  className={`bg-white border-2 shadow-xs flex flex-col transition-all ${
                    isDropActive ? 'border-indigo-600 ring-2 ring-indigo-300' : 'border-[#D1CEC7]'
                  }`}
                >
                  {/* Card Header */}
                  <div
                    className="px-4 py-2.5 border-b-2 flex flex-wrap items-center justify-between gap-2"
                    style={{
                      backgroundColor: `${mapColor}12`,
                      borderBottomColor: mapColor,
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="px-2.5 py-0.5 text-white font-black text-sm rounded-xs font-mono"
                        style={{ backgroundColor: mapColor }}
                      >
                        マップ {group.mapNumber}
                      </span>
                      <span className="text-xs font-bold text-[#333333]">
                        {group.households.length} 軒
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setMapModalInitialMap(group.mapNumber);
                          setIsMapModalOpen(true);
                        }}
                        className="px-2 py-1 bg-white hover:bg-indigo-50 text-indigo-900 border border-indigo-300 text-[11px] font-bold rounded-xs flex items-center gap-1 cursor-pointer"
                        title="このマップを地図上で順番編集"
                      >
                        <MapPin className="w-3 h-3" />
                        <span>地図で順番編集</span>
                      </button>

                      {group.households.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleNormalizeMapOrder(group.mapNumber, group.households)}
                            className="px-2 py-1 bg-white hover:bg-gray-100 text-gray-800 border border-gray-300 text-[11px] font-bold rounded-xs flex items-center gap-1 cursor-pointer"
                            title="現在の並び順で No.1 から連番に整列"
                          >
                            <ListOrdered className="w-3 h-3" />
                            <span>No.1〜整列</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setEmailModalMap(group.mapNumber)}
                            className="px-2 py-1 bg-indigo-900 hover:bg-indigo-800 text-white text-[11px] font-bold rounded-xs flex items-center gap-1 cursor-pointer"
                            title="このマップの巡回計画をメール用にコピー"
                          >
                            <Mail className="w-3 h-3 text-[#D4AF37]" />
                            <span>メール用コピー</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setRoutePrintMapNumber(group.mapNumber)}
                            className="px-2 py-1 bg-white hover:bg-amber-50 text-[#1A1A1A] border border-gray-400 text-[11px] font-bold rounded-xs flex items-center gap-1 cursor-pointer"
                            title="このマップの経路表を印刷"
                          >
                            <Printer className="w-3 h-3" />
                            <span>印刷</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Card Body */}
                  <div className="p-3 flex-1">
                    {group.households.length === 0 ? (
                      <div className="py-8 text-center text-xs text-gray-400 border border-dashed border-gray-300 rounded-xs">
                        世帯をここにドラッグ＆ドロップするか、「地図上で計画・割当」からマップ {group.mapNumber} へ割り当ててください。
                      </div>
                    ) : (
                      <div className="divide-y divide-gray-200 border border-gray-200">
                        {group.households.map((h, idx) => {
                          const sponsor = getHouseholdSponsorName(h) || h.familyHead;
                          const addr = (h.tanagyoAddress || h.address || '住所未登録').trim();
                          const phone = h.phone || h.mobile || '';
                          const singleMapUrl = getHouseholdSingleMapUrl(h);
                          const templeMeta = getHouseholdTempleMeta(h, temples, templeInfo);

                          return (
                            <div
                              key={h.id}
                              draggable
                              onDragStart={() => setDraggingHouseholdId(h.id)}
                              onDragEnd={() => {
                                setDraggingHouseholdId(null);
                                setDragOverMapNum(null);
                              }}
                              className="p-2 hover:bg-[#FAF7F0] flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex items-start gap-2 min-w-0 flex-1">
                                <span
                                  className="w-6 h-6 rounded-full text-white font-mono font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5"
                                  style={{ backgroundColor: mapColor }}
                                >
                                  {h.nenshiVisitOrder ?? '-'}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-black text-[#1A1A1A] text-sm">{sponsor} 様</span>
                                    {temples.length > 1 && (
                                      <span className="px-1 py-0.2 text-[10px] font-bold bg-stone-100 border border-stone-300 rounded-xs text-stone-700">
                                        {templeMeta.shortBadgeLabel}
                                      </span>
                                    )}
                                    {phone && (
                                      <a
                                        href={`tel:${phone.replace(/[^0-9]/g, '')}`}
                                        className="text-[11px] font-mono text-blue-700 hover:underline inline-flex items-center gap-0.5"
                                      >
                                        <Phone className="w-3 h-3" />
                                        <span>{phone}</span>
                                      </a>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-[#555555] truncate flex items-center gap-1.5 mt-0.5">
                                    <span className="truncate">{addr}</span>
                                    <a
                                      href={singleMapUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-blue-600 hover:text-blue-800 shrink-0 inline-flex items-center gap-0.5 font-bold"
                                      title="Googleマップで場所を開く"
                                    >
                                      <MapPin className="w-3 h-3" />
                                      <span>地図</span>
                                    </a>
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleReorderInMap(group.mapNumber, group.households, idx, 'up')}
                                  disabled={idx === 0}
                                  className="px-1.5 py-0.5 bg-white border border-gray-300 rounded-xs text-[10px] font-bold disabled:opacity-30 cursor-pointer hover:bg-gray-100"
                                  title="順番を上げる"
                                >
                                  ▲
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleReorderInMap(group.mapNumber, group.households, idx, 'down')}
                                  disabled={idx === group.households.length - 1}
                                  className="px-1.5 py-0.5 bg-white border border-gray-300 rounded-xs text-[10px] font-bold disabled:opacity-30 cursor-pointer hover:bg-gray-100"
                                  title="順番を下げる"
                                >
                                  ▼
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMoveTargetHousehold(h);
                                    setMoveDestinationMap(group.mapNumber);
                                  }}
                                  className="px-1.5 py-0.5 bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-200 rounded-xs text-[10px] font-bold cursor-pointer"
                                  title="別のマップ番号へ移動"
                                >
                                  <ArrowRightLeft className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleUnassign(h)}
                                  className="px-1.5 py-0.5 bg-white hover:bg-red-50 text-red-700 border border-red-200 rounded-xs text-[10px] font-bold cursor-pointer"
                                  title="未割当へ戻す"
                                >
                                  解除
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Card Footer: Google Maps 10-stop Route Links */}
                  {group.households.length > 0 && (
                    <div className="px-3 pb-3 pt-2 border-t border-[#E5E0D8] bg-[#FAF7F0]/60">
                      {group.routeSegments.length > 1 ? (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] font-bold text-gray-700">
                            <span className="flex items-center gap-1 text-blue-800">
                              <Navigation className="w-3.5 h-3.5" />
                              <span>GoogleMap 経路出力（10件ごとに分割）</span>
                            </span>
                            <span className="text-[10px] text-gray-500">
                              全{group.households.length}件 / {group.routeSegments.length}区間
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {group.routeSegments.map((seg) => (
                              <a
                                key={seg.segmentIndex}
                                href={seg.routeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="py-1.5 px-2 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold text-xs flex items-center justify-between rounded-xs shadow-xs"
                              >
                                <span className="flex items-center gap-1 truncate">
                                  <span className="bg-blue-900/70 px-1 py-0.5 rounded text-[10px] shrink-0">
                                    区間{seg.segmentIndex + 1}
                                  </span>
                                  <span className="truncate">
                                    {seg.label} ({seg.startFamilyHead}様〜{seg.endFamilyHead}様)
                                  </span>
                                </span>
                                <ExternalLink className="w-3 h-3 text-blue-200 shrink-0 ml-1" />
                              </a>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <a
                          href={group.routeSegments[0]?.routeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full py-2 bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold text-xs flex items-center justify-center gap-1.5 rounded-xs shadow-xs"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          <span>
                            GoogleMapで経路出力 ({group.routeSegments[0]?.label || '全件'})
                          </span>
                          <ExternalLink className="w-3 h-3 text-blue-200" />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Map Modal */}
      <NenshiPatronMapModal
        isOpen={isMapModalOpen}
        onClose={() => setIsMapModalOpen(false)}
        households={households}
        templeInfo={templeInfo}
        temples={temples}
        onBatchUpdateHouseholds={(updated, desc) =>
          applyHouseholdBatch(updated, desc || '年始・月廻り等訪問マップを更新')
        }
        extraMapNumbers={extraMapNumbers}
        onAddMapNumber={(num) => handleAddMapNumber(num)}
        initialMapNumber={mapModalInitialMap}
      />

      {/* Notice Board Print Modal */}
      <NenshiNoticeBoardPrintModal
        isOpen={isNoticePrintOpen}
        onClose={() => setIsNoticePrintOpen(false)}
        households={households}
        templeName={templeInfo.name}
        templeInfo={templeInfo}
        temples={temples}
        initialMapFilter={noticePrintInitialMap}
      />

      {/* Per-Map Email Copy Modal */}
      {emailModalMap !== null && (
        <NenshiEmailModal
          isOpen={true}
          onClose={() => setEmailModalMap(null)}
          mapNumber={emailModalMap}
          households={emailModalHouseholds}
          templeInfo={templeInfo}
          temples={temples}
        />
      )}

      {/* Batch Accounting Modal */}
      <NenshiBatchAccountingModal
        isOpen={isBatchAccountingOpen}
        onClose={() => setIsBatchAccountingOpen(false)}
        households={households}
        templeInfo={templeInfo}
        temples={temples}
        activeTempleId={activeTempleId}
        onAddBatchTransactions={handleBatchAccountingSubmit}
        masterOptions={masterOptions}
        templeMasterOptionsMap={templeMasterOptionsMap}
      />

      {/* Move Map Number Modal */}
      {moveTargetHousehold && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border-2 border-[#1A1A1A] max-w-sm w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-gray-200 pb-2">
              <h3 className="text-sm font-black text-[#1A1A1A]">マップ番号の移動</h3>
              <button
                type="button"
                onClick={() => setMoveTargetHousehold(null)}
                className="text-gray-500 hover:text-black cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <p className="font-bold text-[#1A1A1A]">
                {getHouseholdSponsorName(moveTargetHousehold) || moveTargetHousehold.familyHead} 様
              </p>
              <label className="block text-gray-600 font-bold">移動先マップ番号</label>
              <select
                value={moveDestinationMap}
                onChange={(e) => setMoveDestinationMap(Number(e.target.value))}
                className="w-full border border-indigo-400 px-3 py-2 text-xs font-bold"
              >
                {mapNumberList.map((n) => (
                  <option key={n} value={n}>
                    マップ {n}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveTargetHousehold(null)}
                className="px-3.5 py-1.5 border border-gray-300 text-xs font-bold text-gray-700 cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => {
                  handleAssignToMap(moveTargetHousehold, moveDestinationMap);
                  setMoveTargetHousehold(null);
                }}
                className="px-4 py-1.5 bg-indigo-900 hover:bg-indigo-800 text-white text-xs font-bold cursor-pointer"
              >
                移動する
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset All Confirm Modal */}
      {showResetAllModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border-2 border-[#1A1A1A] max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-red-700 font-black text-base">
              <AlertTriangle className="w-5 h-5" />
              <span>全割当のリセット確認</span>
            </div>
            <p className="text-xs text-gray-700 leading-relaxed">
              年始・月参り対象世帯に割り当てられている<strong>すべてのマップ番号・訪問順番</strong>を未割当にリセットします。よろしいですか？（対象チェックや保存済みピン位置・棚経予定には影響しません）
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowResetAllModal(false)}
                className="px-4 py-1.5 border border-gray-300 text-xs font-bold text-gray-700 cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleConfirmResetAll}
                className="px-4 py-1.5 bg-red-700 hover:bg-red-800 text-white text-xs font-bold cursor-pointer"
              >
                全割当をリセット
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Per-Map Route Sheet Print Modal (Portal) */}
      {routePrintGroup &&
        createPortal(
          <div className="nenshi-route-print-overlay fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-3 font-sans print:p-0 print:static print:bg-white print:block">
            <style>{`
              @media print {
                @page { size: A4 portrait; margin: 12mm; }
                body > *:not(.nenshi-route-print-overlay) { display: none !important; }
                .no-print { display: none !important; }
              }
            `}</style>
            <div className="bg-white w-full max-w-3xl max-h-[92vh] flex flex-col border-2 border-[#1A1A1A] shadow-2xl print:max-w-none print:max-h-none print:border-0 print:shadow-none">
              <div className="bg-[#1A1A1A] text-white px-5 py-3 flex items-center justify-between border-b-2 border-[#D4AF37] no-print shrink-0">
                <h3 className="font-serif font-bold text-base">
                  マップ {routePrintGroup.mapNumber} 巡回経路表 印刷プレビュー（{routePrintGroup.households.length}軒）
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="px-4 py-1.5 bg-[#D4AF37] hover:bg-[#c29f2f] text-[#1A1A1A] text-xs font-black flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    <span>印刷する</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRoutePrintMapNumber(null)}
                    className="p-1.5 text-gray-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-6 print:p-0 print:overflow-visible">
                <div className="border-b-2 border-stone-900 pb-2 mb-4 flex items-end justify-between">
                  <div>
                    <div className="text-xs text-stone-600">{templeInfo.name}</div>
                    <h2 className="text-2xl font-serif font-black text-stone-950">
                      年始・月廻り等 巡回表【マップ {routePrintGroup.mapNumber}】
                    </h2>
                  </div>
                  <div className="text-xs font-bold text-stone-700">
                    全 {routePrintGroup.households.length} 軒
                  </div>
                </div>

                <table className="w-full text-xs border-collapse border border-stone-800">
                  <thead>
                    <tr className="bg-stone-100 border-b-2 border-stone-800">
                      <th className="p-2 border-r border-stone-400 w-12 text-center">順</th>
                      <th className="p-2 border-r border-stone-400 w-36 text-left">施主名</th>
                      <th className="p-2 border-r border-stone-400 text-left">訪問先住所</th>
                      <th className="p-2 border-r border-stone-400 w-28 text-left">電話番号</th>
                      <th className="p-2 w-24 text-center">確認欄</th>
                    </tr>
                  </thead>
                  <tbody>
                    {routePrintGroup.households.map((h, i) => {
                      const sponsor = getHouseholdSponsorName(h) || h.familyHead;
                      const addr = (h.tanagyoAddress || h.address || '住所未登録').trim();
                      const phone = h.phone || h.mobile || '-';
                      return (
                        <tr key={h.id} className="border-b border-stone-300">
                          <td className="p-2 border-r border-stone-300 text-center font-mono font-black">
                            {h.nenshiVisitOrder ?? i + 1}
                          </td>
                          <td className="p-2 border-r border-stone-300 font-bold text-sm">
                            {sponsor} 様
                          </td>
                          <td className="p-2 border-r border-stone-300">{addr}</td>
                          <td className="p-2 border-r border-stone-300 font-mono">{phone}</td>
                          <td className="p-2 text-center text-stone-400">□</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
