/**
 * 年始・月廻り等訪問マップ巡回計画のメール用HTML表・テキスト生成ユーティリティ
 * マップ番号ごとにHTML表およびプレーンテキストを生成し、クリップボードへコピーします。
 */

import { Household, TempleInfo, TempleProfile } from '../types';
import { getHouseholdSponsorName } from './memorialCalculator';
import { getHouseholdSingleMapUrl, getNenshiRouteSegments } from './nenshiVisitAssignment';
import { copyHtmlToClipboard } from './tanagyoEmailUtils';

export { copyHtmlToClipboard };

export interface GenerateNenshiEmailOptions {
  mapNumber: number;
  households: Household[];
  templeInfo: TempleInfo;
  temples?: TempleProfile[];
}

function getTempleName(
  templeId: string | undefined,
  temples: TempleProfile[] = [],
  defaultName: string = ''
): string {
  if (!templeId) return defaultName;
  const found = temples.find((t) => t.id === templeId);
  return found?.name || defaultName;
}

/**
 * マップ毎のHTML形式の巡回表を生成する（メーラー貼付用）
 */
export function generateNenshiEmailHtml(options: GenerateNenshiEmailOptions): string {
  const { mapNumber, households, templeInfo, temples = [] } = options;

  const currentDateStr = new Date().toLocaleDateString('ja-JP', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const mainTempleName = templeInfo.mountainName
    ? `${templeInfo.mountainName} ${templeInfo.name}`
    : templeInfo.name;

  const routeSegments = getNenshiRouteSegments(households);

  let rowsHtml = '';
  households.forEach((h, idx) => {
    const orderNum = h.nenshiVisitOrder ?? idx + 1;
    const sponsorName = getHouseholdSponsorName(h) || h.familyHead || '檀家';
    const address = (h.tanagyoAddress || h.address || '住所未登録').trim();
    const templeName = getTempleName(h.templeId, temples, templeInfo.name);
    const mapUrl = getHouseholdSingleMapUrl(h);
    const phone = h.phone || h.mobile || '';

    const phoneLink = phone
      ? `<a href="tel:${phone.replace(/[^0-9]/g, '')}" style="color:#1d4ed8;text-decoration:none;font-weight:bold;font-family:monospace;">📞 ${phone}</a>`
      : `<span style="color:#9ca3af;">-</span>`;

    const hasPoint =
      (typeof h.latitude === 'number' && typeof h.longitude === 'number') ||
      (address && address !== '住所未登録');

    const mapBtn = hasPoint
      ? `<a href="${mapUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:4px 9px;background-color:#2563eb;color:#ffffff;text-decoration:none;font-size:11px;font-weight:bold;border-radius:3px;white-space:nowrap;">📍 地図を開く</a>`
      : `<span style="color:#9ca3af;font-size:11px;">住所未登録</span>`;

    rowsHtml += `
      <tr style="border-bottom:1px solid #e5e7eb;background-color:${idx % 2 === 0 ? '#ffffff' : '#f9fafb'};">
        <td style="padding:10px 8px;text-align:center;font-weight:bold;color:#8c2d19;font-size:13px;width:38px;border-right:1px solid #e5e7eb;vertical-align:middle;">
          <div style="width:26px;height:26px;line-height:26px;border-radius:50%;background-color:#faf7f0;border:1px solid #d4af37;text-align:center;margin:0 auto;font-size:12px;font-weight:900;">
            ${orderNum}
          </div>
        </td>
        <td style="padding:10px 10px;vertical-align:top;border-right:1px solid #e5e7eb;">
          <div style="font-size:14px;font-weight:bold;color:#111827;line-height:1.4;">
            ${sponsorName} <span style="font-size:12px;font-weight:normal;color:#4b5563;">様</span>
          </div>
          <div style="margin-top:3px;font-size:11px;color:#4b5563;">
            <span style="display:inline-block;background-color:#f3f4f6;border:1px solid #e5e7eb;padding:1px 5px;border-radius:2px;font-weight:bold;color:#374151;">
              ${templeName}
            </span>
          </div>
        </td>
        <td style="padding:10px 10px;vertical-align:top;border-right:1px solid #e5e7eb;font-size:12px;color:#374151;line-height:1.4;">
          <div style="color:#111827;margin-bottom:3px;">
            ${address}
          </div>
          <div>${mapBtn}</div>
        </td>
        <td style="padding:10px 10px;vertical-align:middle;text-align:left;font-size:12px;white-space:nowrap;">
          ${phoneLink}
        </td>
      </tr>
    `;
  });

  const routeLinksHtml =
    routeSegments.length > 0
      ? `
        <div style="margin-top:14px;padding:10px 12px;background-color:#eff6ff;border:1px solid #bfdbfe;border-radius:4px;">
          <div style="font-size:12px;font-weight:bold;color:#1e3a8a;margin-bottom:6px;">
            🧭 Googleマップ 巡回ルートリンク（全 ${households.length} 軒）
          </div>
          <div>
            ${routeSegments
              .map(
                (seg) => `
                  <a href="${seg.routeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin:3px 6px 3px 0;padding:5px 10px;background-color:#2563eb;color:#ffffff;text-decoration:none;font-size:11px;font-weight:bold;border-radius:3px;">
                    区間${seg.segmentIndex + 1}: ${seg.label}（${seg.startFamilyHead}様〜${seg.endFamilyHead}様）
                  </a>
                `
              )
              .join('')}
          </div>
        </div>
      `
      : '';

  return `
    <div style="font-family:'Hiragino Kaku Gothic ProN','Meiryo',sans-serif;max-width:680px;margin:0 auto;color:#1f2937;background-color:#ffffff;">
      <div style="background-color:#1a1a1a;color:#ffffff;padding:16px 20px;border-bottom:3px solid #d4af37;border-radius:4px 4px 0 0;">
        <div style="font-size:11px;color:#d4af37;font-weight:bold;letter-spacing:0.08em;margin-bottom:4px;">
          ${mainTempleName}
        </div>
        <div style="font-size:18px;font-weight:900;letter-spacing:0.04em;">
          年始・月廻り等 訪問マップ巡回計画（マップ ${mapNumber}）
        </div>
        <div style="margin-top:6px;font-size:12px;color:#e5e7eb;">
          巡回件数: <strong style="color:#d4af37;">${households.length} 軒</strong> ／ 作成日: ${currentDateStr}
        </div>
      </div>

      <div style="padding:14px 0;">
        <div style="border:1px solid #d1d5db;border-radius:4px;overflow:hidden;background-color:#ffffff;">
          <div style="background-color:#faf7f0;border-bottom:2px solid #d4af37;padding:8px 12px;">
            <span style="font-size:13px;font-weight:bold;color:#8c2d19;">
              🗺️ マップ ${mapNumber} 巡回順一覧（${households.length} 軒）
            </span>
          </div>
          <table style="width:100%;border-collapse:collapse;text-align:left;font-family:sans-serif;" cellpadding="0" cellspacing="0">
            <thead>
              <tr style="background-color:#f3f4f6;color:#374151;font-size:11px;border-bottom:1px solid #d1d5db;">
                <th style="padding:7px 6px;text-align:center;width:38px;border-right:1px solid #e5e7eb;">順</th>
                <th style="padding:7px 10px;border-right:1px solid #e5e7eb;">施主名</th>
                <th style="padding:7px 10px;border-right:1px solid #e5e7eb;">訪問先住所 / GoogleMap</th>
                <th style="padding:7px 10px;">電話番号</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
        ${routeLinksHtml}
      </div>

      <div style="border-top:1px solid #e5e7eb;padding-top:10px;font-size:11px;color:#6b7280;text-align:right;">
        ${mainTempleName}${templeInfo.phone ? ` ／ TEL: ${templeInfo.phone}` : ''}
      </div>
    </div>
  `.trim();
}

/**
 * マップ毎のプレーンテキスト形式の巡回表を生成する
 */
export function generateNenshiEmailPlainText(options: GenerateNenshiEmailOptions): string {
  const { mapNumber, households, templeInfo, temples = [] } = options;

  const mainTempleName = templeInfo.mountainName
    ? `${templeInfo.mountainName} ${templeInfo.name}`
    : templeInfo.name;

  const lines: string[] = [
    `【年始・月廻り等 訪問マップ巡回計画】マップ ${mapNumber}`,
    `${mainTempleName}（全 ${households.length} 軒）`,
    '========================================',
    '',
  ];

  households.forEach((h, idx) => {
    const orderNum = h.nenshiVisitOrder ?? idx + 1;
    const sponsorName = getHouseholdSponsorName(h) || h.familyHead || '檀家';
    const address = (h.tanagyoAddress || h.address || '住所未登録').trim();
    const templeName = getTempleName(h.templeId, temples, templeInfo.name);
    const phone = h.phone || h.mobile || '-';
    const mapUrl = getHouseholdSingleMapUrl(h);

    lines.push(`${orderNum}. ${sponsorName} 様 [${templeName}]`);
    lines.push(`   住所: ${address}`);
    lines.push(`   電話: ${phone}`);
    if ((typeof h.latitude === 'number' && typeof h.longitude === 'number') || address !== '住所未登録') {
      lines.push(`   地図: ${mapUrl}`);
    }
    lines.push('');
  });

  const routeSegments = getNenshiRouteSegments(households);
  if (routeSegments.length > 0) {
    lines.push('--- Googleマップ 巡回ルート ---');
    routeSegments.forEach((seg) => {
      lines.push(`区間${seg.segmentIndex + 1} (${seg.label} ${seg.startFamilyHead}様〜${seg.endFamilyHead}様):`);
      lines.push(seg.routeUrl);
    });
  }

  return lines.join('\n');
}
