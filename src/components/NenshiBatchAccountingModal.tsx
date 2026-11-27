import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  Coins,
  CheckCircle2,
  Calendar,
  FileText,
  Filter,
  Layers,
  AlertCircle,
} from 'lucide-react';
import { Household, Transaction, TempleInfo, TempleProfile, MasterOptions } from '../types';
import { getHouseholdSponsorName } from '../utils/memorialCalculator';

interface NenshiBatchAccountingModalProps {
  isOpen: boolean;
  onClose: () => void;
  households: Household[];
  templeInfo: TempleInfo;
  temples?: TempleProfile[];
  activeTempleId?: string;
  onAddBatchTransactions: (txs: Transaction[]) => void;
  masterOptions?: MasterOptions;
  templeMasterOptionsMap?: Record<string, MasterOptions>;
}

interface NenshiRowState {
  householdId: string;
  selected: boolean;
  mapNumber?: number;
  order?: number;
  familyHead: string;
  address: string;
  templeId?: string;
  templeName: string;
  amount: number;
  category: string;
  notes: string;
  date: string;
}

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const NenshiBatchAccountingModal: React.FC<NenshiBatchAccountingModalProps> = ({
  isOpen,
  onClose,
  households,
  templeInfo,
  temples = [],
  onAddBatchTransactions,
  masterOptions,
  templeMasterOptionsMap,
}) => {
  const [filterMap, setFilterMap] = useState<string>('ALL');
  const [filterTemple, setFilterTemple] = useState<string>('ALL');

  const incomeCategories = useMemo(() => {
    const catsSet = new Set<string>();
    if (filterTemple !== 'ALL') {
      const fromMap = templeMasterOptionsMap?.[filterTemple]?.incomeCategories;
      if (fromMap && fromMap.length > 0) fromMap.forEach((c) => c && catsSet.add(c.trim()));
      const foundTemple = temples.find((t) => t.id === filterTemple);
      const fromTemple = foundTemple?.masterOptions?.incomeCategories;
      if (fromTemple && fromTemple.length > 0) fromTemple.forEach((c) => c && catsSet.add(c.trim()));
    }
    if (catsSet.size === 0) {
      if (templeMasterOptionsMap) {
        Object.values(templeMasterOptionsMap).forEach((m) => {
          (m.incomeCategories || []).forEach((c) => c && catsSet.add(c.trim()));
        });
      }
      temples.forEach((t) => {
        (t.masterOptions?.incomeCategories || []).forEach((c) => c && catsSet.add(c.trim()));
      });
      (masterOptions?.incomeCategories || []).forEach((c) => c && catsSet.add(c.trim()));
      (templeInfo?.masterOptions?.incomeCategories || []).forEach((c) => c && catsSet.add(c.trim()));
    }
    return Array.from(catsSet).filter(Boolean);
  }, [masterOptions, templeInfo, filterTemple, templeMasterOptionsMap, temples]);

  const paymentMethodOptions = useMemo(() => {
    const paySet = new Set<string>();
    if (filterTemple !== 'ALL') {
      const fromMap = templeMasterOptionsMap?.[filterTemple]?.paymentMethods;
      if (fromMap && fromMap.length > 0) fromMap.forEach((p) => p && paySet.add(p.trim()));
    }
    if (paySet.size === 0) {
      if (templeMasterOptionsMap) {
        Object.values(templeMasterOptionsMap).forEach((m) => {
          (m.paymentMethods || []).forEach((p) => p && paySet.add(p.trim()));
        });
      }
      (masterOptions?.paymentMethods || []).forEach((p) => p && paySet.add(p.trim()));
      (templeInfo?.masterOptions?.paymentMethods || []).forEach((p) => p && paySet.add(p.trim()));
    }
    const list = Array.from(paySet).filter(Boolean);
    return list.length > 0 ? list : ['現金受付', 'QR受付時', '銀行振込', '郵便振替', 'その他'];
  }, [masterOptions, templeInfo, filterTemple, templeMasterOptionsMap]);

  const [batchCategory, setBatchCategory] = useState<string>('');
  const [batchNotes, setBatchNotes] = useState<string>('月参り御布施');
  const [batchDate, setBatchDate] = useState<string>(getTodayDateString());
  const [batchPaymentMethod, setBatchPaymentMethod] = useState<string>('現金受付');
  const [quickAmountInput, setQuickAmountInput] = useState<number>(3000);
  const [showCategoryPopup, setShowCategoryPopup] = useState<boolean>(false);
  const [popupTargetRowId, setPopupTargetRowId] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  const [rows, setRows] = useState<NenshiRowState[]>([]);

  useEffect(() => {
    if (!isOpen || incomeCategories.length === 0) return;
    if (incomeCategories.includes(batchCategory)) return;
    const preferred =
      incomeCategories.find((c) => c.includes('月参り') || c.includes('年始')) ||
      incomeCategories.find((c) => c === 'お布施' || c.includes('布施')) ||
      incomeCategories.find((c) => c.includes('供養')) ||
      incomeCategories[0];
    if (preferred) setBatchCategory(preferred);
  }, [isOpen, incomeCategories, batchCategory]);

  useEffect(() => {
    if (!isOpen || paymentMethodOptions.length === 0) return;
    if (!paymentMethodOptions.includes(batchPaymentMethod)) {
      setBatchPaymentMethod(paymentMethodOptions[0] || '現金受付');
    }
  }, [isOpen, paymentMethodOptions, batchPaymentMethod]);

  const getCleanTempleName = (tId?: string): string => {
    const mainTemple = temples.find((t) => t.isMain) || temples[0];
    const mainTempleId = mainTemple?.id || templeInfo.id || 'temple-main';
    const targetId = tId || mainTempleId;
    const found = temples.find((t) => t.id === targetId);
    return found?.name || templeInfo.name || '自寺';
  };

  useEffect(() => {
    if (!isOpen) {
      setRows([]);
      setFeedbackBanner(null);
      return;
    }

    const nenshiList = households.filter((h) => !!h.nenshiMonthlyVisit);
    const sorted = [...nenshiList].sort((a, b) => {
      const mapA = a.nenshiMapNumber ?? 99999;
      const mapB = b.nenshiMapNumber ?? 99999;
      if (mapA !== mapB) return mapA - mapB;
      const ordA = a.nenshiVisitOrder ?? 99999;
      const ordB = b.nenshiVisitOrder ?? 99999;
      if (ordA !== ordB) return ordA - ordB;
      return (a.familyHead || '').localeCompare(b.familyHead || '', 'ja');
    });

    const initialCategory =
      incomeCategories.find((c) => c.includes('月参り') || c.includes('年始')) ||
      incomeCategories.find((c) => c === 'お布施' || c.includes('布施')) ||
      incomeCategories[0] ||
      '';

    const today = getTodayDateString();
    const initialRows: NenshiRowState[] = sorted.map((h) => ({
      householdId: h.id,
      selected: false,
      mapNumber: h.nenshiMapNumber,
      order: h.nenshiVisitOrder,
      familyHead: getHouseholdSponsorName(h) || h.familyHead,
      address: (h.tanagyoAddress || h.address || '住所未登録').trim(),
      templeId: h.templeId,
      templeName: getCleanTempleName(h.templeId),
      amount: 3000,
      category: initialCategory,
      notes: batchNotes || '月参り御布施',
      date: batchDate || today,
    }));

    setRows((prev) => {
      if (prev.length === 0) return initialRows;
      const prevMap = new Map(prev.map((r) => [r.householdId, r]));
      return initialRows.map((row) => {
        const old = prevMap.get(row.householdId);
        return old
          ? {
              ...row,
              selected: old.selected,
              amount: old.amount,
              category: old.category,
              notes: old.notes,
              date: old.date,
            }
          : row;
      });
    });
  }, [isOpen, households]);

  const mapFilterOptions = useMemo(() => {
    const nums = new Set<number>();
    let hasUnassigned = false;
    rows.forEach((r) => {
      if (r.mapNumber) nums.add(r.mapNumber);
      else hasUnassigned = true;
    });
    return {
      numbers: Array.from(nums).sort((a, b) => a - b),
      hasUnassigned,
    };
  }, [rows]);

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (filterMap !== 'ALL') {
        if (filterMap === 'UNASSIGNED') {
          if (r.mapNumber) return false;
        } else if (r.mapNumber !== Number(filterMap)) {
          return false;
        }
      }
      if (filterTemple !== 'ALL' && (r.templeId || 'temple-main') !== filterTemple) return false;
      return true;
    });
  }, [rows, filterMap, filterTemple]);

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);
  const totalSelectedAmount = useMemo(
    () => selectedRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
    [selectedRows]
  );

  const isAllVisibleSelected =
    filteredRows.length > 0 && filteredRows.every((r) => r.selected);

  const handleToggleSelectAll = (checked: boolean) => {
    const visibleIds = new Set(filteredRows.map((r) => r.householdId));
    setRows((prev) =>
      prev.map((r) => (visibleIds.has(r.householdId) ? { ...r, selected: checked } : r))
    );
  };

  const handleBatchCategoryChange = (newCat: string) => {
    setBatchCategory(newCat);
    setRows((prev) => prev.map((r) => ({ ...r, category: newCat })));
  };

  const handleApplyBatchNotesToAll = () => {
    setRows((prev) => prev.map((r) => ({ ...r, notes: batchNotes })));
  };

  const handleApplyBatchDateToAll = (newDate: string) => {
    setBatchDate(newDate);
    setRows((prev) => prev.map((r) => ({ ...r, date: newDate })));
  };

  const handleApplyBatchAmount = (amt: number) => {
    setRows((prev) => prev.map((r) => (r.selected ? { ...r, amount: amt } : r)));
  };

  const handleResetSelection = () => {
    setRows((prev) => prev.map((r) => ({ ...r, selected: false })));
  };

  const handleExecuteSave = () => {
    setFeedbackBanner(null);
    if (selectedRows.length === 0) {
      setFeedbackBanner({ type: 'error', text: '計上する世帯を1件以上チェックしてください。' });
      return;
    }

    const invalidAmt = selectedRows.find((r) => !r.amount || r.amount <= 0);
    if (invalidAmt) {
      setFeedbackBanner({
        type: 'error',
        text: `「${invalidAmt.familyHead} 様」の金額が0円以下です。金額を入力してください。`,
      });
      return;
    }

    const nowTs = Date.now();
    const txs: Transaction[] = selectedRows.map((row, idx) => {
      const txDate = row.date || batchDate || getTodayDateString();
      const seqNum = String(idx + 1).padStart(4, '0');
      const compactDate = txDate.replace(/-/g, '').slice(2);
      const receiptNumber = `月-${compactDate}-${seqNum}`;
      const mainTemple = temples.find((t) => t.isMain) || temples[0];
      const finalTempleId = row.templeId || mainTemple?.id || templeInfo.id || 'temple-main';
      const resolvedCat = (row.category || batchCategory || incomeCategories[0] || '').trim();

      return {
        id: `tx-nenshi-${nowTs}-${idx}`,
        templeId: finalTempleId,
        date: txDate,
        type: '収入',
        category: resolvedCat,
        amount: Number(row.amount),
        householdId: row.householdId,
        paymentMethod: batchPaymentMethod,
        payerName: row.familyHead,
        notes: row.notes || batchNotes || '月参り御布施',
        receiptNumber,
      };
    });

    onAddBatchTransactions(txs);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 font-sans">
      <div className="bg-white w-full max-w-6xl max-h-[94vh] flex flex-col border-2 border-[#1A1A1A] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="bg-[#1A1A1A] text-white px-5 py-3.5 flex items-center justify-between border-b-2 border-[#D4AF37] shrink-0">
          <div className="flex items-center gap-2.5">
            <Coins className="w-5 h-5 text-[#D4AF37]" />
            <div>
              <h2 className="text-base sm:text-lg font-serif font-bold tracking-wider">
                年始・月廻り等 会計一括入力（出納帳へ一括計上）
              </h2>
              <p className="text-[11px] text-gray-300">
                マップ番号・訪問順番順に一覧表示します。受領を確認した世帯にチェックを入れて一括計上してください。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-gray-400 hover:text-white hover:bg-gray-800 rounded-xs cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Batch Controls */}
        <div className="bg-[#FAF7F0] border-b border-[#D1CEC7] p-4 space-y-3 shrink-0 text-xs">
          {feedbackBanner && (
            <div
              className={`px-3 py-2 rounded-xs font-bold flex items-center gap-2 border ${
                feedbackBanner.type === 'error'
                  ? 'bg-red-50 border-red-300 text-red-800'
                  : 'bg-emerald-50 border-emerald-300 text-emerald-800'
              }`}
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{feedbackBanner.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            {/* 勘定科目 */}
            <div className="md:col-span-3 space-y-1">
              <label className="font-black text-gray-700 block">勘定科目（一括適用）</label>
              <div className="flex items-center gap-1">
                <select
                  value={batchCategory}
                  onChange={(e) => handleBatchCategoryChange(e.target.value)}
                  className="flex-1 bg-white border border-gray-300 px-2 py-1.5 font-bold rounded-xs"
                >
                  {incomeCategories.length === 0 && <option value="">（マスタ未設定）</option>}
                  {incomeCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setPopupTargetRowId(null);
                    setShowCategoryPopup(true);
                  }}
                  className="p-1.5 bg-white hover:bg-amber-50 text-indigo-800 border border-gray-300 rounded-xs cursor-pointer"
                  title="勘定科目一覧から選択"
                >
                  <Layers className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 摘要 */}
            <div className="md:col-span-4 space-y-1">
              <label className="font-black text-gray-700 flex items-center gap-1">
                <FileText className="w-3.5 h-3.5 text-indigo-700" />
                <span>摘要（一括適用）</span>
              </label>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={batchNotes}
                  onChange={(e) => setBatchNotes(e.target.value)}
                  className="flex-1 bg-white border border-gray-300 px-2 py-1.5 font-bold rounded-xs"
                  placeholder="例: 月参り御布施 / 年始回り御布施"
                />
                <button
                  type="button"
                  onClick={handleApplyBatchNotesToAll}
                  className="px-2.5 py-1.5 bg-indigo-900 hover:bg-indigo-800 text-white font-bold rounded-xs whitespace-nowrap cursor-pointer"
                >
                  全行反映
                </button>
              </div>
              <div className="flex items-center gap-1 flex-wrap">
                {['月参り御布施', '年始回り御布施', '年始・月参り供養料'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setBatchNotes(preset);
                      setRows((prev) => prev.map((r) => ({ ...r, notes: preset })));
                    }}
                    className="px-1.5 py-0.5 bg-white hover:bg-indigo-50 border border-gray-300 text-[10px] font-bold text-gray-700 rounded-xs cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* 入金計上日 & 納入方法 */}
            <div className="md:col-span-2 space-y-1">
              <label className="font-black text-gray-700 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-indigo-700" />
                <span>計上日</span>
              </label>
              <input
                type="date"
                value={batchDate}
                onChange={(e) => handleApplyBatchDateToAll(e.target.value)}
                className="w-full bg-white border border-gray-300 px-2 py-1.5 font-mono font-bold rounded-xs"
              />
              <select
                value={batchPaymentMethod}
                onChange={(e) => setBatchPaymentMethod(e.target.value)}
                className="w-full bg-white border border-gray-300 px-2 py-1 text-[11px] font-bold rounded-xs"
              >
                {paymentMethodOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>

            {/* 金額クイックセット */}
            <div className="md:col-span-3 space-y-1">
              <label className="font-black text-gray-700 block">選択行へ金額一括セット</label>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  step="1000"
                  value={quickAmountInput}
                  onChange={(e) => setQuickAmountInput(Number(e.target.value))}
                  className="w-24 bg-white border border-gray-300 px-2 py-1.5 font-mono font-bold text-right rounded-xs"
                />
                <button
                  type="button"
                  onClick={() => handleApplyBatchAmount(quickAmountInput)}
                  className="px-2.5 py-1.5 bg-[#1A1A1A] hover:bg-gray-800 text-[#D4AF37] font-bold rounded-xs cursor-pointer whitespace-nowrap"
                >
                  選択行に適用
                </button>
              </div>
              <div className="flex items-center gap-1 flex-wrap">
                {[2000, 3000, 5000, 10000].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => {
                      setQuickAmountInput(amt);
                      handleApplyBatchAmount(amt);
                    }}
                    className="px-1.5 py-0.5 bg-white hover:bg-amber-50 border border-gray-300 text-[10px] font-mono font-bold text-gray-800 rounded-xs cursor-pointer"
                  >
                    ¥{amt.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Filters Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#D1CEC7]">
            <div className="flex flex-wrap items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-gray-500" />
              <select
                value={filterMap}
                onChange={(e) => setFilterMap(e.target.value)}
                className="bg-white border border-gray-300 font-bold px-2 py-1 rounded-xs"
              >
                <option value="ALL">全マップ（一括表示）</option>
                {mapFilterOptions.numbers.map((num) => (
                  <option key={num} value={String(num)}>
                    マップ {num}
                  </option>
                ))}
                {mapFilterOptions.hasUnassigned && <option value="UNASSIGNED">マップ未割当</option>}
              </select>

              {temples && temples.length > 1 && (
                <select
                  value={filterTemple}
                  onChange={(e) => setFilterTemple(e.target.value)}
                  className="bg-white border border-gray-300 font-bold px-2 py-1 rounded-xs"
                >
                  <option value="ALL">全寺院（合算）</option>
                  {temples.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={handleResetSelection}
                disabled={!rows.some((r) => r.selected)}
                className="px-3 py-1 border border-indigo-800 text-indigo-900 bg-white font-bold rounded-xs disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                チェックをリセット
              </button>
            </div>

            <div className="text-gray-600 font-bold">
              表示件数: <strong className="text-black">{filteredRows.length}</strong> 軒
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-y-auto p-4">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-[#FAF7F0] sticky top-0 z-10 border-b-2 border-gray-300">
              <tr className="text-gray-700 font-black">
                <th className="p-2 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={isAllVisibleSelected}
                    onChange={(e) => handleToggleSelectAll(e.target.checked)}
                    className="rounded-xs cursor-pointer"
                    title="表示中の全世帯を選択/解除"
                  />
                </th>
                <th className="p-2 w-24 text-center">マップ番号</th>
                <th className="p-2 w-14 text-center">順番</th>
                <th className="p-2 w-36">施主名</th>
                <th className="p-2 w-24">所属寺院</th>
                <th className="p-2 w-32">計上日</th>
                <th className="p-2 w-32">勘定科目</th>
                <th className="p-2 min-w-[130px]">住所</th>
                <th className="p-2 w-28 text-right">金額 (円)</th>
                <th className="p-2 min-w-[140px]">個別摘要</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="p-8 text-center text-gray-500 font-bold">
                    条件に一致する年始・月参り対象世帯がありません。
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr
                    key={row.householdId}
                    className={`hover:bg-indigo-50/40 transition-colors ${
                      row.selected ? 'bg-indigo-50/20' : 'opacity-75 bg-white'
                    }`}
                  >
                    <td className="p-2 text-center">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={() =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.householdId === row.householdId ? { ...r, selected: !r.selected } : r
                            )
                          )
                        }
                        className="rounded-xs cursor-pointer"
                      />
                    </td>
                    <td className="p-2 text-center font-bold">
                      {row.mapNumber ? (
                        <span className="px-2 py-0.5 bg-indigo-100 text-indigo-900 border border-indigo-200 rounded-xs font-mono">
                          マップ {row.mapNumber}
                        </span>
                      ) : (
                        <span className="text-gray-400">未割当</span>
                      )}
                    </td>
                    <td className="p-2 text-center font-mono font-bold text-gray-700">
                      {row.order ?? '-'}
                    </td>
                    <td className="p-2 font-black text-sm text-[#1A1A1A]">{row.familyHead} 様</td>
                    <td className="p-2 text-gray-600">
                      <span className="bg-gray-100 px-1.5 py-0.5 rounded-xs border border-gray-200">
                        {row.templeName}
                      </span>
                    </td>
                    <td className="p-2">
                      <input
                        type="date"
                        value={row.date}
                        disabled={!row.selected}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.householdId === row.householdId ? { ...r, date: e.target.value } : r
                            )
                          )
                        }
                        className={`w-full px-1.5 py-1 border font-mono text-[11px] rounded-xs ${
                          row.selected
                            ? 'bg-white border-gray-300 text-gray-800'
                            : 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                        }`}
                      />
                    </td>
                    <td className="p-2">
                      <div className="flex items-center gap-1">
                        <select
                          value={row.category || batchCategory}
                          disabled={!row.selected}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((r) =>
                                r.householdId === row.householdId
                                  ? { ...r, category: e.target.value }
                                  : r
                              )
                            )
                          }
                          className={`flex-1 min-w-0 px-1.5 py-1 border font-bold text-xs rounded-xs ${
                            row.selected
                              ? 'bg-white border-gray-300 text-gray-800'
                              : 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                          }`}
                        >
                          {incomeCategories.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                          {!incomeCategories.includes(row.category || batchCategory) && (
                            <option value={row.category || batchCategory}>
                              {row.category || batchCategory}
                            </option>
                          )}
                        </select>
                        {row.selected && (
                          <button
                            type="button"
                            onClick={() => {
                              setPopupTargetRowId(row.householdId);
                              setShowCategoryPopup(true);
                            }}
                            className="p-1 bg-white hover:bg-amber-50 text-indigo-800 border border-gray-300 rounded-xs cursor-pointer shrink-0"
                          >
                            <Layers className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="p-2 text-gray-600 truncate max-w-[180px]" title={row.address}>
                      {row.address}
                    </td>
                    <td className="p-2 text-right">
                      <div className="relative">
                        <span className="absolute left-2 top-1.5 text-gray-400 font-bold">¥</span>
                        <input
                          type="number"
                          step="1000"
                          value={row.amount || ''}
                          disabled={!row.selected}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((r) =>
                                r.householdId === row.householdId
                                  ? { ...r, amount: Number(e.target.value) }
                                  : r
                              )
                            )
                          }
                          className={`w-full text-right pl-6 pr-2 py-1 border font-mono font-bold rounded-xs ${
                            row.selected
                              ? 'bg-white border-gray-300 text-[#1A1A1A]'
                              : 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                          }`}
                        />
                      </div>
                    </td>
                    <td className="p-2">
                      <input
                        type="text"
                        value={row.notes}
                        disabled={!row.selected}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((r) =>
                              r.householdId === row.householdId ? { ...r, notes: e.target.value } : r
                            )
                          )
                        }
                        className={`w-full px-2 py-1 border font-bold text-xs rounded-xs ${
                          row.selected
                            ? 'bg-white border-gray-300 text-gray-800'
                            : 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed'
                        }`}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Footer */}
        <div className="bg-[#FAF7F0] border-t-2 border-[#D1CEC7] px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-4">
            <div className="text-xs text-gray-600">
              計上対象: <strong className="text-sm font-black text-indigo-900">{selectedRows.length}</strong> 件 / 全{rows.length}件
            </div>
            <div className="text-sm text-gray-800">
              合計金額: <strong className="text-lg font-black text-[#1A1A1A] font-mono">¥{totalSelectedAmount.toLocaleString()}</strong>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-gray-300 bg-white hover:bg-gray-100 text-gray-700 font-bold text-xs rounded-xs cursor-pointer"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={handleExecuteSave}
              disabled={selectedRows.length === 0}
              className="px-5 py-2 bg-indigo-900 hover:bg-indigo-800 text-white font-black text-xs rounded-xs flex items-center gap-1.5 shadow disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4 text-[#D4AF37]" />
              <span>選択した {selectedRows.length} 件を出納帳に一括登録</span>
            </button>
          </div>
        </div>
      </div>

      {/* Category Selection Popup */}
      {showCategoryPopup && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border-2 border-[#1A1A1A] max-w-md w-full p-4 shadow-xl space-y-3">
            <div className="flex items-center justify-between border-b border-gray-200 pb-2">
              <h3 className="text-sm font-black text-[#1A1A1A]">
                {popupTargetRowId ? 'この世帯の勘定科目を選択' : '全行に適用する勘定科目を選択'}
              </h3>
              <button
                type="button"
                onClick={() => setShowCategoryPopup(false)}
                className="text-gray-500 hover:text-black cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 max-h-64 overflow-y-auto">
              {incomeCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    if (popupTargetRowId) {
                      setRows((prev) =>
                        prev.map((r) =>
                          r.householdId === popupTargetRowId ? { ...r, category: cat } : r
                        )
                      );
                    } else {
                      handleBatchCategoryChange(cat);
                    }
                    setShowCategoryPopup(false);
                  }}
                  className="px-3 py-2 text-xs font-bold text-left border border-gray-300 hover:bg-indigo-50 hover:border-indigo-500 rounded-xs cursor-pointer"
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
