import React, { useState, useMemo } from 'react';
import {
  MapPin,
  Phone,
  Navigation,
  ExternalLink,
  Mail,
  ChevronDown,
  X,
  Check,
  Compass,
} from 'lucide-react';
import { Household, TempleProfile, TempleInfo } from '../../types';
import { getHouseholdSponsorName } from '../../utils/memorialCalculator';
import { getHouseholdTempleMeta } from '../../utils/templeUtils';
import {
  getHouseholdSingleMapUrl,
  getNenshiRouteSegments,
} from '../../utils/nenshiVisitAssignment';
import { getNenshiMapColor } from '../NenshiPatronMapModal';
import { NenshiEmailModal } from '../NenshiEmailModal';

interface MobileNenshiViewProps {
  households: Household[];
  temples?: TempleProfile[];
  templeInfo: TempleInfo;
}

export const MobileNenshiView: React.FC<MobileNenshiViewProps> = ({
  households,
  temples = [],
  templeInfo,
}) => {
  const [selectedMap, setSelectedMap] = useState<string>('ALL');
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [emailModalMap, setEmailModalMap] = useState<number | null>(null);

  const assignedHouseholds = useMemo(() => {
    return households.filter((h) => !!h.nenshiMonthlyVisit && !!h.nenshiMapNumber);
  }, [households]);

  const mapGroups = useMemo(() => {
    const grouped = new Map<number, Household[]>();
    assignedHouseholds.forEach((h) => {
      const m = h.nenshiMapNumber!;
      if (!grouped.has(m)) grouped.set(m, []);
      grouped.get(m)!.push(h);
    });

    return Array.from(grouped.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([mapNumber, list]) => {
        const sorted = [...list].sort((a, b) => {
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
  }, [assignedHouseholds]);

  const visibleGroups = useMemo(() => {
    if (selectedMap === 'ALL') return mapGroups;
    const targetNum = Number(selectedMap);
    return mapGroups.filter((g) => g.mapNumber === targetNum);
  }, [mapGroups, selectedMap]);

  const emailModalHouseholds = useMemo(() => {
    if (emailModalMap === null) return [];
    const found = mapGroups.find((g) => g.mapNumber === emailModalMap);
    return found ? found.households : [];
  }, [emailModalMap, mapGroups]);

  return (
    <div className="p-3 pb-24 space-y-3 bg-[#FAF8F5]">
      {/* Filter Header */}
      <div className="bg-white border border-[#D1CEC7] p-3 rounded-xs shadow-2xs space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Compass className="w-4 h-4 text-indigo-800" />
            <h2 className="text-sm font-serif font-black text-[#1A1A1A]">
              年始・月廻り等 訪問マップ
            </h2>
          </div>
          <span className="text-[11px] font-bold text-indigo-900 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-xs">
            全 {assignedHouseholds.length} 軒 / {mapGroups.length} マップ
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowMapPicker(true)}
          className="w-full py-2 px-3 bg-[#FAF7F0] border border-[#D1CEC7] rounded-xs flex items-center justify-between text-xs font-bold text-[#1A1A1A] cursor-pointer"
        >
          <span>
            表示マップ:{' '}
            <strong className="text-indigo-900">
              {selectedMap === 'ALL' ? '全マップ表示' : `マップ ${selectedMap}`}
            </strong>
          </span>
          <ChevronDown className="w-4 h-4 text-gray-500" />
        </button>
      </div>

      {/* Empty State */}
      {visibleGroups.length === 0 ? (
        <div className="bg-white border border-[#D1CEC7] p-8 text-center rounded-xs space-y-2">
          <MapPin className="w-8 h-8 mx-auto text-gray-300" />
          <p className="text-sm font-bold text-gray-600">
            割当済みの年始・月廻り訪問マップがありません
          </p>
          <p className="text-xs text-gray-500 leading-relaxed">
            PC版の「法事・予約・カレンダー → 年始、月廻り等訪問マップ」からマップ番号と順番を設定するとここに表示されます。
          </p>
        </div>
      ) : (
        visibleGroups.map((group) => {
          const mapColor = getNenshiMapColor(group.mapNumber);
          return (
            <div
              key={group.mapNumber}
              className="bg-white border border-[#D1CEC7] rounded-xs shadow-xs overflow-hidden"
            >
              {/* Map Group Header */}
              <div
                className="px-3 py-2.5 border-b-2 flex items-center justify-between gap-2"
                style={{
                  backgroundColor: `${mapColor}14`,
                  borderBottomColor: mapColor,
                }}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="px-2 py-0.5 text-white font-mono font-black text-xs rounded-xs"
                    style={{ backgroundColor: mapColor }}
                  >
                    マップ {group.mapNumber}
                  </span>
                  <span className="text-xs font-bold text-[#333333]">
                    {group.households.length} 軒
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setEmailModalMap(group.mapNumber)}
                  className="px-2.5 py-1 bg-indigo-900 text-white text-[11px] font-bold rounded-xs flex items-center gap-1 cursor-pointer"
                >
                  <Mail className="w-3 h-3 text-[#D4AF37]" />
                  <span>メール用コピー</span>
                </button>
              </div>

              {/* Route Links Bar */}
              {group.routeSegments.length > 0 && (
                <div className="px-3 py-2 bg-blue-50/70 border-b border-blue-200 space-y-1.5">
                  <div className="text-[11px] font-bold text-blue-900 flex items-center gap-1">
                    <Navigation className="w-3.5 h-3.5" />
                    <span>Googleマップ 巡回ルート</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {group.routeSegments.map((seg) => (
                      <a
                        key={seg.segmentIndex}
                        href={seg.routeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 bg-blue-600 text-white text-[11px] font-bold rounded-xs inline-flex items-center gap-1 shadow-2xs"
                      >
                        <span>
                          {group.routeSegments.length > 1
                            ? `区間${seg.segmentIndex + 1} (${seg.label})`
                            : `ルートを開く (${seg.label})`}
                        </span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {/* Ordered Household Cards */}
              <div className="divide-y divide-gray-200">
                {group.households.map((h, idx) => {
                  const sponsor = getHouseholdSponsorName(h) || h.familyHead;
                  const addr = (h.tanagyoAddress || h.address || '住所未登録').trim();
                  const phone = h.phone || h.mobile || '';
                  const mapUrl = getHouseholdSingleMapUrl(h);
                  const templeMeta = getHouseholdTempleMeta(h, temples, templeInfo);

                  return (
                    <div key={h.id} className="p-3 space-y-2">
                      <div className="flex items-start gap-2.5">
                        <div
                          className="w-7 h-7 rounded-full text-white font-mono font-black text-xs flex items-center justify-center shrink-0 mt-0.5"
                          style={{ backgroundColor: mapColor }}
                        >
                          {h.nenshiVisitOrder ?? idx + 1}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-base font-black text-[#1A1A1A]">
                              {sponsor} 様
                            </span>
                            {temples.length > 1 && (
                              <span className="px-1.5 py-0.2 bg-stone-100 border border-stone-300 text-[10px] font-bold text-stone-700 rounded-xs">
                                {templeMeta.shortBadgeLabel}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#555555] mt-0.5 leading-snug">
                            {addr}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-0.5">
                        {phone ? (
                          <a
                            href={`tel:${phone.replace(/[^0-9]/g, '')}`}
                            className="py-2 px-2.5 bg-emerald-50 border border-emerald-300 text-emerald-900 rounded-xs text-xs font-bold flex items-center justify-center gap-1.5"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            <span className="font-mono truncate">{phone}</span>
                          </a>
                        ) : (
                          <div className="py-2 px-2.5 bg-gray-50 border border-gray-200 text-gray-400 rounded-xs text-xs text-center">
                            電話未登録
                          </div>
                        )}

                        <a
                          href={mapUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="py-2 px-2.5 bg-blue-600 text-white rounded-xs text-xs font-bold flex items-center justify-center gap-1.5"
                        >
                          <MapPin className="w-3.5 h-3.5" />
                          <span>地図を開く</span>
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}

      {/* Map Picker Bottom Sheet */}
      {showMapPicker && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end justify-center">
          <div className="bg-white w-full max-w-lg rounded-t-xl overflow-hidden shadow-2xl">
            <div className="px-4 py-3 bg-[#1A1A1A] text-white flex items-center justify-between">
              <span className="text-sm font-bold">表示するマップを選択</span>
              <button
                type="button"
                onClick={() => setShowMapPicker(false)}
                className="p-1 text-gray-300 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-gray-200">
              <button
                type="button"
                onClick={() => {
                  setSelectedMap('ALL');
                  setShowMapPicker(false);
                }}
                className="w-full px-4 py-3 text-left text-sm font-bold flex items-center justify-between hover:bg-gray-50 cursor-pointer"
              >
                <span>全マップ表示（{assignedHouseholds.length} 軒）</span>
                {selectedMap === 'ALL' && <Check className="w-4 h-4 text-indigo-800" />}
              </button>
              {mapGroups.map((g) => (
                <button
                  key={g.mapNumber}
                  type="button"
                  onClick={() => {
                    setSelectedMap(String(g.mapNumber));
                    setShowMapPicker(false);
                  }}
                  className="w-full px-4 py-3 text-left text-sm font-bold flex items-center justify-between hover:bg-gray-50 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <span
                      className="w-3 h-3 rounded-full inline-block"
                      style={{ backgroundColor: getNenshiMapColor(g.mapNumber) }}
                    />
                    <span>
                      マップ {g.mapNumber}（{g.households.length} 軒）
                    </span>
                  </span>
                  {selectedMap === String(g.mapNumber) && (
                    <Check className="w-4 h-4 text-indigo-800" />
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Email Copy Modal */}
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
    </div>
  );
};
