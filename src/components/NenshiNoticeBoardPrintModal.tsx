import React, { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Printer, Settings2, Users, MapPin } from 'lucide-react';
import { Household, TempleProfile } from '../types';
import { getHouseholdSponsorName } from '../utils/memorialCalculator';
import { getHouseholdTempleMeta } from '../utils/templeUtils';

interface NenshiNoticeBoardPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  households: Household[];
  templeName?: string;
  templeInfo?: TempleProfile;
  temples?: TempleProfile[];
  initialMapFilter?: number | 'ALL';
}

interface NenshiMapSlot {
  mapNumber: number | null;
  label: string;
  households: {
    orderNumber: number;
    household: Household;
  }[];
}

export const NenshiNoticeBoardPrintModal: React.FC<NenshiNoticeBoardPrintModalProps> = ({
  isOpen,
  onClose,
  households,
  templeName = '寺院',
  templeInfo,
  temples = [],
  initialMapFilter = 'ALL',
}) => {
  const [title, setTitle] = useState<string>('年始・月廻り等 訪問巡回一覧');
  const [subtitle, setSubtitle] = useState<string>(
    '※ 交通事情や法務の進行により訪問時刻が前後する場合がございます。何卒ご了承のほどお願い申し上げます。'
  );
  const [customTempleName, setCustomTempleName] = useState<string>(templeName);
  const [customContact, setCustomContact] = useState<string>(
    templeInfo?.phone ? `TEL: ${templeInfo.phone}` : ''
  );
  const [footerNote, setFooterNote] = useState<string>(
    '※ 順番・予定に関するお問い合わせは寺務所までご連絡ください。'
  );
  const [pageSize, setPageSize] = useState<'A4' | 'A3'>('A4');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('landscape');
  const [columnsCount, setColumnsCount] = useState<number>(4);
  const [showSettings, setShowSettings] = useState<boolean>(false);

  const [selectedTempleFilter, setSelectedTempleFilter] = useState<string>('ALL');
  const [selectedMapFilter, setSelectedMapFilter] = useState<string>(
    initialMapFilter === 'ALL' ? 'ALL' : String(initialMapFilter)
  );
  const [showUnassigned, setShowUnassigned] = useState<boolean>(false);
  const [showAddress, setShowAddress] = useState<boolean>(true);
  const [showPhone, setShowPhone] = useState<boolean>(false);
  const [showTempleBadge, setShowTempleBadge] = useState<boolean>(true);

  const availableMapNumbers = useMemo(() => {
    const set = new Set<number>();
    households.forEach((h) => {
      if (h.nenshiMonthlyVisit && h.nenshiMapNumber && h.nenshiMapNumber > 0) {
        set.add(h.nenshiMapNumber);
      }
    });
    return Array.from(set).sort((a, b) => a - b);
  }, [households]);

  const mapSlots = useMemo<NenshiMapSlot[]>(() => {
    const mainTemple = temples.find((t) => t.isMain) || temples[0];
    const mainTempleId = mainTemple?.id || templeInfo?.id || 'temple-main';

    const list = households.filter((h) => {
      if (!h.nenshiMonthlyVisit) return false;
      if (!showUnassigned && !h.nenshiMapNumber) return false;
      if (selectedTempleFilter !== 'ALL') {
        const hTempleId = h.templeId || mainTempleId;
        if (hTempleId !== selectedTempleFilter) return false;
      }
      if (selectedMapFilter !== 'ALL') {
        if (selectedMapFilter === 'UNASSIGNED') {
          if (h.nenshiMapNumber) return false;
        } else {
          if (h.nenshiMapNumber !== Number(selectedMapFilter)) return false;
        }
      }
      return true;
    });

    const grouped = new Map<number, Household[]>();
    const unassigned: Household[] = [];

    list.forEach((h) => {
      if (h.nenshiMapNumber && h.nenshiMapNumber > 0) {
        if (!grouped.has(h.nenshiMapNumber)) grouped.set(h.nenshiMapNumber, []);
        grouped.get(h.nenshiMapNumber)!.push(h);
      } else {
        unassigned.push(h);
      }
    });

    const slots: NenshiMapSlot[] = Array.from(grouped.keys())
      .sort((a, b) => a - b)
      .map((mapNum) => {
        const items = grouped.get(mapNum)!;
        items.sort((a, b) => {
          const ordA = a.nenshiVisitOrder ?? 99999;
          const ordB = b.nenshiVisitOrder ?? 99999;
          if (ordA !== ordB) return ordA - ordB;
          return (a.tanagyoAddress || a.address || '').localeCompare(b.tanagyoAddress || b.address || '', 'ja');
        });
        return {
          mapNumber: mapNum,
          label: `マップ ${mapNum}`,
          households: items.map((h, i) => ({
            orderNumber: h.nenshiVisitOrder ?? i + 1,
            household: h,
          })),
        };
      });

    if (unassigned.length > 0 && (showUnassigned || selectedMapFilter === 'UNASSIGNED')) {
      unassigned.sort((a, b) =>
        (a.tanagyoAddress || a.address || '').localeCompare(b.tanagyoAddress || b.address || '', 'ja')
      );
      slots.push({
        mapNumber: null,
        label: 'マップ未割当',
        households: unassigned.map((h, i) => ({
          orderNumber: i + 1,
          household: h,
        })),
      });
    }

    return slots;
  }, [households, temples, templeInfo?.id, selectedTempleFilter, selectedMapFilter, showUnassigned]);

  const totalCount = useMemo(
    () => mapSlots.reduce((sum, s) => sum + s.households.length, 0),
    [mapSlots]
  );

  if (!isOpen) return null;

  const handlePrint = () => {
    window.print();
  };

  const modalContent = (
    <div className="fixed inset-0 z-[100] bg-black/75 flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:static print:bg-white print:p-0 print:block">
      <style>{`
        @media print {
          @page {
            size: ${pageSize} ${orientation};
            margin: 10mm;
          }
          body > *:not(.nenshi-print-portal-root) {
            display: none !important;
          }
          .no-print {
            display: none !important;
          }
          .notice-slot-box {
            break-inside: avoid;
            page-break-inside: avoid;
          }
        }
      `}</style>

      <div className="nenshi-print-portal-root bg-white w-full max-w-[1200px] max-h-[95vh] flex flex-col shadow-2xl border border-stone-800 print:max-w-none print:max-h-none print:shadow-none print:border-0">
        {/* Header Bar (No Print) */}
        <div className="bg-[#1A1A1A] text-white px-5 py-3 flex items-center justify-between border-b-2 border-[#D4AF37] no-print shrink-0">
          <div className="flex items-center space-x-2.5">
            <Printer className="w-5 h-5 text-[#D4AF37]" />
            <div>
              <h2 className="text-base font-serif font-bold tracking-wider">
                年始・月廻り等 訪問マップ 巡回表印刷（マップ別）
              </h2>
              <p className="text-[11px] text-stone-300 font-sans">
                マップ番号ごとに巡回順一覧を印刷できます（現在 {mapSlots.length} マップ / 計 {totalCount} 軒）
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={handlePrint}
              className="px-4 py-2 bg-[#D4AF37] hover:bg-[#c29f2f] text-[#1A1A1A] text-xs font-bold font-serif flex items-center space-x-1.5 shadow transition-colors cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>この内容で印刷</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-stone-400 hover:text-white hover:bg-stone-800 rounded transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Toolbar (No Print) */}
        <div className="bg-stone-100 border-b border-stone-300 p-3 text-xs space-y-2.5 no-print shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center space-x-1.5">
                <span className="font-bold text-stone-700 whitespace-nowrap">表題:</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="bg-white border border-stone-300 rounded px-2 py-1 text-xs text-stone-800 w-48 focus:outline-none focus:border-stone-600"
                />
              </div>

              <div className="flex items-center space-x-1.5">
                <MapPin className="w-3.5 h-3.5 text-indigo-700" />
                <span className="font-bold text-stone-700 whitespace-nowrap">マップ:</span>
                <select
                  value={selectedMapFilter}
                  onChange={(e) => setSelectedMapFilter(e.target.value)}
                  className="bg-white border border-stone-300 rounded px-2 py-1 text-xs text-stone-800 font-bold"
                >
                  <option value="ALL">全マップ（一括印刷）</option>
                  {availableMapNumbers.map((num) => (
                    <option key={num} value={String(num)}>
                      マップ {num} のみ
                    </option>
                  ))}
                  <option value="UNASSIGNED">未割当のみ</option>
                </select>
              </div>

              {temples && temples.length > 1 && (
                <div className="flex items-center space-x-1.5">
                  <span className="font-bold text-stone-700 whitespace-nowrap">寺院:</span>
                  <select
                    value={selectedTempleFilter}
                    onChange={(e) => setSelectedTempleFilter(e.target.value)}
                    className="bg-white border border-stone-300 rounded px-2 py-1 text-xs text-stone-800"
                  >
                    <option value="ALL">全寺院</option>
                    {temples.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.isMain ? `【本寺】${t.name}` : `【兼務】${t.name}`}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex items-center space-x-1.5">
                <span className="font-bold text-stone-700">用紙:</span>
                <select
                  value={`${pageSize}-${orientation}`}
                  onChange={(e) => {
                    const [ps, ori] = e.target.value.split('-');
                    setPageSize(ps as 'A4' | 'A3');
                    setOrientation(ori as 'portrait' | 'landscape');
                  }}
                  className="bg-white border border-stone-300 rounded px-2 py-1 text-xs"
                >
                  <option value="A4-landscape">A4 横</option>
                  <option value="A4-portrait">A4 縦</option>
                  <option value="A3-landscape">A3 横</option>
                  <option value="A3-portrait">A3 縦</option>
                </select>
              </div>

              <div className="flex items-center space-x-1.5">
                <span className="font-bold text-stone-700">列数:</span>
                <select
                  value={columnsCount}
                  onChange={(e) => setColumnsCount(Number(e.target.value))}
                  className="bg-white border border-stone-300 rounded px-2 py-1 text-xs"
                >
                  {[2, 3, 4, 5, 6].map((c) => (
                    <option key={c} value={c}>
                      {c}列
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className="px-2.5 py-1 bg-white hover:bg-stone-200 border border-stone-300 rounded text-xs font-bold text-stone-700 flex items-center gap-1 cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>詳細設定</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1 border-t border-stone-200">
            <label className="flex items-center gap-1 cursor-pointer font-bold text-stone-700">
              <input type="checkbox" checked={showAddress} onChange={(e) => setShowAddress(e.target.checked)} />
              <span>住所を表示</span>
            </label>
            <label className="flex items-center gap-1 cursor-pointer font-bold text-stone-700">
              <input type="checkbox" checked={showPhone} onChange={(e) => setShowPhone(e.target.checked)} />
              <span>電話番号を表示</span>
            </label>
            <label className="flex items-center gap-1 cursor-pointer font-bold text-stone-700">
              <input type="checkbox" checked={showUnassigned} onChange={(e) => setShowUnassigned(e.target.checked)} />
              <span>未割当世帯も含める</span>
            </label>
            {temples.length > 1 && (
              <label className="flex items-center gap-1 cursor-pointer font-bold text-stone-700">
                <input type="checkbox" checked={showTempleBadge} onChange={(e) => setShowTempleBadge(e.target.checked)} />
                <span>寺院バッジ表示</span>
              </label>
            )}
          </div>

          {showSettings && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-stone-200">
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="注記・サブタイトル"
                className="bg-white border border-stone-300 rounded px-2 py-1 text-xs sm:col-span-2"
              />
              <input
                type="text"
                value={customTempleName}
                onChange={(e) => setCustomTempleName(e.target.value)}
                placeholder="寺院名"
                className="bg-white border border-stone-300 rounded px-2 py-1 text-xs"
              />
              <input
                type="text"
                value={footerNote}
                onChange={(e) => setFooterNote(e.target.value)}
                placeholder="フッター注記"
                className="bg-white border border-stone-300 rounded px-2 py-1 text-xs sm:col-span-2"
              />
              <input
                type="text"
                value={customContact}
                onChange={(e) => setCustomContact(e.target.value)}
                placeholder="連絡先"
                className="bg-white border border-stone-300 rounded px-2 py-1 text-xs"
              />
            </div>
          )}
        </div>

        {/* Printable Sheet Content */}
        <div className="flex-1 overflow-y-auto p-6 bg-stone-200 print:p-0 print:bg-white print:overflow-visible">
          <div className="bg-white p-6 sm:p-8 shadow-md border border-stone-300 mx-auto max-w-[1100px] print:shadow-none print:border-0 print:p-0 print:max-w-none font-serif">
            {/* Sheet Header */}
            <div className="border-b-2 border-stone-900 pb-3 mb-5 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h1 className="text-2xl sm:text-3xl font-black text-stone-950 tracking-widest">
                  {title}
                </h1>
                {subtitle && (
                  <p className="text-xs text-stone-600 mt-1 font-sans">{subtitle}</p>
                )}
              </div>
              <div className="text-right font-sans">
                <div className="text-sm font-black text-stone-900">{customTempleName}</div>
                {customContact && <div className="text-xs text-stone-600">{customContact}</div>}
              </div>
            </div>

            {/* Map Slots */}
            {mapSlots.length === 0 ? (
              <div className="py-12 text-center text-stone-500 font-sans">
                <Users className="w-8 h-8 mx-auto mb-2 opacity-40" />
                <p className="text-sm font-bold">印刷対象の世帯がありません。</p>
              </div>
            ) : (
              <div className="space-y-5">
                {mapSlots.map((slot) => (
                  <div
                    key={slot.mapNumber ?? 'unassigned'}
                    className="notice-slot-box border-2 border-stone-800 rounded-xs overflow-hidden bg-white"
                  >
                    <div className="bg-stone-100/90 text-stone-900 px-4 py-2 flex flex-wrap items-center justify-between gap-2 border-b-2 border-stone-800">
                      <span className="text-lg sm:text-xl font-black tracking-widest text-stone-950">
                        【 {slot.label} 】
                      </span>
                      <span className="text-stone-600 font-sans text-xs font-bold">
                        （全 {slot.households.length} 軒）
                      </span>
                    </div>

                    <div
                      className="p-3 bg-white grid gap-2.5"
                      style={{
                        gridTemplateColumns: `repeat(${columnsCount}, minmax(0, 1fr))`,
                      }}
                    >
                      {slot.households.map((item, hIdx) => {
                        const h = item.household;
                        const sponsor = getHouseholdSponsorName(h);
                        const templeMeta = getHouseholdTempleMeta(h, temples, templeInfo);
                        const visitAddress = (h.tanagyoAddress || h.address || '').trim();
                        const phone = h.phone || h.mobile || '';
                        return (
                          <div
                            key={h.id || hIdx}
                            className="border border-stone-400 p-2 rounded-xs bg-white flex items-center justify-between gap-1.5"
                          >
                            <div className="w-7 h-7 bg-white border-2 border-stone-800 text-stone-950 text-xs font-black flex items-center justify-center rounded-xs shrink-0 font-sans">
                              {item.orderNumber}
                            </div>

                            <div className="flex-1 min-w-0 px-1 text-center">
                              <div className="text-[14px] font-black text-stone-950 tracking-wider truncate flex items-center justify-center gap-1">
                                <span>{sponsor || h.familyHead || '（氏名未登録）'}</span>
                                <span className="text-xs font-normal text-stone-600">様</span>
                                {showTempleBadge && temples && temples.length > 1 && (
                                  <span className="text-[9px] px-1 py-0.2 rounded-2xs border border-stone-400 bg-stone-100 text-stone-800 font-bold whitespace-nowrap">
                                    {templeMeta.shortBadgeLabel}
                                  </span>
                                )}
                              </div>
                              {showAddress && visitAddress && (
                                <div className="text-[9.5px] text-stone-500 truncate mt-0.5 font-sans">
                                  {visitAddress}
                                </div>
                              )}
                              {showPhone && phone && (
                                <div className="text-[9.5px] text-stone-600 font-mono truncate mt-0.5">
                                  TEL: {phone}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Footer */}
            <div className="pt-4 mt-6 border-t border-stone-800 flex items-center justify-between text-xs text-stone-600 font-sans">
              <span>{footerNote}</span>
              <span className="font-bold text-stone-800">{customTempleName}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
