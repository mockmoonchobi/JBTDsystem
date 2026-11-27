import { CHECK_SLOTS, CHECK_HEADERS, CHECK_LABEL_HEADERS, checkKey, checkLabelKey, readHouseholdChecks, readCheckLabels } from '../utils/householdChecks';
import { NENSHI_HEADERS, parseNenshiVisitFlag, parsePositiveInt } from '../utils/nenshiVisitAssignment';
import { createSyncYield } from '../utils/syncResponsiveness';
import { waitForSheetsQuota, recordSheetsQuota } from '../utils/sheetsQuota';
import { RESERVATION_DETAILS_HEADER, serializeReservationDetails, parseReservationDetails } from '../utils/reservationSheetDetails';
import { guardSheetsMutation, maintenanceClient } from '../utils/historyMaintenance';
import { isMaintenanceSheet } from '../utils/historyMaintenancePlan';
import { auditForExport, getLocalAuditRevision } from '../utils/pendingAudit';
import { parseNoticeTemplatePaperType, formatNoticeTemplatePaperType } from '../utils/noticeTemplateUtils';
import { readAllSheetData } from '../utils/sheetsReadSafety';
import { isDanmuPriest, parseDanmuFlag, shouldRegisterChiefPriest } from '../utils/priestColorUtils';
import { resolveExportSheetName } from '../utils/sheetsExportUtils';
import { SheetsExportCache } from '../utils/sheetsExportCache';

const sheetsExportCache = new SheetsExportCache();
import { 
  Household, 
  PastRecord, 
  MemorialService, 
  Transaction, 
  TempleInfo, 
  TempleProfile, 
  MasterOptions, 
  FamilyMember, 
  TempleTodo, 
  TodoCategory,
  TempleAnnualEvent,
  Priest,
  DeletedRecordEntry,
  BatchAccountingData,
  BatchAccountingConfig,
  DisasterMemorialEvent
} from '../types';
import { INITIAL_MASTER_OPTIONS, EMPTY_MASTER_OPTIONS, INITIAL_TEMPLE_INFO } from '../data/initialData';
import { 
  getSavedNoticeTemplates, 
  saveNoticeTemplates, 
  getAllSavedNoticeTemplates,
  saveAllNoticeTemplates,
  NoticeTemplateItem,
  DEFAULT_HIGAN_TEMPLATE, 
  DEFAULT_NIIBON_TEMPLATE, 
  normalizeDateInput, 
  normalizeFurigana 
} from '../utils/memorialCalculator';
import { 
  mergeMasterOptionsWithData, 
  getTempleMasterOptions 
} from '../utils/masterOptionsUtils';
import { normalizeAuditDate, normalizeAuditTime, getCurrentAuditFields } from '../utils/auditUtils';
import { sanitizeAppDataset } from '../utils/sanitizeDataUtils';
import { loadDeletedRecordsLog, MAX_DELETED_LOG_LENGTH, normalizeLogOperator } from '../utils/deletedRecordsLog';
import { formatGoogleSheetDiffCell, parseGoogleSheetDiffCell } from '../utils/diffUtils';
import { 
  getSavedBatchAccountingData, 
  getSavedBatchAccountingConfig,
  saveBatchAccountingConfig,
  saveBatchAccountingData,
  convertBatchAccountingToRows, 
  convertBatchAccountingConfigToRows,
  parseBatchAccountingFromRows,
  parseBatchAccountingConfigFromRows,
  reconstructBatchAccountingData
} from '../utils/batchAccountingUtils';
import {
  getSavedDisasterMemorialEvents,
  saveDisasterMemorialEvents,
  convertDisasterEventsToRows,
  parseDisasterEventsFromRows
} from '../utils/disasterMemorialUtils';
import {
  getHouseholdTobaApplication,
  getFamilyMemberTobaApplication
} from '../utils/tobaUtils';
import { TobaApplicationItem } from '../types';
import { partitionTransactionsByTempleFiscalRetention } from '../utils/fiscalYearUtils';
import { readPhysicalTables, hideTombstones, rememberRowSyncRead, saveIncrementalRows, saveAccountingOperations, captureStartupReset, captureCurrentPageReset } from '../utils/rowSyncClient';
import { resetHouseholdReviewWatches, registerHouseholdSnapshot, findHouseholdReviews, HouseholdReview, relatedSignature, acknowledgeHouseholdReview } from '../utils/householdRetention';
import { activeGrid, ROW_META } from '../utils/rowSyncPlan';
import { idbGet } from '../utils/storageUtils';
import type { Snapshot } from '../utils/rowSyncPlan';

/** Explicit two-choice decision. Never rewinds business data or related records. */
export async function resolveHouseholdDeletionReview(token: string, review: HouseholdReview, restore: boolean, actor: { operator?: string; deviceInfo?: string } = {}): Promise<void> {
  const metadata = await fetchWithRetry('https://sheets.googleapis.com/v4/spreadsheets/'+review.sheetId+'?fields=sheets.properties(sheetId,title,gridProperties)', {headers:{Authorization:'Bearer '+token}});
  if (!metadata.ok) throw new Error('確認対象を読み込めません（HTTP '+metadata.status+'）。');
  const properties = (await metadata.json()).sheets;
  if (!Array.isArray(properties)) throw new Error('確認対象の構成情報が不完全です。');
  const names = ['檀家名簿','操作・削除履歴','過去帳','出納・会計','出納アーカイブ'];
  const titles=properties.map((s:any)=>s.properties.title);
  const selected=new Set(names.map(n=>resolveExportSheetName(n,titles)));
  const sheets=properties.filter((s:any)=>selected.has(s.properties.title)).map((s:any)=>({...s.properties,...s.properties.gridProperties}));
  const snapshot = await readPhysicalTables(token,review.sheetId,sheets,fetchWithRetry);
  const title = resolveExportSheetName('檀家名簿', Object.keys(snapshot));
  const grid = snapshot[title] || [], header = grid[0] || [];
  const row = grid.slice(1).find(r => String(r[0]) === review.id);
  if (!row) throw new Error('対象の檀家を確認できません。再連携してください。');
  if (String(row[header.indexOf(ROW_META[0])]) !== '1') { await acknowledgeHouseholdReview(review); return; }
  if (String(row[header.indexOf(ROW_META[2])] || '') !== review.revision || relatedSignature(snapshot, review.id) !== review.signature) {
    throw new Error('確認中に関連情報が更新されました。最新の内容を再表示します。');
  }
  const business = activeGrid(grid);
  if (restore) business.push(row.slice(0, header.indexOf(ROW_META[0])));
  const historyTitle = resolveExportSheetName('操作・削除履歴', Object.keys(snapshot));
  const history = activeGrid(snapshot[historyTitle] || []);
  if (!history[0]?.length) throw new Error('操作履歴を確認できません。');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(review.id + review.revision + review.signature + restore));
  const logId = 'HR-' + Array.from(new Uint8Array(digest)).map(n => n.toString(16).padStart(2, '0')).join('');
  if (!history.slice(1).some(r => r[0] === logId)) {
    const now = Date.now();
    history.push([logId, 'update', 'household', review.id,
      `檀家「${review.name}」：${restore ? '削除を取り消し名簿に復帰' : '関連更新を確認し削除済みを維持'}`, new Date(now).toISOString(), String(now), '', '', actor.operator || '', actor.deviceInfo || '', '']);
    const writeSheets=sheets.filter((s:any)=>s.title===title || s.title===historyTitle);
    await saveIncrementalRows(token, review.sheetId, [
      { range: "'檀家名簿'!A1", values: business },
      { range: "'操作・削除履歴'!A1", values: history },
    ], writeSheets, fetchWithRetry, true, undefined, restore ? review.id : undefined);
  }
  await acknowledgeHouseholdReview(review);
}

export const SPREADSHEET_NAME = '寺院管理・檀家過去帳データ';

/**
 * Robust fetch wrapper with automatic retries for transient network failures,
 * rate limits (429), Google API server errors (500, 502, 503, 504), and timeout handling.
 */
export async function fetchWithRetry(
  url: string,
  options?: RequestInit,
  maxRetries: number = 3,
  initialBackoffMs: number = 600,
  timeoutMs: number = 35000
): Promise<Response> {
  const release = await guardSheetsMutation(url, options);
  try { return await fetchWithRetryCore(url, options, maxRetries, initialBackoffMs, timeoutMs); }
  finally { release(); }
}
async function fetchWithRetryCore(url: string, options?: RequestInit, maxRetries = 3, initialBackoffMs = 600, timeoutMs = 35000): Promise<Response> {
  let attempt = 0;
  let lastError: any = null;

  while (attempt < maxRetries) {
    await waitForSheetsQuota(url, options?.method);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      if (options?.signal) {
        if (options.signal.aborted) {
          controller.abort();
        } else {
          options.signal.addEventListener('abort', () => controller.abort(), { once: true });
        }
      }

      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timer);

      // Quota exhaustion will not recover with sub-second retries. Let the UI stop.
      if (res.status === 429) { await recordSheetsQuota(url, res, options?.method); return res; }
      // Retry transient server errors.
      if (
        (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) &&
        attempt < maxRetries - 1
      ) {
        attempt++;
        const delay = initialBackoffMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200);
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }

      return res;
    } catch (err: any) {
      clearTimeout(timer);
      lastError = err;
      attempt++;
      if (attempt < maxRetries && !options?.signal?.aborted) {
        const delay = initialBackoffMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200);
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
    }
  }

  const isTimeout = lastError?.name === 'AbortError' || lastError?.message?.includes('aborted');
  if (isTimeout) {
    const timeoutErr = new Error('Googleサーバーとの通信がタイムアウトしました。通信環境をご確認の上、再度お試しください。');
    (timeoutErr as any).isTimeout = true;
    (timeoutErr as any).isNetworkError = true;
    throw timeoutErr;
  }

  const isFetchError =
    lastError?.name === 'TypeError' ||
    lastError?.message?.includes('fetch') ||
    lastError?.message?.includes('NetworkError') ||
    lastError?.message?.includes('Failed to fetch');

  if (isFetchError) {
    const networkErr = new Error('インターネット通信またはGoogleサーバーへの接続に失敗しました。通信環境をご確認の上、再度お試しください。');
    (networkErr as any).isNetworkError = true;
    (networkErr as any).originalError = lastError;
    throw networkErr;
  }

  throw lastError || new Error('通信エラーが発生しました。');
}

export function handleGoogleApiError(res: Response, errJson: any, defaultMessage: string): never {
  const status = res.status;
  const rawMsg = errJson?.error?.message || res.statusText || '';
  if (
    status === 401 ||
    errJson?.error?.status === 'UNAUTHENTICATED' ||
    rawMsg.includes('invalid authentication credentials') ||
    rawMsg.includes('Invalid Credentials') ||
    rawMsg.includes('OAuth 2 access token')
  ) {
    const authErr = new Error('Google認証の有効期限が切れました。データ連携画面より再度ログインしてください。');
    (authErr as any).status = 401;
    (authErr as any).isAuthError = true;
    throw authErr;
  }
  if (status === 403) {
    const permErr = new Error(`Google スプレッドシートへのアクセス権限がありません (403)。アクセス権限をご確認ください。: ${rawMsg}`);
    (permErr as any).status = 403;
    throw permErr;
  }
  if (status === 404) {
    const notFoundErr = new Error(`指定されたGoogle スプレッドシートが見つかりませんでした (404)。`);
    (notFoundErr as any).status = 404;
    (notFoundErr as any).isNotFound = true;
    throw notFoundErr;
  }
  const genericErr = new Error(`${defaultMessage}: ${rawMsg || status}`);
  (genericErr as any).status = status;
  throw genericErr;
}

export function isNotFoundError(err: any): boolean {
  return Boolean(
    err?.status === 404 ||
    err?.isNotFound === true ||
    err?.message?.includes('404') ||
    err?.message?.includes('見つかりませんでした')
  );
}

const BASE_REQUIRED_SHEETS = [
  '寺院一覧（本寺・兼務）',
  '檀家名簿',
  '家族構成',
  '過去帳',
  '法事予約',
  '寺院ToDo',
  '出納・会計',
  '出納アーカイブ',
  '案内文テンプレート',
  '登録僧侶一覧',
  '一括会計設定',
  '一括会計受付',
  '戦没・災害物故者命日設定',
  '操作・削除履歴'
];

// Helper to search for an existing spreadsheet or create one
export async function findOrCreateSpreadsheet(
  accessToken: string,
  forceCreateNew: boolean = false,
  options?: {
    preferredSheetId?: string;
    strictSheetIdOnly?: boolean;
    onProgress?: (message: string) => void;
    createIfNotFound?: boolean;
  }
): Promise<{ id: string; url: string; isExisting: boolean } | null> {
  const onProgress = options?.onProgress;


  if (options?.strictSheetIdOnly) {
    const preferredId = options.preferredSheetId;
    if (!preferredId) {
      throw new Error('共有スプレッドシートのIDが指定されていません。');
    }
    if (onProgress) onProgress('共有スプレッドシートを確認・接続中...');
    const testUrl = `https://sheets.googleapis.com/v4/spreadsheets/${preferredId}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title)`;
    const testRes = await fetchWithRetry(testUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }, 2, 500, 8000);

    if (testRes.ok) {
      if (onProgress) onProgress('シート構成を確認中...');
      await ensureAllSheetsExist(accessToken, preferredId);
      return {
        id: preferredId,
        url: `https://docs.google.com/spreadsheets/d/${preferredId}`,
        isExisting: true,
      };
    } else {
      const errData = await testRes.json().catch(() => ({}));
      throw new Error(errData?.error?.message || `HTTP ${testRes.status}: 共有スプレッドシートにアクセスできませんでした。`);
    }
  }

  if (!forceCreateNew) {
    // 0. Fast-path: Check preferredSheetId or cached sheet info in localStorage (~200ms)
    let preferredId = options?.preferredSheetId;
    if (!preferredId && typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem('temple_google_sheet_info');
        if (raw) {
          const parsed = JSON.parse(raw);
          preferredId = parsed?.id;
        }
      } catch {}
    }

    if (preferredId) {
      try {
        if (onProgress) onProgress('保存済みのGoogleスプレッドシートを確認中...');
        const testUrl = `https://sheets.googleapis.com/v4/spreadsheets/${preferredId}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title)`;
        const testRes = await fetchWithRetry(testUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        }, 2, 500, 8000);

        if (testRes.ok) {
          const sheetMeta = await testRes.json();
          const sheetTitles: string[] = (sheetMeta.sheets || []).map((s: any) => s.properties?.title || '');
          const coreMatches = BASE_REQUIRED_SHEETS.filter((s) => sheetTitles.includes(s)).length;
          // If this saved sheet has at least one matching core sheet or correct title
          if (coreMatches >= 1 || sheetMeta.properties?.title === SPREADSHEET_NAME) {
            if (onProgress) onProgress('シート構成を確認中...');
            await ensureAllSheetsExist(accessToken, preferredId);
            return {
              id: preferredId,
              url: `https://docs.google.com/spreadsheets/d/${preferredId}`,
              isExisting: true,
            };
          }
        } else if (testRes.status === 404 || testRes.status === 403) {
          // If previously saved sheet was deleted or inaccessible, clear outdated cache and fall back to Drive search
          if (typeof window !== 'undefined') {
            try { localStorage.removeItem('temple_google_sheet_info'); } catch {}
          }
        }
      } catch (err) {
        console.warn('Saved spreadsheet check failed or not found, falling back to Drive search:', err);
        if (typeof window !== 'undefined') {
          try { localStorage.removeItem('temple_google_sheet_info'); } catch {}
        }
      }
    }

    // 1. Search in Google Drive for existing file (Newest first, lightweight query)
    try {
      if (onProgress) onProgress('Google Drive内の既存データを検索中...');
      const escapedName = SPREADSHEET_NAME.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const driveQuery = `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`;
      const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        driveQuery
      )}&orderBy=modifiedTime desc&pageSize=5&fields=files(id,name,webViewLink,createdTime,modifiedTime)`;

      const response = await fetchWithRetry(searchUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      }, 2, 500, 8000);

      if (response.ok) {
        const data = await response.json();
        if (data.files && data.files.length > 0) {
          if (onProgress) onProgress('最新のスプレッドシートデータを確認中...');
          const candidateFiles = data.files.slice(0, 3);
          let bestCandidate: { id: string; url: string; score: number } | null = null;

          // Check files in parallel to prevent sequential stalling
          const checkResults = await Promise.allSettled(
            candidateFiles.map(async (file: any) => {
              const testMetaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${file.id}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title)`;
              const testRes = await fetchWithRetry(testMetaUrl, {
                headers: { Authorization: `Bearer ${accessToken}` },
              }, 2, 500, 6000);
              if (!testRes.ok) return null;
              const sheetMeta = await testRes.json();
              const sheetTitles: string[] = (sheetMeta.sheets || []).map((s: any) => s.properties?.title || '');
              const coreSheetMatches = BASE_REQUIRED_SHEETS.filter((s) => sheetTitles.includes(s)).length;
              return {
                id: file.id,
                url: file.webViewLink || `https://docs.google.com/spreadsheets/d/${file.id}`,
                score: coreSheetMatches,
              };
            })
          );

          for (const res of checkResults) {
            if (res.status === 'fulfilled' && res.value) {
              if (!bestCandidate || res.value.score > bestCandidate.score) {
                bestCandidate = res.value;
              }
            }
          }

          if (bestCandidate && bestCandidate.score >= 1) {
            if (onProgress) onProgress('スプレッドシートのシート構成を確認中...');
            await ensureAllSheetsExist(accessToken, bestCandidate.id);
            return {
              id: bestCandidate.id,
              url: bestCandidate.url,
              isExisting: true,
            };
          }
        }
      } else {
        const errJson = await response.json().catch(() => ({}));
        console.warn('Google Drive search response not ok:', response.status, errJson);
      }
    } catch (driveErr: any) {
      console.warn('Google Drive search encountered issue, proceeding to create/verify:', driveErr);
    }
  }

  // If createIfNotFound is explicitly set to false, return null instead of creating
  if (options?.createIfNotFound === false) {
    return null;
  }

  // 2. If not found or forced, create a new spreadsheet with all required sheet tabs
  if (onProgress) onProgress('新しい寺院データ用スプレッドシートを作成中...');
  return await createNewSpreadsheet(accessToken, SPREADSHEET_NAME);
}

// Create a new Google Spreadsheet and initialize all tabs with headers and empty base schema
export async function createAndInitializeEmptySpreadsheet(
  accessToken: string,
  onProgress?: (message: string) => void
): Promise<{ id: string; url: string; isExisting: boolean }> {
  if (onProgress) onProgress('新しい寺院データ用スプレッドシートを作成中...');
  const newSheet = await createNewSpreadsheet(accessToken, SPREADSHEET_NAME);

  if (onProgress) onProgress('初期設定と項目名をシートに書き込み中...');
  await exportToSheets(
    accessToken,
    newSheet.id,
    INITIAL_TEMPLE_INFO,
    [], // households
    [], // pastRecords
    [], // memorialServices
    [], // transactions
    INITIAL_MASTER_OPTIONS,
    { higan: DEFAULT_HIGAN_TEMPLATE, niibon: DEFAULT_NIIBON_TEMPLATE },
    [], // templeTodos
    [], // temples
    {
      targetTempleId: 'ALL',
      deletedRecords: [],
    }
  );

  return newSheet;
}

// Delete a Google Drive file permanently or move to trash
export async function deleteDriveFile(accessToken: string, fileId: string): Promise<void> {
  try {
    const url = `https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`;
    const res = await fetchWithRetry(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok && res.status !== 404) {
      // If direct DELETE is forbidden by permissions, fallback to trashing the file
      const trashUrl = `https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`;
      await fetchWithRetry(trashUrl, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ trashed: true }),
      }).catch((e) => console.warn('Trash file error:', e));
    }
  } catch (err) {
    console.warn(`Failed to delete drive file ${fileId}:`, err);
  }
}

// Search and delete all existing spreadsheets with the specified name in Google Drive
export async function deleteAllExistingSpreadsheetsByName(
  accessToken: string,
  fileName: string = SPREADSHEET_NAME,
  explicitFileId?: string
): Promise<void> {
  try {
    if (explicitFileId) {
      await deleteDriveFile(accessToken, explicitFileId);
    }
    const escapedName = fileName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const driveQuery = `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`;
    const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      driveQuery
    )}&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)`;

    const response = await fetchWithRetry(searchUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (response.ok) {
      const data = await response.json();
      if (data.files && Array.isArray(data.files)) {
        for (const file of data.files) {
          if (file.id && file.id !== explicitFileId) {
            await deleteDriveFile(accessToken, file.id);
          }
        }
      }
    }
  } catch (err) {
    console.warn('Error deleting existing spreadsheets by name:', err);
  }
}

// Create a new Google Spreadsheet with all required sheet tabs from scratch
export async function createNewSpreadsheet(
  accessToken: string,
  title: string = SPREADSHEET_NAME
): Promise<{ id: string; url: string; isExisting: boolean }> {
  const createUrl = 'https://sheets.googleapis.com/v4/spreadsheets';
  const createPayload = {
    properties: { 
      title,
      locale: 'ja_JP',
      autoRecalc: 'ON_CHANGE'
    },
    sheets: BASE_REQUIRED_SHEETS.map((t) => ({ properties: { title: t } })),
  };

  const createRes = await fetchWithRetry(createUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(createPayload),
  });

  if (!createRes.ok) {
    const errJson = await createRes.json().catch(() => ({}));
    throw new Error(errJson?.error?.message || 'Google スプレッドシートの新規作成に失敗しました。');
  }

  const newSheet = await createRes.json();
  if (!newSheet.spreadsheetId) throw new Error('作成したGoogleシートのIDを確認できません。');
  // A successfully created workbook is known to be empty. Seed its first-write
  // baseline without ever applying this exception to an existing workbook.
  await rememberRowSyncRead(newSheet.spreadsheetId, Object.fromEntries(BASE_REQUIRED_SHEETS.map(name => [name, []])));
  return {
    id: newSheet.spreadsheetId,
    url: newSheet.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${newSheet.spreadsheetId}`,
    isExisting: false,
  };
}

// Helper to parse spreadsheet ID from URL or raw ID
export function extractSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

export interface SheetPermission {
  id: string;
  displayName?: string;
  emailAddress?: string;
  role: 'owner' | 'writer' | 'reader' | 'commenter' | string;
  type: 'user' | 'group' | 'domain' | 'anyone' | string;
  photoLink?: string;
  deleted?: boolean;
}

// Fetch all permissions for the specified spreadsheet
export async function getSpreadsheetPermissions(accessToken: string, fileId: string): Promise<SheetPermission[]> {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}/permissions?fields=permissions(id,displayName,emailAddress,role,type,photoLink,deleted)&supportsAllDrives=true`;
  const response = await fetchWithRetry(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error?.message || '共有ユーザー情報の取得に失敗しました。');
  }

  const data = await response.json();
  return (data.permissions || []).filter((p: SheetPermission) => !p.deleted);
}

// Share spreadsheet with another Google user by email
export async function shareSpreadsheetWithUser(
  accessToken: string,
  fileId: string,
  emailAddress: string,
  role: 'writer' | 'reader' = 'writer',
  sendNotificationEmail: boolean = true,
  emailMessage?: string
): Promise<SheetPermission> {
  let url = `https://www.googleapis.com/drive/v3/files/${fileId}/permissions?sendNotificationEmail=${sendNotificationEmail}&supportsAllDrives=true`;
  if (emailMessage && sendNotificationEmail) {
    url += `&emailMessage=${encodeURIComponent(emailMessage)}`;
  }
  const body = {
    role,
    type: 'user',
    emailAddress: emailAddress.trim(),
  };

  const response = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error?.message || `ユーザー(${emailAddress})への共有設定に失敗しました。`);
  }

  return await response.json();
}

// Remove a user/entity permission from the spreadsheet
export async function removeSpreadsheetPermission(
  accessToken: string,
  fileId: string,
  permissionId: string
): Promise<void> {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}/permissions/${permissionId}?supportsAllDrives=true`;
  const response = await fetchWithRetry(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error?.message || '共有ユーザーの解除に失敗しました。');
  }
}

// Update permission role (e.g. reader -> writer)
export async function updateSpreadsheetPermissionRole(
  accessToken: string,
  fileId: string,
  permissionId: string,
  newRole: 'writer' | 'reader'
): Promise<void> {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}/permissions/${permissionId}?supportsAllDrives=true`;
  const response = await fetchWithRetry(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ role: newRole }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error?.message || '権限の更新に失敗しました。');
  }
}

// Enable or disable public link sharing ("anyone" permission)
export async function setSpreadsheetLinkSharing(
  accessToken: string,
  fileId: string,
  enable: boolean,
  role: 'writer' | 'reader' = 'reader',
  existingAnyonePermissionId?: string
): Promise<void> {
  if (enable) {
    if (existingAnyonePermissionId) {
      await updateSpreadsheetPermissionRole(accessToken, fileId, existingAnyonePermissionId, role);
    } else {
      const url = `https://www.googleapis.com/drive/v3/files/${fileId}/permissions?supportsAllDrives=true`;
      const response = await fetchWithRetry(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          role,
          type: 'anyone',
        }),
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error?.message || 'リンク共有の設定に失敗しました。');
      }
    }
  } else if (existingAnyonePermissionId) {
    await removeSpreadsheetPermission(accessToken, fileId, existingAnyonePermissionId);
  }
}

// Validate and connect to an existing / shared spreadsheet
export async function validateAndConnectSpreadsheet(
  accessToken: string,
  spreadsheetIdOrUrl: string
): Promise<{ id: string; url: string; title: string; isExisting: boolean }> {
  const id = extractSpreadsheetId(spreadsheetIdOrUrl);
  if (!id) {
    throw new Error('スプレッドシートのIDまたはURLを入力してください。');
  }

  const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${id}?fields=spreadsheetId,spreadsheetUrl,properties.title`;
  const res = await fetchWithRetry(metaUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(
      errData.error?.message ||
      '指定されたスプレッドシートにアクセスできませんでした。Googleアカウントにアクセス権限（閲覧・編集）が付与されているか確認してください。'
    );
  }

  const data = await res.json();
  await ensureAllSheetsExist(accessToken, id);

  return {
    id: data.spreadsheetId,
    url: data.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${data.spreadsheetId}`,
    title: data.properties?.title || SPREADSHEET_NAME,
    isExisting: true,
  };
}

// Ensure all required sheet tabs exist in an existing spreadsheet with sufficient row and column capacity
export async function ensureAllSheetsExist(
  accessToken: string, 
  spreadsheetId: string, 
  temples?: TempleProfile[],
  exportOptions?: { targetTempleId?: string | 'ALL'; templeMasterOptionsMap?: Record<string, MasterOptions> },
  sheetCapacities?: { sheetName: string; requiredRows: number; requiredCols: number }[]
): Promise<{ existingTitles: string[]; sheets: { sheetId: number; title: string; rowCount: number; columnCount: number }[] }> {
  try {
    const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`;
    const res = await fetchWithRetry(metaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }, 3, 600, 30000);

    if (!res.ok) {
      handleGoogleApiError(res, await res.json().catch(() => ({})), 'シート構成の取得に失敗しました');
    }

    const data = await res.json();
    const existingSheets: { sheetId: number; title: string; rowCount: number; columnCount: number }[] = (data.sheets || []).map((s: any) => ({
      sheetId: s.properties?.sheetId,
      title: s.properties?.title || '',
      rowCount: s.properties?.gridProperties?.rowCount || 1000,
      columnCount: s.properties?.gridProperties?.columnCount || 26,
    }));
    const existingTitles: string[] = existingSheets.map((s) => s.title);

    const isIndividualExport = Boolean(exportOptions?.targetTempleId && exportOptions.targetTempleId !== 'ALL');
    const requiredTitles: string[] = isIndividualExport
      ? [
          '寺院情報',
          '檀家名簿',
          '家族構成',
          '過去帳',
          '法事予約',
          '寺院ToDo',
          '出納・会計',
          '出納アーカイブ',
          '案内文テンプレート',
          '一括会計受付',
          '戦没・災害物故者命日設定',
          '操作・削除履歴'
        ]
      : [
          ...BASE_REQUIRED_SHEETS,
        ];

    // Add per-temple master sheets for each active temple
    if (temples && temples.length > 0) {
      temples.forEach((t) => {
        if (isIndividualExport && t.id !== exportOptions?.targetTempleId) return;
        if (!t.isMain && (t.name === '新兼務寺院' || !t.name?.trim())) return;
        const sheetTitle = `マスタ_${t.shortName || t.name}`;
        if (!requiredTitles.includes(sheetTitle)) {
          requiredTitles.push(sheetTitle);
        }
      });
    }

    // Include tables derived from fallback temple profiles as well.
    for (const capacity of sheetCapacities || []) {
      if (!requiredTitles.includes(capacity.sheetName)) requiredTitles.push(capacity.sheetName);
    }
    const missingTitles = requiredTitles.filter((title) =>
      !existingTitles.includes(resolveExportSheetName(title, existingTitles))
    );

    const updateRequests: any[] = [];

    // 1. Add missing sheets with adequate row/col capacities
    if (missingTitles.length > 0) {
      for (const title of missingTitles) {
        const cap = sheetCapacities?.find((c) => c.sheetName === title);
        const rowCount = cap ? Math.max(cap.requiredRows + 200, 1000) : 1000;
        const columnCount = cap ? Math.max(cap.requiredCols + 10, 30) : 30;
        updateRequests.push({
          addSheet: {
            properties: {
              title,
              gridProperties: {
                rowCount,
                columnCount,
              },
            },
          },
        });
      }
    }

    // 2. Expand existing sheets in the same batch request if sheetCapacities specified
    if (sheetCapacities && sheetCapacities.length > 0) {
      for (const cap of sheetCapacities) {
        const target = existingSheets.find((sheet) =>
          sheet.title === resolveExportSheetName(cap.sheetName, existingTitles)
        );

        if (!target) continue;

        const neededRows = Math.max(cap.requiredRows + 200, 1000);
        const neededCols = Math.max(cap.requiredCols + 10, 30);

        const needsRowExpansion = target.rowCount < neededRows;
        const needsColExpansion = target.columnCount < neededCols;

        if (needsRowExpansion || needsColExpansion) {
          updateRequests.push({
            updateSheetProperties: {
              properties: {
                sheetId: target.sheetId,
                gridProperties: {
                  rowCount: Math.max(target.rowCount, neededRows),
                  columnCount: Math.max(target.columnCount, neededCols),
                },
              },
              fields: 'gridProperties(rowCount,columnCount)',
            },
          });
        }
      }
    }

    if (updateRequests.length > 0) {
      const batchUpdateUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`;
      const response = await fetchWithRetry(batchUpdateUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: updateRequests }),
      }, 3, 600, 35000);
      if (!response.ok) {
        handleGoogleApiError(response, await response.json().catch(() => ({})), 'シートの作成・拡張に失敗しました');
      }
      const result = await response.json();
      for (const reply of result.replies || []) {
        const props = reply.addSheet?.properties;
        if (props) existingSheets.push({
          sheetId: props.sheetId, title: props.title,
          rowCount: props.gridProperties?.rowCount || 1000,
          columnCount: props.gridProperties?.columnCount || 30,
        });
      }
    }
    return { existingTitles: existingSheets.map((sheet) => sheet.title), sheets: existingSheets };
  } catch (err) {
    console.warn('Failed to ensure sheet tabs exist:', err);
    throw err;
  }
}

// Dynamically expand sheet grid row/column capacity if dataset rows/columns exceed current Google Sheets grid limits
export async function ensureSheetGridCapacities(
  accessToken: string,
  spreadsheetId: string,
  sheetCapacities: { sheetName: string; requiredRows: number; requiredCols: number }[]
): Promise<void> {
  if (sheetCapacities.length === 0) return;
  try {
    const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`;
    const metaRes = await fetchWithRetry(metaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!metaRes.ok) return;

    const metaData = await metaRes.json();
    const sheetsList: { sheetId: number; title: string; rowCount: number; columnCount: number }[] = (metaData.sheets || []).map((s: any) => ({
      sheetId: s.properties?.sheetId,
      title: s.properties?.title || '',
      rowCount: s.properties?.gridProperties?.rowCount || 1000,
      columnCount: s.properties?.gridProperties?.columnCount || 26,
    }));

    const updateRequests: any[] = [];

    for (const cap of sheetCapacities) {
      const target = sheetsList.find(
        (s) =>
          s.title === cap.sheetName ||
          s.title === `'${cap.sheetName}'` ||
          (cap.sheetName === '法事予約' && s.title === '法事・予約一覧') ||
          (cap.sheetName === '寺院ToDo' && s.title === '寺院タスク・ToDo') ||
          (cap.sheetName === 'マスタ設定（総合）' && s.title === 'マスタ設定')
      );

      if (!target) continue;

      const neededRows = Math.max(cap.requiredRows + 200, 1000);
      const neededCols = Math.max(cap.requiredCols + 10, 30);

      const needsRowExpansion = target.rowCount < neededRows;
      const needsColExpansion = target.columnCount < neededCols;

      if (needsRowExpansion || needsColExpansion) {
        updateRequests.push({
          updateSheetProperties: {
            properties: {
              sheetId: target.sheetId,
              gridProperties: {
                rowCount: Math.max(target.rowCount, neededRows),
                columnCount: Math.max(target.columnCount, neededCols),
              },
            },
            fields: 'gridProperties(rowCount,columnCount)',
          },
        });
      }
    }

    if (updateRequests.length > 0) {
      const batchUpdateUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`;
      await fetchWithRetry(batchUpdateUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requests: updateRequests }),
      });
    }
  } catch (err) {
    console.warn('Auto grid expansion warning:', err);
  }
}

// 檀家名簿の「緯度」「経度」列（Col 29, Col 30）の表示形式を明示的に数値（0.000000）にフォーマット
// 過去の「作成日」等の日付書式がセルに残って経度が日付表示化（例: 1958/01/01）する問題を完全に防止・解除
export async function formatHouseholdCoordinatesInSheets(
  accessToken: string,
  spreadsheetId: string
): Promise<void> {
  try {
    const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title)`;
    const metaRes = await fetchWithRetry(metaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }, 2, 500, 10000);
    if (!metaRes.ok) return;
    const metaJson = await metaRes.json();
    const targetSheet = (metaJson.sheets || []).find((s: any) => s.properties?.title === '檀家名簿');
    if (!targetSheet || targetSheet.properties?.sheetId === undefined) return;
    const sheetId = targetSheet.properties.sheetId;

    const batchUpdateUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`;
    await fetchWithRetry(batchUpdateUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: 1, // ヘッダー行を除く全行
                startColumnIndex: 29, // Col 29: 緯度
                endColumnIndex: 31,   // Col 30: 経度 (31は排他)
              },
              cell: {
                userEnteredFormat: {
                  numberFormat: {
                    type: 'NUMBER',
                    pattern: '0.000000',
                  },
                },
              },
              fields: 'userEnteredFormat.numberFormat',
            },
          },
        ],
      }),
    }, 2, 500, 15000);
  } catch (e) {
    console.warn('Failed to format household coordinates in Google Sheets:', e);
  }
}

// Completely clears all cell data from all sheets in the Google Spreadsheet.
export async function clearAllSpreadsheetData(
  accessToken: string,
  spreadsheetId: string
): Promise<void> {
  try {
    const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title)`;
    const metaRes = await fetchWithRetry(metaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!metaRes.ok) {
      const errJson = await metaRes.json().catch(() => ({}));
      handleGoogleApiError(metaRes, errJson, 'スプレッドシートのメタデータ取得に失敗しました');
    }

    const metaData = await metaRes.json();
    const existingSheets: { sheetId: number; title: string }[] = (metaData.sheets || []).map((s: any) => ({
      sheetId: s.properties?.sheetId,
      title: s.properties?.title || '',
    }));

    if (existingSheets.length === 0) return;

    // Create clear ranges for all existing sheets
    const clearRanges = existingSheets
      .filter((s) => Boolean(s.title))
      .map((s) => `'${s.title.replace(/'/g, "''")}'`);

    if (clearRanges.length === 0) return;

    const clearUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchClear`;
    const clearRes = await fetchWithRetry(clearUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ranges: clearRanges }),
    });

    if (!clearRes.ok) {
      console.warn('batchClear returned non-ok, falling back to per-sheet clear');
      for (const s of existingSheets) {
        if (!s.title) continue;
        const singleClearUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/'${encodeURIComponent(s.title)}':clear`;
        await fetchWithRetry(singleClearUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        }).catch((e) => console.warn(`Failed to clear sheet ${s.title}:`, e));
      }
    }
  } catch (err) {
    console.error('Error in clearAllSpreadsheetData:', err);
    throw err;
  }
}

// Export all app data to Google Sheets (matching Excel specification exactly)
// Exporting must not manufacture a new audit time for legacy records on every
// sync: that would make unchanged tables appear dirty and invent edit history.
function getExportAuditRowValues(item: { createdDate?: string; createdTime?: string; updatedDate?: string; updatedTime?: string; createdAt?: string }): [string, string, string, string] {
  const createdDate = normalizeAuditDate(item.createdDate || item.createdAt || '');
  const createdTime = item.createdTime ? normalizeAuditTime(item.createdTime)
    : item.createdAt && (item.createdAt.includes('T') || item.createdAt.includes(' ')) ? normalizeAuditTime(item.createdAt) : '';
  return [createdDate, createdTime, item.updatedDate ? normalizeAuditDate(item.updatedDate) : createdDate,
    item.updatedTime ? normalizeAuditTime(item.updatedTime) : createdTime];
}

/** Send immutable receipt operations only; unrelated tables are neither built nor compared. */
export async function appendAccountingReceipts(accessToken: string, spreadsheetId: string, entries: DeletedRecordEntry[], temples: TempleProfile[] = []): Promise<void> {
  if (!entries.length) return;
  const label = (id?: string) => { const t=temples.find(t=>t.id===id); return t ? `${t.mountainName ? t.mountainName+' ' : ''}${t.name}（${t.isMain ? '本寺' : '兼務'}）` : id || ''; };
  const txHeaders=['伝票ID','所属寺院','日付','収支区分','勘定科目','金額','施主・支払者名','支払方法','領収書番号','世帯ID','備考','作成日','作成時間','修正日','修正時間','所属寺院ID'];
  const logHeaders=['履歴ID','種別','対象エンティティ','対象ID','対象名称/内容','操作日時','日時(ms)','所属寺院','所属寺院ID','操作者','端末・環境','変更差分詳細'];
  const ids=new Set<string>();
  const transactions=entries.map(e=> {
    const t=e.afterData as Transaction;
    if (e.entityType!=='transaction' || e.actionType!=='create' || !e.logId || !t?.id || e.id!==t.id || ids.has(t.id) || !t.templeId || !Number.isFinite(t.amount)) throw new Error('新規会計の送信待ちデータが不完全です。');
    ids.add(t.id);
    return [t.id,label(t.templeId),t.date || '',t.type || '収入',t.category || '',t.amount,t.householdHeadName || '',t.paymentMethod || '現金受付',t.receiptNumber || '',t.householdId || '',t.notes || '',...getExportAuditRowValues(t),t.templeId];
  });
  const logs=entries.map(e=>[e.logId!,e.actionType!,e.entityType,e.id,e.label || '',e.deletedAt || '',String(e.deletedTimestamp || ''),label(e.templeId),e.templeId || '',normalizeLogOperator(e.operator),e.deviceInfo || '',formatGoogleSheetDiffCell(e)]);
  const response=await fetchWithRetry('https://sheets.googleapis.com/v4/spreadsheets/'+spreadsheetId+'?fields=sheets.properties(sheetId,title,gridProperties)',{headers:{Authorization:'Bearer '+accessToken}});
  if (!response.ok) throw Object.assign(new Error('新規会計の保存先を確認できません（HTTP '+response.status+'）。'),{status:response.status,isAuthError:response.status===401});
  const data=await response.json();
  if (!Array.isArray(data.sheets)) throw new Error('新規会計の保存先の構成情報が不完全です。');
  const sheets=data.sheets.map((s:any)=>({sheetId:s.properties.sheetId,title:s.properties.title,...s.properties.gridProperties}));
  await saveAccountingOperations(accessToken,spreadsheetId,{'出納・会計':[txHeaders,...transactions],'操作・削除履歴':[logHeaders,...logs]},sheets,fetchWithRetry);
}

export async function exportToSheets(
  accessToken: string,
  spreadsheetId: string,
  templeInfo: TempleInfo,
  households: Household[],
  pastRecords: PastRecord[],
  memorialServices: MemorialService[],
  transactions: Transaction[],
  masterOptions?: MasterOptions,
  noticeTemplates?: { higan: string; niibon: string },
  templeTodos?: TempleTodo[],
  temples?: TempleProfile[],
  exportOptions?: {
    targetTempleId?: string | 'ALL';
    templeMasterOptionsMap?: Record<string, MasterOptions>;
    priests?: Priest[];
    deletedRecords?: DeletedRecordEntry[];
    batchAccountingData?: BatchAccountingData;
    disasterEvents?: DisasterMemorialEvent[];
    targetTablesOnly?: string[];
    onlyChangedTables?: boolean;
    allNoticeTemplates?: NoticeTemplateItem[];
    batchAccountingConfig?: BatchAccountingConfig | null;
    singleAttemptWrite?: boolean;
    reviewedMerge?: boolean;
    deletedRecordIds?: string[];
    onProgress?: (stage: string) => void;
  }
): Promise<void> {
  const auditRevisionAtStart = getLocalAuditRevision();
  const capturedDisplayLogs = exportOptions?.deletedRecords ?? loadDeletedRecordsLog();
  const targetTablesFilter = exportOptions?.targetTablesOnly && exportOptions.targetTablesOnly.length > 0
    ? new Set(exportOptions.targetTablesOnly.map((t) => t.trim()))
    : null;

  if (targetTablesFilter && [...targetTablesFilter].some(name =>
    ['出納・会計', '出納アーカイブ'].includes(resolveExportSheetName(name, ['出納・会計', '出納アーカイブ'])))) {
    targetTablesFilter.add('出納・会計');
    targetTablesFilter.add('出納アーカイブ');
  }

  const shouldIncludeSheet = (sheetName: string): boolean => {
    if (!targetTablesFilter) return true;
    if (targetTablesFilter.has(sheetName)) return true;
    if (Array.from(targetTablesFilter).some(name => resolveExportSheetName(name, [sheetName]) === sheetName)) return true;
    // Also match master sheets if 'マスタ設定' or 'マスタ' is specified
    if (sheetName.startsWith('マスタ_') && (targetTablesFilter.has('マスタ') || targetTablesFilter.has('マスタ設定'))) {
      return true;
    }
    // Also match temple list / temple info aliases
    if ((sheetName === '寺院一覧（本寺・兼務）' || sheetName === '寺院情報') &&
        (targetTablesFilter.has('寺院情報') || targetTablesFilter.has('寺院一覧') || targetTablesFilter.has('寺院設定'))) {
      return true;
    }
    // Also match notice templates aliases
    if (sheetName === '案内文テンプレート' &&
        (targetTablesFilter.has('案内文テンプレート') || targetTablesFilter.has('案内文') || targetTablesFilter.has('テンプレート') || targetTablesFilter.has('案内文設定'))) {
      return true;
    }
    // Also match operation and deletion history aliases
    if (sheetName === '操作・削除履歴' &&
        (targetTablesFilter.has('操作・削除履歴') || targetTablesFilter.has('操作履歴') || targetTablesFilter.has('削除履歴') || targetTablesFilter.has('履歴') || targetTablesFilter.has('操作ログ'))) {
      return true;
    }
    // Also match memorial services aliases
    if ((sheetName === '法事予約' || sheetName === '予定・法要' || sheetName === '法事・予約一覧' || sheetName === '法事予約一覧') &&
        (targetTablesFilter.has('法事予約') || targetTablesFilter.has('予定・法要') || targetTablesFilter.has('法事・予約一覧') || targetTablesFilter.has('法事予約一覧') || targetTablesFilter.has('法要') || targetTablesFilter.has('予定'))) {
      return true;
    }
    // Also match temple todos aliases
    if ((sheetName === '寺院ToDo' || sheetName === '寺院タスク・ToDo' || sheetName === 'ToDo' || sheetName === 'タスク' || sheetName === 'ToDo一覧') &&
        (targetTablesFilter.has('寺院ToDo') || targetTablesFilter.has('寺院タスク・ToDo') || targetTablesFilter.has('ToDo') || targetTablesFilter.has('タスク') || targetTablesFilter.has('ToDo一覧'))) {
      return true;
    }
    // Also match past records aliases
    if ((sheetName === '過去帳' || sheetName === '精霊過去帳') &&
        (targetTablesFilter.has('過去帳') || targetTablesFilter.has('精霊過去帳'))) {
      return true;
    }
    // Also match households aliases
    if ((sheetName === '檀家名簿' || sheetName === '門徒名簿') &&
        (targetTablesFilter.has('檀家名簿') || targetTablesFilter.has('門徒名簿') || targetTablesFilter.has('世帯名簿'))) {
      return true;
    }
    // Also match disaster and war memorial settings aliases
    if (['戦没・災害物故者命日設定', '戦没災害物故者命日設定', '災害物故者命日設定', '戦没物故者命日設定', '戦没・災害物故者', '災害物故者', '戦没者設定', '災害物故者設定'].includes(sheetName) &&
        (targetTablesFilter.has('戦没・災害物故者命日設定') || targetTablesFilter.has('戦没災害物故者命日設定') || targetTablesFilter.has('災害物故者命日設定') || targetTablesFilter.has('戦没物故者命日設定') || targetTablesFilter.has('戦没・災害物故者') || targetTablesFilter.has('災害物故者') || targetTablesFilter.has('戦没者設定') || targetTablesFilter.has('災害物故者設定') || targetTablesFilter.has('物故者設定') || targetTablesFilter.has('戦没・災害物故者設定'))) {
      return true;
    }
    return false;
  };

  const currentMaster = masterOptions || INITIAL_MASTER_OPTIONS;
  const currentTemplates = noticeTemplates || getSavedNoticeTemplates();

  const isIndividualExport = Boolean(exportOptions?.targetTempleId && exportOptions.targetTempleId !== 'ALL');
  const targetTempleId = exportOptions?.targetTempleId;

  const allTemples: TempleProfile[] = temples && temples.length > 0
    ? temples
    : [{ ...templeInfo, id: templeInfo.id || 'temple-main', isMain: true }];

  const currentSingleTemple = isIndividualExport
    ? allTemples.find((t) => (t.id || 'temple-main') === targetTempleId) || allTemples[0]
    : allTemples[0];

  const templeMap = new Map<string, TempleProfile>();
  allTemples.forEach((t) => {
    if (t.id) templeMap.set(t.id, t);
  });

  const getTempleLabel = (templeId?: string): string => {
    const id = templeId || allTemples[0]?.id || 'temple-main';
    const found = templeMap.get(id);
    if (!found) {
      const foundByName = allTemples.find((t) => 
        t.id === id || 
        t.name === id || 
        (t.mountainName && `${t.mountainName} ${t.name}` === id) ||
        (t.name && id.includes(t.name))
      );
      if (foundByName) {
        return `${foundByName.mountainName ? foundByName.mountainName + ' ' : ''}${foundByName.name}（${foundByName.isMain ? '本寺' : '兼務'}）`;
      }
      return allTemples[0]?.name || templeInfo.name || '本寺';
    }
    return `${found.mountainName ? found.mountainName + ' ' : ''}${found.name}（${found.isMain ? '本寺' : '兼務'}）`;
  };

  const getTempleId = (templeId?: string): string => {
    if (!templeId) {
      const mainT = allTemples.find((t) => t.isMain);
      return mainT?.id || allTemples[0]?.id || 'temple-main';
    }
    const cleanId = String(templeId).trim();
    if (templeMap.has(cleanId)) return cleanId;
    
    const found = allTemples.find((t) => 
      t.id === cleanId ||
      t.name === cleanId ||
      (t.mountainName && `${t.mountainName} ${t.name}` === cleanId) ||
      (t.name && cleanId.includes(t.name)) ||
      (t.mountainName && cleanId.includes(t.mountainName))
    );
    if (found && found.id) return found.id;
    return cleanId;
  };

  // Filter datasets if individual temple export is specified
  const householdById = new Map<string, Household>();
  for (const household of households) {
    if (!householdById.has(household.id)) householdById.set(household.id, household);
  }
  const filteredHouseholds = isIndividualExport
    ? households.filter((h) => (h.templeId || 'temple-main') === targetTempleId)
    : households;

  const filteredPastRecords = isIndividualExport
    ? pastRecords.filter((r) => {
        const hh = householdById.get(r.householdId);
        const effectiveId = r.templeId || hh?.templeId || 'temple-main';
        return effectiveId === targetTempleId;
      })
    : pastRecords;

  const filteredMemorialServices = isIndividualExport
    ? (memorialServices || []).filter((s) => (s.templeId || 'temple-main') === targetTempleId)
    : (memorialServices || []);

  const filteredTodos = isIndividualExport
    ? (templeTodos || []).filter((t) => (t.templeId || 'temple-main') === targetTempleId)
    : (templeTodos || []);

  const filteredTransactions = isIndividualExport
    ? transactions.filter((t) => (t.templeId || 'temple-main') === targetTempleId)
    : transactions;

  // 1. Temple Profiles List (寺院一覧（本寺・兼務） / 寺院情報)
  const templeHeaders = [
    '寺院ID',
    '寺院区分',
    '寺院名',
    '山号',
    '宗派',
    '住職名',
    '郵便番号',
    '住所',
    '電話番号',
    'FAX番号',
    'ホームページ',
    '銀行振込口座',
    'お盆時期',
    '会計処理方法',
    '会計年度開始月',
    '会計年度開始日',
    '会計年度終了月',
    '会計年度終了日',
    '塔婆申込１',
    '塔婆申込２',
    '塔婆申込３',
    '集金項目１',
    '集金項目１勘定科目',
    '集金項目１基準金額',
    '集金項目２',
    '集金項目２勘定科目',
    '集金項目２基準金額',
    '集金項目３',
    '集金項目３勘定科目',
    '集金項目３基準金額',
    '年間行事特記',
    'テーマカラー',
    '更新日時',
    '作成日時',
    ...CHECK_LABEL_HEADERS
  ];

  const exportTemplesList = isIndividualExport ? [currentSingleTemple] : allTemples;
  const templeRows = exportTemplesList.map((t) => [
    t.id || 'temple-main',
    t.isMain ? '本寺（自寺）' : '兼務寺院（末寺）',
    t.name || '',
    t.mountainName || '',
    t.sect || '',
    t.chiefPriest || '',
    t.postalCode || '',
    t.address || '',
    t.phone || '',
    t.fax || '',
    t.website || '',
    t.bankInfo || '',
    t.bonSeason || '8月盆',
    t.accountingMode === 'combined' ? '全寺院合算（本寺扱い）' : '各寺院個別',
    t.fiscalYearStartMonth ?? 4,
    t.fiscalYearStartDay ?? 1,
    t.fiscalYearEndMonth ?? 3,
    t.fiscalYearEndDay ?? 31,
    t.tobaType1 !== undefined ? t.tobaType1 : '施餓鬼塔婆',
    t.tobaType2 || '',
    t.tobaType3 || '',
    t.feeType1 || '',
    t.feeType1Category || '',
    t.feeType1DefaultAmount !== undefined ? t.feeType1DefaultAmount : '',
    t.feeType2 || '',
    t.feeType2Category || '',
    t.feeType2DefaultAmount !== undefined ? t.feeType2DefaultAmount : '',
    t.feeType3 || '',
    t.feeType3Category || '',
    t.feeType3DefaultAmount !== undefined ? t.feeType3DefaultAmount : '',
    t.annualEventsNotes || '',
    t.color || '#D4AF37',
    t.updatedAt || t.updatedDate || '',
    t.createdAt || t.createdDate || '',
    ...CHECK_SLOTS.map(n => t[checkLabelKey(n)] || '')
  ]);

  // 2. Temple Basic Info (寺院基本情報)
  const baseT = isIndividualExport ? currentSingleTemple : templeInfo;
  const templeInfoRows = [
    ['項目', '設定値'],
    ['対象寺院', isIndividualExport ? `${baseT.name}（単一寺院エクスポート）` : '全寺院一括エクスポート'],
    ['寺院名', baseT.name || ''],
    ['宗派', baseT.sect || ''],
    ['山号', baseT.mountainName || ''],
    ['住職名', baseT.chiefPriest || ''],
    ['郵便番号', baseT.postalCode || ''],
    ['住所', baseT.address || ''],
    ['電話番号', baseT.phone || ''],
    ['FAX番号', baseT.fax || ''],
    ['ホームページ', baseT.website || ''],
    ['銀行振込口座', baseT.bankInfo || ''],
    ['お盆時期', baseT.bonSeason || '8月盆'],
    ['会計処理方法', baseT.accountingMode === 'combined' ? '全寺院合算（本寺扱い）' : '各寺院個別'],
    ['会計年度開始月', String(baseT.fiscalYearStartMonth ?? 4)],
    ['会計年度開始日', String(baseT.fiscalYearStartDay ?? 1)],
    ['会計年度終了月', String(baseT.fiscalYearEndMonth ?? 3)],
    ['会計年度終了日', String(baseT.fiscalYearEndDay ?? 31)],
    ['塔婆申込１', baseT.tobaType1 !== undefined ? baseT.tobaType1 : '施餓鬼塔婆'],
    ['塔婆申込２', baseT.tobaType2 || ''],
    ['塔婆申込３', baseT.tobaType3 || ''],
    ['集金項目１', baseT.feeType1 || ''],
    ['集金項目１勘定科目', baseT.feeType1Category || ''],
    ['集金項目１基準金額', baseT.feeType1DefaultAmount !== undefined ? String(baseT.feeType1DefaultAmount) : ''],
    ['集金項目２', baseT.feeType2 || ''],
    ['集金項目２勘定科目', baseT.feeType2Category || ''],
    ['集金項目２基準金額', baseT.feeType2DefaultAmount !== undefined ? String(baseT.feeType2DefaultAmount) : ''],
    ['集金項目３', baseT.feeType3 || ''],
    ['集金項目３勘定科目', baseT.feeType3Category || ''],
    ['集金項目３基準金額', baseT.feeType3DefaultAmount !== undefined ? String(baseT.feeType3DefaultAmount) : ''],
    ['更新日時', baseT.updatedAt || (baseT.updatedDate ? `${baseT.updatedDate} ${baseT.updatedTime || ''}`.trim() : '')],
    ['修正日', baseT.updatedDate || ''],
    ['修正時間', baseT.updatedTime || ''],
    ['出力寺院数', String(exportTemplesList.length)],
    ['最終出力日時', new Date().toLocaleString('ja-JP')],
    ...CHECK_SLOTS.map((n, i) => [CHECK_LABEL_HEADERS[i], baseT[checkLabelKey(n)] || '']),
  ];

  // 3. Household Sheet Rows (檀家名簿) - Unified with Excel
  const householdHeaders = [
    'ID',
    '所属寺院',
    '世帯主名',
    'フリガナ',
    '郵便番号',
    '住所',
    '電話番号',
    '携帯番号',
    'メール',
    '区分１',
    '区分２',
    '総代・世話人',
    '墓地番号',
    '塔婆申込１',
    '塔婆申込１為書き',
    '塔婆申込２',
    '塔婆申込２為書き',
    '塔婆申込３',
    '塔婆申込３為書き',
    '集金１金額',
    '集金２金額',
    '集金３金額',
    '棚経・月参り対象',
    '棚経訪問日',
    '棚経時間帯',
    '棚経担当僧侶',
    '棚経巡回順序',
    '棚経伺い先住所',
    '棚経訪問特記',
    '緯度',
    '経度',
    'メモ',
    '作成日',
    '作成時間',
    '修正日',
    '修正時間',
    '所属寺院ID',
    '登録日時',
    '屋号',
    ...CHECK_HEADERS,
    ...NENSHI_HEADERS
  ];

  const householdRows = filteredHouseholds.map((h) => {
    const [cDate, cTime, uDate, uTime] = getExportAuditRowValues(h);
    const hhTemple = temples.find((t) => (t.id || 'temple-main') === (h.templeId || 'temple-main')) || templeInfo;
    const tobaApp1 = getHouseholdTobaApplication(h, '塔婆申込１', hhTemple);
    const tobaApp2 = getHouseholdTobaApplication(h, '塔婆申込２', hhTemple);
    const tobaApp3 = getHouseholdTobaApplication(h, '塔婆申込３', hhTemple);

    const isToba1Applied = tobaApp1.applied;
    const toba1Tamegaki = tobaApp1.tamegaki || '';

    const isToba2Applied = tobaApp2.applied;
    const toba2Tamegaki = tobaApp2.tamegaki || '';

    const isToba3Applied = tobaApp3.applied;
    const toba3Tamegaki = tobaApp3.tamegaki || '';

    return [
      h.id,
      getTempleLabel(h.templeId),
      h.familyHead || '',
      h.furigana || '',
      h.postalCode || '',
      h.address || '',
      h.phone || '',
      h.mobile || '',
      h.email || '',
      h.householdType || '',
      h.status || '',
      h.district || '',
      h.tombNumber || '',
      isToba1Applied ? '申込済' : '未申込',
      toba1Tamegaki,
      isToba2Applied ? '申込済' : '未申込',
      toba2Tamegaki,
      isToba3Applied ? '申込済' : '未申込',
      toba3Tamegaki,
      h.fee1Amount !== undefined && h.fee1Amount !== null ? h.fee1Amount : (h.fee1 !== undefined && h.fee1 !== null ? h.fee1 : ''),
      h.fee2Amount !== undefined && h.fee2Amount !== null ? h.fee2Amount : (h.fee2 !== undefined && h.fee2 !== null ? h.fee2 : ''),
      h.fee3Amount !== undefined && h.fee3Amount !== null ? h.fee3Amount : (h.fee3 !== undefined && h.fee3 !== null ? h.fee3 : ''),
      h.tanagyoMonthlyVisit ? '対象' : '未対象',
      h.tanagyoDate || '',
      h.tanagyoTimeSlot || '',
      h.tanagyoPriestName || '',
      h.tanagyoOrder ?? '',
      h.tanagyoAddress || '',
      h.tanagyoNotes || '',
      typeof h.latitude === 'number' && !isNaN(h.latitude) ? Number(h.latitude.toFixed(6)) : '',
      typeof h.longitude === 'number' && !isNaN(h.longitude) ? Number(h.longitude.toFixed(6)) : '',
      h.notes || '',
      cDate,
      cTime,
      uDate,
      uTime,
      getTempleId(h.templeId),
      h.createdAt || cDate,
      h.yago?.trim() || '',
      ...CHECK_SLOTS.map(n => h[checkKey(n)] === true ? 'TRUE' : 'FALSE'),
      h.nenshiMonthlyVisit ? '対象' : '未対象',
      typeof h.nenshiMapNumber === 'number' && Number.isFinite(h.nenshiMapNumber) && h.nenshiMapNumber > 0 ? h.nenshiMapNumber : '',
      typeof h.nenshiVisitOrder === 'number' && Number.isFinite(h.nenshiVisitOrder) && h.nenshiVisitOrder > 0 ? h.nenshiVisitOrder : ''
    ];
  });

  // 4. Family Member Sheet Rows (家族構成) - Unified with Excel
  const familyHeaders = [
    '家族ID',
    '所属寺院',
    '世帯ID (檀家ID)',
    '氏名',
    'フリガナ',
    '続柄',
    '電話番号',
    '個別住所',
    '施主指定',
    '塔婆申込１',
    '塔婆申込１為書き',
    '塔婆申込２',
    '塔婆申込２為書き',
    '塔婆申込３',
    '塔婆申込３為書き',
    '備考',
    '作成日',
    '作成時間',
    '修正日',
    '修正時間',
    '所属寺院ID'
  ];

  const familyRows: (string | number)[][] = [];
  filteredHouseholds.forEach((h) => {
    const hhTemple = temples.find((t) => (t.id || 'temple-main') === (h.templeId || 'temple-main')) || templeInfo;
    (h.familyMembers || []).forEach((fm, idx) => {
      const [cDate, cTime, uDate, uTime] = getExportAuditRowValues(fm);
      const fmApp1 = getFamilyMemberTobaApplication(fm, '塔婆申込１', hhTemple);
      const fmApp2 = getFamilyMemberTobaApplication(fm, '塔婆申込２', hhTemple);
      const fmApp3 = getFamilyMemberTobaApplication(fm, '塔婆申込３', hhTemple);

      const isFmToba1 = fmApp1.applied;
      const toba1Tamegaki = fmApp1.tamegaki || '';

      const isFmToba2 = fmApp2.applied;
      const toba2Tamegaki = fmApp2.tamegaki || '';

      const isFmToba3 = fmApp3.applied;
      const toba3Tamegaki = fmApp3.tamegaki || '';

      familyRows.push([
        fm.id || `FM-${h.id}-${idx + 1}`,
        getTempleLabel(h.templeId),
        fm.householdId || h.id,
        fm.name || '',
        fm.furigana || '',
        fm.relationship || '',
        fm.phone || '',
        fm.address || '',
        (fm.isChiefMourner || fm.isSponsor) ? '施主' : '',
        isFmToba1 ? '申込済' : '未申込',
        toba1Tamegaki,
        isFmToba2 ? '申込済' : '未申込',
        toba2Tamegaki,
        isFmToba3 ? '申込済' : '未申込',
        toba3Tamegaki,
        fm.notes || '',
        cDate,
        cTime,
        uDate,
        uTime,
        getTempleId(h.templeId)
      ]);
    });
  });

  // 5. Past Records Sheet Rows (過去帳) - Unified with Excel
  const pastRecordHeaders = [
    'ID',
    '所属寺院',
    '檀家ID (世帯ID)',
    '戒名・法名',
    '俗名 (故人名)',
    'フリガナ',
    '命日 (没年月日)',
    '享年 (行年)',
    '続柄',
    '施主名 (現世帯主等)',
    '墓地番号',
    '新盆区分',
    '備考・行状',
    '作成日',
    '作成時間',
    '修正日',
    '修正時間',
    '所属寺院ID'
  ];

  const pastRows = filteredPastRecords.map((r) => {
    const hh = householdById.get(r.householdId);
    const effectiveTempleId = r.templeId || hh?.templeId;
    const [cDate, cTime, uDate, uTime] = getExportAuditRowValues(r);
    return [
      r.id,
      getTempleLabel(effectiveTempleId),
      r.householdId || '',
      r.dharmaName || '',
      r.secularName || r.deceasedName || '',
      r.furigana || '',
      r.deathDate || '',
      r.ageAtDeath !== undefined && r.ageAtDeath !== null ? r.ageAtDeath : (r.age !== undefined && r.age !== null ? r.age : ''),
      r.relationship || '',
      r.householdHeadName || r.chiefMourner || '',
      r.burialLocation || r.tombNumber || '',
      r.niibon || '',
      r.notes || '',
      cDate,
      cTime,
      uDate,
      uTime,
      getTempleId(effectiveTempleId)
    ];
  });

  // 6. Memorial Services Sheet Rows (法事予約) - Unified with Excel
  const memorialServiceHeaders = [
    '予約ID',
    '所属寺院',
    '予定日',
    '開始時刻',
    '終了時刻',
    '種別・回忌',
    '施主名',
    '戒名・法名',
    '俗名 (故人名)',
    '担当僧侶',
    '会場',
    '訪問先住所',
    '参列予定人数',
    '布施金額',
    '塔婆本数',
    '塔婆種別',
    '塔婆料',
    '塔婆志主',
    '進捗状況',
    '受付状況',
    '会計記帳状況',
    '世帯ID',
    '過去帳ID',
    '出納伝票ID',
    '担当僧侶ID',
    '備考・特記',
    '作成日',
    '作成時間',
    '修正日',
    '修正時間',
    '所属寺院ID',
    RESERVATION_DETAILS_HEADER
  ];

  const memorialRows = filteredMemorialServices.map((s) => {
    const [cDate, cTime, uDate, uTime] = getExportAuditRowValues(s);
    return [
      s.id,
      getTempleLabel(s.templeId),
      s.scheduledDate || '',
      s.scheduledTime || '',
      s.endTime || '',
      s.memorialType || '',
      s.chiefMourner || '',
      s.dharmaName || '',
      s.deceasedName || '',
      s.priestName || '',
      s.venue || '',
      s.address || '',
      s.attendeeCount || 0,
      s.offeringAmount || 0,
      s.tobaCount || 0,
      s.tobaType || '',
      s.tobaFee || 0,
      (s.tobaSponsors || []).filter(Boolean).join('、'),
      s.status || '未入金',
      s.receptionCheckedIn ? 'チェックイン済' : '未受付',
      s.accountingRecorded ? '記帳済' : '未記帳',
      s.householdId || '',
      s.deceasedId || '',
      s.transactionId || '',
      s.priestId || '',
      s.notes || '',
      cDate,
      cTime,
      uDate,
      uTime,
      getTempleId(s.templeId),
      serializeReservationDetails(s)
    ];
  });

  // 7. Temple Todos Sheet Rows (寺院ToDo) - Unified with Excel
  const todoHeaders = [
    'ToDo-ID',
    '所属寺院',
    '期日',
    '予定時刻',
    'タスク・行事名',
    '区分カテゴリ',
    '重要度',
    '完了状況',
    '関連施主名',
    '世帯ID',
    '法事予約ID',
    '備考メモ',
    '作成日',
    '作成時間',
    '修正日',
    '修正時間',
    '所属寺院ID',
    '作成日時'
  ];

  const todoRows = filteredTodos.map((t) => {
    const [cDate, cTime, uDate, uTime] = getExportAuditRowValues(t);
    return [
      t.id,
      getTempleLabel(t.templeId),
      t.dueDate || '',
      t.dueTime || '',
      t.title || '',
      t.category || '法事',
      t.priority === 'urgent' ? '至急' : t.priority === 'high' ? '高' : t.priority === 'medium' ? '中' : '低',
      t.completed ? '完了' : '未完了',
      t.contactName || t.householdHeadName || '',
      t.householdId || '',
      t.serviceId || t.relatedServiceId || '',
      t.notes || '',
      cDate,
      cTime,
      uDate,
      uTime,
      getTempleId(t.templeId),
      t.createdAt || cDate
    ];
  });

  // 8. Transactions Sheet Rows (出納・会計 & 出納アーカイブ)
  // 日常の保存では既存のシート配置（isArchived）を厳密に維持し、勝手なアーカイブ移動は行わない。
  // 過年度データのアーカイブ化は「会計年度が過ぎた後の初めての履歴整理」でのみ安全に実行される。
  const activeTransactions: Transaction[] = [];
  const archiveTransactions: Transaction[] = [];
  for (const t of filteredTransactions) {
    if (t.isArchived) {
      archiveTransactions.push(t);
    } else {
      activeTransactions.push(t);
    }
  }

  const transactionHeaders = [
    '伝票ID',
    '所属寺院',
    '日付',
    '収支区分',
    '勘定科目',
    '金額',
    '施主・支払者名',
    '支払方法',
    '領収書番号',
    '世帯ID',
    '備考',
    '作成日',
    '作成時間',
    '修正日',
    '修正時間',
    '所属寺院ID'
  ];

  const mapTxToRow = (t: Transaction) => {
    const [cDate, cTime, uDate, uTime] = getExportAuditRowValues(t);
    return [
      t.id,
      getTempleLabel(t.templeId),
      t.date || '',
      t.type || '収入',
      t.category || '',
      t.amount || 0,
      t.householdHeadName || '',
      t.paymentMethod || '現金受付',
      t.receiptNumber || '',
      t.householdId || '',
      t.notes || '',
      cDate,
      cTime,
      uDate,
      uTime,
      getTempleId(t.templeId)
    ];
  };

  const transactionRows = activeTransactions.map(mapTxToRow);
  const archiveTransactionRows = archiveTransactions.map(mapTxToRow);

  // 9. Master Options Rows (区分・勘定科目マスタ) - Unified with Excel
  const masterHeaders = [
    '区分１',
    '区分２',
    '総代・世話人',
    '収入の部 (勘定科目)',
    '支出の部 (勘定科目)',
    '決済方法'
  ];

  const map = exportOptions?.templeMasterOptionsMap || {};

  const makeMasterRows = (m: MasterOptions): string[][] => {
    const hTypes = m.householdTypes ?? [];
    const sts = m.statuses ?? [];
    const dsts = m.districts ?? [];
    const incs = m.incomeCategories ?? [];
    const exps = m.expenseCategories ?? [];
    const pays = m.paymentMethods ?? [];

    const maxMasterRows = Math.max(
      hTypes.length,
      sts.length,
      dsts.length,
      incs.length,
      exps.length,
      pays.length
    );

    const rows: string[][] = [];
    for (let i = 0; i < maxMasterRows; i++) {
      rows.push([
        hTypes[i] || '',
        sts[i] || '',
        dsts[i] || '',
        incs[i] || '',
        exps[i] || '',
        pays[i] || ''
      ]);
    }
    return rows;
  };

  // 10. Notice Template Rows (案内文テンプレート) - Unified with Excel
  const allTemplatesList = exportOptions?.allNoticeTemplates ?? getAllSavedNoticeTemplates();
  const templateHeaders = ['テンプレートID', 'テンプレート名称', '用紙種別', '法要区分', '案内文本文', '最終更新日時', '文書タイトル'];
  const templateRows = allTemplatesList.map((t) => [
    t.id,
    t.name,
    formatNoticeTemplatePaperType(t.type),
    t.category === 'higan' ? '彼岸法要' : t.category === 'niibon' ? '新盆法要' : t.category === 'memorial' ? '年回忌法要' : t.category === 'general' ? '年中行事' : '自由文書',
    t.content || '',
    new Date().toLocaleString('ja-JP'),
    t.title || '',
  ]);

  // Prepare batchUpdate update data and clear ranges
  const updateDataList: { range: string; values: any[][] }[] = [];
  const sheetCapacities: { sheetName: string; requiredRows: number; requiredCols: number }[] = [];

  // Helper to calculate required columns
  const getColCount = (headers: string[], rows: any[][]): number => {
    let max = headers.length;
    for (const r of rows) {
      if (r && r.length > max) max = r.length;
    }
    return max;
  };

  // Helper to chunk large arrays into manageable sizes for Google Sheets API limits (unlimited total dataset size)
  const addChunkedUpdates = (sheetName: string, allRows: any[][], chunkSize = 1000) => {
    if (!shouldIncludeSheet(sheetName)) return;

    if (allRows.length === 0) return;
    
    // Register needed capacity for automatic grid expansion (no row/column limits)
    const maxCols = allRows.reduce((max, r) => (r && r.length > max ? r.length : max), 1);
    sheetCapacities.push({
      sheetName,
      requiredRows: allRows.length,
      requiredCols: maxCols,
    });

    for (let i = 0; i < allRows.length; i += chunkSize) {
      const chunk = allRows.slice(i, i + chunkSize);
      const startRow = i + 1;
      updateDataList.push({
        range: `'${sheetName.replace(/'/g, "''")}'!A${startRow}`,
        values: chunk,
      });
    }
  };

  const mainTempleSheetName = isIndividualExport ? '寺院情報' : '寺院一覧（本寺・兼務）';
  addChunkedUpdates(mainTempleSheetName, [templeHeaders, ...templeRows]);

  addChunkedUpdates('檀家名簿', [householdHeaders, ...householdRows]);
  addChunkedUpdates('家族構成', [familyHeaders, ...familyRows]);
  addChunkedUpdates('過去帳', [pastRecordHeaders, ...pastRows]);
  addChunkedUpdates('法事予約', [memorialServiceHeaders, ...memorialRows]);
  addChunkedUpdates('寺院ToDo', [todoHeaders, ...todoRows]);
  addChunkedUpdates('出納・会計', [transactionHeaders, ...transactionRows]);
  addChunkedUpdates('出納アーカイブ', [transactionHeaders, ...archiveTransactionRows]);

  if (isIndividualExport && currentSingleTemple) {
    const templeMaster = getTempleMasterOptions(targetTempleId, map, allTemples, currentMaster);
    const sheetName = `マスタ_${currentSingleTemple.shortName || currentSingleTemple.name}`;
    addChunkedUpdates(sheetName, [masterHeaders, ...makeMasterRows(templeMaster)]);
  } else {
    allTemples.forEach((t) => {
      if (!t.isMain && (t.name === '新兼務寺院' || !t.name?.trim())) return;
      const tId = t.id || 'temple-main';
      const templeMaster = getTempleMasterOptions(tId, map, allTemples, currentMaster);
      const sheetName = `マスタ_${t.shortName || t.name}`;
      addChunkedUpdates(sheetName, [masterHeaders, ...makeMasterRows(templeMaster)]);
    });
  }

  addChunkedUpdates('案内文テンプレート', [templateHeaders, ...templateRows]);

  // 11. Priests List (登録僧侶一覧)
  const priestHeaders = [
    '僧侶ID',
    '所属寺院',
    '僧侶名',
    'フリガナ',
    '役職・区分',
    '檀務担当',
    '表示色',
    '所属寺院名',
    '電話番号',
    'メールアドレス',
    '備考・特記',
    '自動連携区分',
    '所属寺院ID'
  ];

  const priestsToExport: Priest[] = exportOptions?.priests !== undefined
    ? exportOptions.priests
    : allTemples.filter((t) => shouldRegisterChiefPriest(t.chiefPriest)).map((t) => ({
        id: `priest-chief-${t.id || 'temple-main'}`,
        name: t.chiefPriest || '',
        furigana: '',
        role: t.isMain ? '本寺住職' : '兼務寺住職',
        templeId: t.id || 'temple-main',
        templeName: `${t.mountainName ? t.mountainName + ' ' : ''}${t.name}`,
        phone: t.phone || '',
        notes: t.isMain ? '本寺代表役員住職' : '兼務寺住職',
        isAutoChief: true,
        isMainChief: t.isMain || false,
        isDanmuAssigned: true,
      })).filter((p) => p.name.trim() !== '');

  const priestRows = priestsToExport.map((p) => [
    p.id,
    getTempleLabel(p.templeId),
    p.name || '',
    p.furigana || '',
    p.role || '僧侶',
    isDanmuPriest(p) ? '担当' : '対象外',
    p.color || '',
    p.templeName || getTempleLabel(p.templeId),
    p.phone || '',
    p.email || '',
    p.notes || '',
    p.isAutoChief ? '住職自動連携' : '手動登録',
    getTempleId(p.templeId),
  ]);

  addChunkedUpdates('登録僧侶一覧', [priestHeaders, ...priestRows]);

  // 12. Batch Accounting Config (一括会計設定: 設定情報専用テーブル)
  const activeBatchData = exportOptions?.batchAccountingData !== undefined
    ? exportOptions.batchAccountingData
    : getSavedBatchAccountingData(targetTempleId);
  const activeBatchConfig = exportOptions?.batchAccountingConfig !== undefined ? exportOptions.batchAccountingConfig : getSavedBatchAccountingConfig(targetTempleId) || (activeBatchData ? {
    id: `config-${targetTempleId}`,
    configDate: activeBatchData.configDate,
    cat1: activeBatchData.cat1,
    notes1: activeBatchData.notes1,
    defaultAmount1: activeBatchData.defaultAmount1,
    cat2: activeBatchData.cat2,
    notes2: activeBatchData.notes2,
    defaultAmount2: activeBatchData.defaultAmount2,
    cat3: activeBatchData.cat3,
    notes3: activeBatchData.notes3,
    defaultAmount3: activeBatchData.defaultAmount3,
    appliedPreset: activeBatchData.appliedPreset,
    templeId: activeBatchData.templeId,
    lastSavedAt: activeBatchData.lastSavedAt,
  } : undefined);
  const { headers: batchConfigHeaders, rows: batchConfigRows } = convertBatchAccountingConfigToRows(
    activeBatchConfig,
    allTemples
  );
  addChunkedUpdates('一括会計設定', [batchConfigHeaders, ...(exportOptions?.batchAccountingConfig === null ? [] : batchConfigRows)]);

  // 13. Batch Accounting Reception Entries (一括会計受付: 世帯入力明細テーブル)
  const { headers: batchHeaders, rows: batchRows } = convertBatchAccountingToRows(
    activeBatchData || undefined,
    filteredHouseholds,
    allTemples
  );
  addChunkedUpdates('一括会計受付', [batchHeaders, ...batchRows]);

  // 14. Operation & Deletion History (操作・削除履歴: 共同管理用・新規/編集/削除ログ)
  const deletedHeaders = [
    '履歴ID',
    '種別',
    '対象エンティティ',
    '対象ID',
    '対象名称/内容',
    '操作日時',
    '日時(ms)',
    '所属寺院',
    '所属寺院ID',
    '操作者',
    '端末・環境',
    '変更差分詳細'
  ];

  const deletedLogsToExport: DeletedRecordEntry[] = capturedDisplayLogs;

  const maintenance = typeof window !== 'undefined' ? await maintenanceClient(spreadsheetId) : null;
  // Other tabs' pending logs must not be acknowledged without their records.
  const exportLogs = await auditForExport(deletedLogsToExport.slice(0, MAX_DELETED_LOG_LENGTH), !!maintenance?.view, true, auditRevisionAtStart);
  const deletedRows = exportLogs.map((entry, idx) => {
    const diffCell = formatGoogleSheetDiffCell(entry);

    return [
      entry.logId || `LOG-${idx + 1}`,
      entry.actionType || 'delete',
      entry.entityType || '',
      entry.id || '',
      entry.label || '',
      entry.deletedAt || '',
      String(entry.deletedTimestamp || ''),
      getTempleLabel(entry.templeId),
      getTempleId(entry.templeId),
      normalizeLogOperator(entry.operator),
      entry.deviceInfo || '',
      diffCell,
    ];
  });

  addChunkedUpdates('操作・削除履歴', [deletedHeaders, ...deletedRows]);

  // 15. Disaster & War Memorial Events (戦没・災害物故者命日設定)
  const disasterEvents = exportOptions?.disasterEvents || getSavedDisasterMemorialEvents();
  const { headers: disasterHeaders, rows: disasterRows } = convertDisasterEventsToRows(disasterEvents);
  addChunkedUpdates('戦没・災害物故者命日設定', [disasterHeaders, ...disasterRows]);

  // Save changed rows in one atomic request, retaining deleted rows as tombstones.
  const plan = sheetsExportCache.plan(
    `${spreadsheetId}:${exportOptions?.targetTempleId || 'ALL'}`,
    updateDataList.map(update => {
      const isConfig = update.range.startsWith("'一括会計設定'!");
      const isReception = update.range.startsWith("'一括会計受付'!");
      if (!isConfig && !isReception) return update;
      const source = isConfig ? activeBatchConfig : activeBatchData;
      const headers = isConfig ? batchConfigHeaders : batchHeaders;
      return { ...update, comparisonValues: update.values.map((row, index) => {
        if (index === 0 && update.range.endsWith('!A1')) return row;
        // Ignore only generated fallbacks, retaining real saved dates in the
        // comparison. The actual spreadsheet output keeps its existing format.
        return row.map((value, column) => {
          if (headers[column] === '受付日付' && !source?.configDate) return '';
          if (headers[column] === '最終更新日時' && !source?.lastSavedAt) return '';
          return value;
        });
      }) };
    }),
    exportOptions?.onlyChangedTables === true,
  );
  if (plan.updates.length === 0) return;
  try {
    exportOptions?.onProgress?.('保存先のシート構成を確認しています');
    const { sheets } = await ensureAllSheetsExist(accessToken, spreadsheetId, temples, exportOptions,
      sheetCapacities.filter(cap => plan.changed.has(cap.sheetName)));
    await saveIncrementalRows(accessToken, spreadsheetId, updateDataList, sheets, fetchWithRetry, exportOptions?.reviewedMerge === true, plan.changed, undefined, exportOptions?.onProgress, exportOptions?.deletedRecordIds);
    plan.commit();
  } catch (error) {
    // A timeout can leave the server outcome unknown. Never reuse that baseline.
    sheetsExportCache.invalidate();
    throw error;
  }

  // 檀家名簿の書き込みが含まれている場合、緯度・経度の列書式を確実に数値形式（0.000000）にフォーマットして日付化を防止
  if (plan.changed.has('檀家名簿')) {
    await formatHouseholdCoordinatesInSheets(accessToken, spreadsheetId).catch((err) => {
      console.warn('formatHouseholdCoordinatesInSheets warning:', err);
    });
  }
}

/**
 * Cleanly write and replace specific table(s) in Google Sheets with local terminal records.
 * Clears the existing rows of specified table(s) and replaces with local records without touching other sheets.
 */
export async function exportSpecificTablesToSheets(
  accessToken: string,
  spreadsheetId: string,
  targetTables: string[],
  templeInfo: TempleInfo,
  households: Household[],
  pastRecords: PastRecord[],
  memorialServices: MemorialService[],
  transactions: Transaction[],
  masterOptions?: MasterOptions,
  noticeTemplates?: { higan: string; niibon: string },
  templeTodos?: TempleTodo[],
  temples?: TempleProfile[],
  exportOptions?: {
    targetTempleId?: string | 'ALL';
    templeMasterOptionsMap?: Record<string, MasterOptions>;
    priests?: Priest[];
    deletedRecords?: DeletedRecordEntry[];
    batchAccountingData?: BatchAccountingData;
    disasterEvents?: DisasterMemorialEvent[];
  }
): Promise<void> {
  return exportToSheets(
    accessToken,
    spreadsheetId,
    templeInfo,
    households,
    pastRecords,
    memorialServices,
    transactions,
    masterOptions,
    noticeTemplates,
    templeTodos,
    temples,
    {
      ...exportOptions,
      targetTablesOnly: targetTables,
    }
  );
}

export interface SheetsImportResult {
  householdReviews?: HouseholdReview[];
  allNoticeTemplates?: NoticeTemplateItem[];
  batchAccountingConfig?: BatchAccountingConfig | null;
  needsFiscalRetentionSync?: boolean;
  templeInfo?: TempleInfo;
  temples?: TempleProfile[];
  households: Household[];
  familyMembers: FamilyMember[];
  pastRecords: PastRecord[];
  memorialServices: MemorialService[];
  transactions: Transaction[];
  masterOptions?: MasterOptions;
  templeMasterOptionsMap?: Record<string, MasterOptions>;
  noticeTemplates?: { higan: string; niibon: string };
  templeTodos?: TempleTodo[];
  priests?: Priest[];
  deletedRecords?: DeletedRecordEntry[];
  batchAccountingData?: BatchAccountingData;
  disasterEvents?: DisasterMemorialEvent[];
  hasAnyData: boolean;
  totalRecordsCount: number;
}

// Import all app data from Google Sheets (matching Excel specification exactly)
async function importFromSheetsCore(
  accessToken: string,
  spreadsheetId: string,
  options?: {
    targetTempleId?: string | 'ALL';
    defaultTempleId?: string;
    priests?: Priest[];
    requireCompleteSchema?: boolean;
    readOnly?: boolean;
    discardPendingLocalChanges?: boolean;
    startupReset?: boolean;
    discardOwnPendingLocalChanges?: boolean;
    allowUncertainComparison?: boolean;
  }
): Promise<SheetsImportResult> {
  const resetScope = options?.startupReset && options.requireCompleteSchema && options.readOnly ? await captureStartupReset(spreadsheetId) : options?.discardOwnPendingLocalChanges && options.requireCompleteSchema && options.readOnly ? await captureCurrentPageReset(spreadsheetId) : undefined;
  const yieldToScreen = createSyncYield();
  const maintenance = typeof window !== 'undefined' ? await maintenanceClient(spreadsheetId) : null;
  const maintenanceRevision = await maintenance?.beginRead(accessToken);
  // The remote workbook may have changed on another device or directly in Sheets.
  sheetsExportCache.invalidate();
  // 1. Fetch spreadsheet metadata including gridProperties (rowCount, columnCount) to safely paginate large sheets
  const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title,gridProperties)`;
  const metaRes = await fetchWithRetry(metaUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!metaRes.ok) {
    const errorBody = await metaRes.json().catch(() => ({}));
    handleGoogleApiError(metaRes, errorBody, 'Google スプレッドシートのメタデータ取得に失敗しました');
  }

  const metaData = await metaRes.json();
  const rawSheets: any[] = (metaData.sheets || []).filter((s: any) => !isMaintenanceSheet(s.properties?.title || ""));
  const allSheetNames: string[] = rawSheets.map((s: any) => s.properties?.title || '').filter(Boolean);

  if (allSheetNames.length === 0) {
    throw new Error('スプレッドシート内にシートが見つかりませんでした。');
  }

  if (rawSheets.some(sheet => !sheet.properties?.title || !Number.isInteger(sheet.properties?.gridProperties?.rowCount) || sheet.properties.gridProperties.rowCount < 1)) {
    throw new Error('Googleシートの構成情報が不完全です。読み込みを中止しました。');
  }
  const sheetDataMap = await readAllSheetData(rawSheets, async ranges => {
    const query = ranges.map(range => 'ranges=' + encodeURIComponent(range)).join('&');
    const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + spreadsheetId + '/values:batchGet?' + query + '&valueRenderOption=FORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING';
    const response = await fetchWithRetry(url, { headers: { Authorization: 'Bearer ' + accessToken } });
    if (!response.ok) {
      throw new Error('Googleシートを完全に読み取れませんでした（HTTP ' + response.status + '）。書き込みを停止しました。');
    }
    const data = await response.json();
    if (!Array.isArray(data.valueRanges)) throw new Error('Googleシートの読込応答が不完全です。');
    return data.valueRanges;
  });

  const physicalSnapshot = hideTombstones(sheetDataMap);
  const getSheetDataByName = (sheetName?: string): { headers: string[]; rows: string[][] } => {
    if (!sheetName) return { headers: [], rows: [] };
    if (sheetDataMap.has(sheetName)) {
      return sheetDataMap.get(sheetName)!;
    }
    for (const [key, val] of sheetDataMap.entries()) {
      if (
        key === sheetName ||
        key.toLowerCase() === sheetName.toLowerCase() ||
        key.replace(/[\s_（）()]/g, '') === sheetName.replace(/[\s_（）()]/g, '')
      ) {
        return val;
      }
    }
    return { headers: [], rows: [] };
  };

  const findSheet = (aliases: string[], discriminatingHeaders: string[] = []): string | undefined => {
    const normalize = (s: string) => s.toLowerCase().replace(/[\s_（）()・/\\-]/g, '');

    // 1. Exact match pass first
    for (const a of aliases) {
      const cleanA = normalize(a);
      const found = allSheetNames.find((name) => normalize(name) === cleanA);
      if (found) return found;
    }

    // 2. Keyword priority pass with disambiguation
    for (const a of aliases) {
      const cleanA = normalize(a);
      const found = allSheetNames.find((name) => {
        const cleanName = normalize(name);
        // Guard against false match: when searching for transactions/出納, never match '一括会計設定' or '一括会計受付'
        if (cleanA.includes('出納') || cleanA === '会計') {
          if (cleanName.includes('一括会計') || cleanName.includes('設定') || cleanName.includes('受付')) {
            return false;
          }
        }
        return cleanName.includes(cleanA);
      });
      if (found) {
        if (discriminatingHeaders.length > 0) {
          const { headers } = getSheetDataByName(found);
          const hasHeaderMatch = discriminatingHeaders.some((dh) => findColIdx(headers, [dh]) !== -1);
          if (hasHeaderMatch) return found;
        } else {
          return found;
        }
      }
    }

    // 3. Fallback to column header inspection
    if (discriminatingHeaders.length > 0) {
      for (const name of allSheetNames) {
        const { headers } = getSheetDataByName(name);
        if (headers.length > 0) {
          const matchCount = discriminatingHeaders.filter((dh) => findColIdx(headers, [dh]) !== -1).length;
          if (matchCount >= Math.min(2, discriminatingHeaders.length)) {
            return name;
          }
        }
      }
    }

    return undefined;
  };

  const cleanStr = (s: string) => String(s || '').trim().toLowerCase().replace(/[\s\r\n_（）()【】\[\]/・\-]/g, '');

  // 緯度・経度の安全パース（日付文字列 "1958/01/01" や異常値が混入しても座標としてパースせず undefined を返す）
  const parseCoordinateValue = (val: any, min: number, max: number): number | undefined => {
    if (val === undefined || val === null || val === '') return undefined;
    const str = String(val).trim();
    // 日付形式（1958/01/01 や 1958-01-01 などスラッシュや年月日の文字が入ったもの）は座標ではないため確実に除外
    if (str.includes('/') || str.includes('年') || str.includes('月') || str.includes('日')) {
      return undefined;
    }
    if (str.lastIndexOf('-') > 0) {
      return undefined;
    }
    const num = Number(str);
    if (isNaN(num)) return undefined;
    // 妥当な座標範囲チェック
    if (num < min || num > max) return undefined;
    return Math.round(num * 1000000) / 1000000;
  };

  const findColIdx = (headers: string[], aliases: string[]): number => {
    if (!headers || headers.length === 0) return -1;
    const cleanHeaders = headers.map(cleanStr);

    // 1. Exact match pass (highest priority)
    for (const a of aliases) {
      const cleanA = cleanStr(a);
      if (!cleanA) continue;
      const idx = cleanHeaders.findIndex((h) => h === cleanA);
      if (idx !== -1) return idx;
    }

    // 2. Contains match pass (only when alias is specific and header contains alias; NEVER alias contains header)
    for (const a of aliases) {
      const cleanA = cleanStr(a);
      if (!cleanA || cleanA.length < 2) continue;
      // Do not allow generic short words to match longer composite column headers
      if (['id', 'no', '名', '区分', '金額', '種別', '状態', '役職', '備考', 'メモ'].includes(cleanA)) continue;

      const idx = cleanHeaders.findIndex((h) => h.includes(cleanA));
      if (idx !== -1) return idx;
    }

    return -1;
  };

  // 1. Parse Temple Profiles List (寺院一覧（本寺・兼務） / 寺院一覧 / 寺院情報)
  const templeSheetName = findSheet(['寺院一覧（本寺・兼務）', '寺院一覧', '寺院情報', '寺院プロファイル']);
  const { headers: templeHeaders, rows: templeListRows } = getSheetDataByName(templeSheetName);
  const parsedTemples: TempleProfile[] = [];

  if (templeListRows.length > 0) {
    const tIdIdx = findColIdx(templeHeaders, ['寺院ID', 'ID', 'id']);
    const isMainIdx = findColIdx(templeHeaders, ['寺院区分', '区分', '種別', 'isMain']);
    const nameIdx = findColIdx(templeHeaders, ['寺院名', '名称', 'name']);
    const mountainIdx = findColIdx(templeHeaders, ['山号', 'mountainName']);
    const sectIdx = findColIdx(templeHeaders, ['宗派', 'sect']);
    const priestIdx = findColIdx(templeHeaders, ['住職名', '住職', 'chiefPriest']);
    const zipIdx = findColIdx(templeHeaders, ['郵便番号', 'postalCode']);
    const addrIdx = findColIdx(templeHeaders, ['住所', 'address']);
    const phoneIdx = findColIdx(templeHeaders, ['電話番号', '電話', 'phone']);
    const faxIdx = findColIdx(templeHeaders, ['FAX番号', 'FAX', 'fax']);
    const webIdx = findColIdx(templeHeaders, ['ホームページ', 'HP', 'website']);
    const bankIdx = findColIdx(templeHeaders, ['銀行振込口座', '口座', '銀行口座', 'bankInfo']);
    const bonIdx = findColIdx(templeHeaders, ['お盆時期', 'お盆', '盆時期', 'bonSeason']);
    const fySmIdx = findColIdx(templeHeaders, ['会計年度開始月', '年度開始月', 'fiscalYearStartMonth']);
    const fySdIdx = findColIdx(templeHeaders, ['会計年度開始日', '年度開始日', 'fiscalYearStartDay']);
    const fyEmIdx = findColIdx(templeHeaders, ['会計年度終了月', '年度終了月', 'fiscalYearEndMonth']);
    const fyEdIdx = findColIdx(templeHeaders, ['会計年度終了日', '年度終了日', 'fiscalYearEndDay']);
    const toba1Idx = findColIdx(templeHeaders, ['塔婆申込１', '塔婆申込1', '塔婆申込１名称', '塔婆申込1名称', '塔婆1', '塔婆１', 'tobaType1']);
    const toba2Idx = findColIdx(templeHeaders, ['塔婆申込２', '塔婆申込2', '塔婆申込２名称', '塔婆申込2名称', '塔婆2', '塔婆２', 'tobaType2']);
    const toba3Idx = findColIdx(templeHeaders, ['塔婆申込３', '塔婆申込3', '塔婆申込３名称', '塔婆申込3名称', '塔婆3', '塔婆３', 'tobaType3']);
    const fee1Idx = findColIdx(templeHeaders, ['集金項目１', '集金項目1', '集金1', '集金１', 'feeType1']);
    const fee1CatIdx = findColIdx(templeHeaders, ['集金項目１勘定科目', '集金項目1勘定科目', '集金１勘定科目', '集金1勘定科目', '集金項目１科目', '集金1科目', 'feeType1Category']);
    const fee1AmtIdx = findColIdx(templeHeaders, ['集金項目１基準金額', '集金項目1基準金額', '集金１基準金額', '集金1基準金額', '集金項目１標準金額', '集金1標準金額', '集金１金額', '集金1金額', 'feeType1DefaultAmount']);
    const fee2Idx = findColIdx(templeHeaders, ['集金項目２', '集金項目2', '集金2', '集金２', 'feeType2']);
    const fee2CatIdx = findColIdx(templeHeaders, ['集金項目２勘定科目', '集金項目2勘定科目', '集金２勘定科目', '集金2勘定科目', '集金項目２科目', '集金2科目', 'feeType2Category']);
    const fee2AmtIdx = findColIdx(templeHeaders, ['集金項目２基準金額', '集金項目2基準金額', '集金２基準金額', '集金2基準金額', '集金項目２標準金額', '集金2標準金額', '集金２金額', '集金2金額', 'feeType2DefaultAmount']);
    const fee3Idx = findColIdx(templeHeaders, ['集金項目３', '集金項目3', '集金3', '集金３', 'feeType3']);
    const fee3CatIdx = findColIdx(templeHeaders, ['集金項目３勘定科目', '集金項目3勘定科目', '集金３勘定科目', '集金3勘定科目', '集金項目３科目', '集金3科目', 'feeType3Category']);
    const fee3AmtIdx = findColIdx(templeHeaders, ['集金項目３基準金額', '集金項目3基準金額', '集金３基準金額', '集金3基準金額', '集金項目３標準金額', '集金3標準金額', '集金３金額', '集金3金額', 'feeType3DefaultAmount']);
    const evNotesIdx = findColIdx(templeHeaders, ['年間行事特記', '行事特記', 'annualEventsNotes']);
    const colorIdx = findColIdx(templeHeaders, ['テーマカラー', 'カラー', 'color']);
    const updIdx = findColIdx(templeHeaders, ['更新日時', 'updatedAt', '更新日', 'タイムスタンプ']);
    const creIdx = findColIdx(templeHeaders, ['作成日時', 'createdAt', '作成日']);

    for (let i = 0; i < templeListRows.length; i++) {
      const row = templeListRows[i];
      if (!row || row.length === 0 || !row[0]) continue;
      const tId = String((tIdIdx !== -1 ? row[tIdIdx] : row[0]) || '').trim();
      const rawIsMain = isMainIdx !== -1 ? String(row[isMainIdx] || '') : String(row[1] || '');
      const isMain = rawIsMain.includes('本寺') || rawIsMain.toLowerCase() === 'true' || i === 0;

      const bonSeason = bonIdx !== -1 && row[bonIdx] ? (String(row[bonIdx]).trim() as any) : undefined;
      const fiscalYearStartMonth = fySmIdx !== -1 && row[fySmIdx] ? parseInt(String(row[fySmIdx]), 10) || undefined : undefined;
      const fiscalYearStartDay = fySdIdx !== -1 && row[fySdIdx] ? parseInt(String(row[fySdIdx]), 10) || undefined : undefined;
      const fiscalYearEndMonth = fyEmIdx !== -1 && row[fyEmIdx] ? parseInt(String(row[fyEmIdx]), 10) || undefined : undefined;
      const fiscalYearEndDay = fyEdIdx !== -1 && row[fyEdIdx] ? parseInt(String(row[fyEdIdx]), 10) || undefined : undefined;
      const tobaType1 = toba1Idx !== -1 && row[toba1Idx] !== undefined && row[toba1Idx] !== '' ? String(row[toba1Idx]).trim() : undefined;
      const tobaType2 = toba2Idx !== -1 && row[toba2Idx] !== undefined ? String(row[toba2Idx]).trim() : undefined;
      const tobaType3 = toba3Idx !== -1 && row[toba3Idx] !== undefined ? String(row[toba3Idx]).trim() : undefined;
      const feeType1 = fee1Idx !== -1 && row[fee1Idx] !== undefined ? String(row[fee1Idx]).trim() : undefined;
      const feeType1Category = fee1CatIdx !== -1 && row[fee1CatIdx] !== undefined ? String(row[fee1CatIdx]).trim() : undefined;
      const fee1AmtRaw = fee1AmtIdx !== -1 ? row[fee1AmtIdx] : undefined;
      const feeType1DefaultAmount = fee1AmtRaw !== undefined && fee1AmtRaw !== '' && !isNaN(Number(String(fee1AmtRaw).replace(/[^0-9.-]/g, ''))) ? Number(String(fee1AmtRaw).replace(/[^0-9.-]/g, '')) : undefined;
      const feeType2 = fee2Idx !== -1 && row[fee2Idx] !== undefined ? String(row[fee2Idx]).trim() : undefined;
      const feeType2Category = fee2CatIdx !== -1 && row[fee2CatIdx] !== undefined ? String(row[fee2CatIdx]).trim() : undefined;
      const fee2AmtRaw = fee2AmtIdx !== -1 ? row[fee2AmtIdx] : undefined;
      const feeType2DefaultAmount = fee2AmtRaw !== undefined && fee2AmtRaw !== '' && !isNaN(Number(String(fee2AmtRaw).replace(/[^0-9.-]/g, ''))) ? Number(String(fee2AmtRaw).replace(/[^0-9.-]/g, '')) : undefined;
      const feeType3 = fee3Idx !== -1 && row[fee3Idx] !== undefined ? String(row[fee3Idx]).trim() : undefined;
      const feeType3Category = fee3CatIdx !== -1 && row[fee3CatIdx] !== undefined ? String(row[fee3CatIdx]).trim() : undefined;
      const fee3AmtRaw = fee3AmtIdx !== -1 ? row[fee3AmtIdx] : undefined;
      const feeType3DefaultAmount = fee3AmtRaw !== undefined && fee3AmtRaw !== '' && !isNaN(Number(String(fee3AmtRaw).replace(/[^0-9.-]/g, ''))) ? Number(String(fee3AmtRaw).replace(/[^0-9.-]/g, '')) : undefined;
      const annualEventsNotes = evNotesIdx !== -1 && row[evNotesIdx] ? String(row[evNotesIdx]).trim() : undefined;
      const updatedAt = updIdx !== -1 && row[updIdx] ? String(row[updIdx]).trim() : undefined;
      const createdAt = creIdx !== -1 && row[creIdx] ? String(row[creIdx]).trim() : undefined;

      parsedTemples.push({
        id: tId || (isMain ? 'temple-main' : `temple-sub-${i + 1}`),
        isMain,
        name: String((nameIdx !== -1 ? row[nameIdx] : row[2]) || (isMain ? INITIAL_TEMPLE_INFO.name : `兼務寺院${i + 1}`)).trim(),
        mountainName: String((mountainIdx !== -1 ? row[mountainIdx] : row[3]) || '').trim(),
        sect: String((sectIdx !== -1 ? row[sectIdx] : row[4]) || '').trim(),
        chiefPriest: String((priestIdx !== -1 ? row[priestIdx] : row[5]) || '').trim(),
        postalCode: String((zipIdx !== -1 ? row[zipIdx] : row[6]) || '').trim(),
        address: String((addrIdx !== -1 ? row[addrIdx] : row[7]) || '').trim(),
        phone: String((phoneIdx !== -1 ? row[phoneIdx] : row[8]) || '').trim(),
        fax: String((faxIdx !== -1 ? row[faxIdx] : row[9]) || '').trim(),
        website: String((webIdx !== -1 ? row[webIdx] : row[10]) || '').trim(),
        bankInfo: String((bankIdx !== -1 ? row[bankIdx] : row[11]) || '').trim(),
        bonSeason,
        fiscalYearStartMonth,
        fiscalYearStartDay,
        fiscalYearEndMonth,
        fiscalYearEndDay,
        tobaType1: tobaType1 !== undefined ? tobaType1 : (isMain ? '施餓鬼塔婆' : undefined),
        tobaType2,
        tobaType3,
        feeType1,
        feeType1Category,
        feeType1DefaultAmount,
        feeType2,
        feeType2Category,
        feeType2DefaultAmount,
        feeType3,
        feeType3Category,
        feeType3DefaultAmount,
        ...readCheckLabels(templeHeaders, row),
        annualEventsNotes,
        color: String((colorIdx !== -1 ? row[colorIdx] : row[12]) || (isMain ? '#D4AF37' : '#1F4E79')).trim(),
        updatedAt,
        createdAt,
      });
    }
  }

  // 2. Parse Single Temple Info (寺院基本情報)
  const templeInfoSheetName = findSheet(['寺院基本情報', '基本情報', '自寺情報']);
  const { rows: templeValues } = getSheetDataByName(templeInfoSheetName);
  let templeInfo: TempleInfo | undefined;
  if (templeValues.length > 0) {
    const map = new Map<string, string>();
    templeValues.forEach((row) => {
      if (row.length >= 2) {
        map.set(String(row[0] || '').trim(), String(row[1] || '').trim());
      }
    });

    if (map.get('寺院名') || map.get('寺院名（本寺）')) {
      const fySm = map.get('会計年度開始月') ? parseInt(map.get('会計年度開始月')!, 10) || undefined : undefined;
      const fySd = map.get('会計年度開始日') ? parseInt(map.get('会計年度開始日')!, 10) || undefined : undefined;
      const fyEm = map.get('会計年度終了月') ? parseInt(map.get('会計年度終了月')!, 10) || undefined : undefined;
      const fyEd = map.get('会計年度終了日') ? parseInt(map.get('会計年度終了日')!, 10) || undefined : undefined;
      const bon = map.get('お盆時期') as any;
      const toba1 = map.get('塔婆申込１') || map.get('塔婆申込1') || map.get('塔婆申込１名称');
      const toba2 = map.get('塔婆申込２') || map.get('塔婆申込2') || map.get('塔婆申込２名称');
      const toba3 = map.get('塔婆申込３') || map.get('塔婆申込3') || map.get('塔婆申込３名称');
      const fee1 = map.get('集金項目１') || map.get('集金項目1') || map.get('集金1') || map.get('集金１');
      const fee1Cat = map.get('集金項目１勘定科目') || map.get('集金項目1勘定科目') || map.get('集金１勘定科目') || map.get('集金1勘定科目') || map.get('集金項目１科目') || map.get('集金1科目');
      const fee1AmtRaw = map.get('集金項目１基準金額') || map.get('集金項目1基準金額') || map.get('集金１基準金額') || map.get('集金1基準金額') || map.get('集金項目１標準金額') || map.get('集金1標準金額');
      const fee1Amt = fee1AmtRaw && !isNaN(Number(fee1AmtRaw.replace(/[^0-9.-]/g, ''))) ? Number(fee1AmtRaw.replace(/[^0-9.-]/g, '')) : undefined;
      const fee2 = map.get('集金項目２') || map.get('集金項目2') || map.get('集金2') || map.get('集金２');
      const fee2Cat = map.get('集金項目２勘定科目') || map.get('集金項目2勘定科目') || map.get('集金２勘定科目') || map.get('集金2勘定科目') || map.get('集金項目２科目') || map.get('集金2科目');
      const fee2AmtRaw = map.get('集金項目２基準金額') || map.get('集金項目2基準金額') || map.get('集金２基準金額') || map.get('集金2基準金額') || map.get('集金項目２標準金額') || map.get('集金2標準金額');
      const fee2Amt = fee2AmtRaw && !isNaN(Number(fee2AmtRaw.replace(/[^0-9.-]/g, ''))) ? Number(fee2AmtRaw.replace(/[^0-9.-]/g, '')) : undefined;
      const fee3 = map.get('集金項目３') || map.get('集金項目3') || map.get('集金3') || map.get('集金３');
      const fee3Cat = map.get('集金項目３勘定科目') || map.get('集金項目3勘定科目') || map.get('集金３勘定科目') || map.get('集金3勘定科目') || map.get('集金項目３科目') || map.get('集金3科目');
      const fee3AmtRaw = map.get('集金項目３基準金額') || map.get('集金項目3基準金額') || map.get('集金３基準金額') || map.get('集金3基準金額') || map.get('集金項目３標準金額') || map.get('集金3標準金額');
      const fee3Amt = fee3AmtRaw && !isNaN(Number(fee3AmtRaw.replace(/[^0-9.-]/g, ''))) ? Number(fee3AmtRaw.replace(/[^0-9.-]/g, '')) : undefined;
      const evNotes = map.get('年間行事特記');
      const uAt = map.get('更新日時') || map.get('修正日時') || map.get('最終更新日時') || map.get('最終出力日時');
      const uDate = map.get('修正日') || map.get('更新日');
      const uTime = map.get('修正時間') || map.get('更新時間');

      templeInfo = {
        id: 'temple-main',
        isMain: true,
        name: map.get('寺院名') || map.get('寺院名（本寺）') || INITIAL_TEMPLE_INFO.name,
        sect: map.get('宗派') || '',
        mountainName: map.get('山号') || '',
        chiefPriest: map.get('住職名') || '',
        postalCode: map.get('郵便番号') || '',
        address: map.get('住所') || '',
        phone: map.get('電話番号') || '',
        fax: map.get('FAX番号') || '',
        website: map.get('ホームページ') || '',
        bankInfo: map.get('銀行振込口座') || '',
        bonSeason: bon || undefined,
        fiscalYearStartMonth: fySm,
        fiscalYearStartDay: fySd,
        fiscalYearEndMonth: fyEm,
        fiscalYearEndDay: fyEd,
        tobaType1: toba1 !== undefined ? toba1 : '施餓鬼塔婆',
        tobaType2: toba2 || undefined,
        tobaType3: toba3 || undefined,
        feeType1: fee1 || undefined,
        feeType1Category: fee1Cat || undefined,
        feeType1DefaultAmount: fee1Amt,
        feeType2: fee2 || undefined,
        feeType2Category: fee2Cat || undefined,
        feeType2DefaultAmount: fee2Amt,
        feeType3: fee3 || undefined,
        feeType3Category: fee3Cat || undefined,
        feeType3DefaultAmount: fee3Amt,
      ...readCheckLabels(CHECK_LABEL_HEADERS, CHECK_LABEL_HEADERS.map(h => map.get(h))),
        annualEventsNotes: evNotes || undefined,
        updatedAt: uAt || undefined,
        updatedDate: uDate || undefined,
        updatedTime: uTime || undefined,
      };
    }
  }

  let temples: TempleProfile[] | undefined = undefined;
  if (parsedTemples.length > 0) {
    temples = parsedTemples;
    if (!templeInfo && parsedTemples[0]) {
      templeInfo = parsedTemples[0];
    }
  } else if (templeInfo) {
    temples = [{ ...templeInfo, id: 'temple-main', isMain: true }];
  }

  const templeNameToIdMap = new Map<string, string>();
  if (temples) {
    temples.forEach((t) => {
      if (t.id) {
        if (t.name) templeNameToIdMap.set(t.name.trim(), t.id);
        if (t.shortName) templeNameToIdMap.set(t.shortName.trim(), t.id);
        if (t.mountainName && t.name) {
          templeNameToIdMap.set(`${t.mountainName} ${t.name}`.trim(), t.id);
        }
      }
    });
  }

  // 2-2. Parse Temple Annual Events (寺院年間行事 / 年間行事計画)
  const annualEventsSheetName = findSheet(['寺院年間行事', '年間行事計画', '年間行事', '行事計画', '寺院行事', '行事一覧']);
  const { headers: aeHeaders, rows: aeValues } = getSheetDataByName(annualEventsSheetName);
  if (aeValues.length > 0) {
    const idIdx = findColIdx(aeHeaders, ['行事ID', 'ID', 'id', 'No']);
    const templeColIdx = findColIdx(aeHeaders, ['所属寺院', '寺院名', '寺院']);
    const templeIdColIdx = findColIdx(aeHeaders, ['所属寺院ID', '寺院ID', 'templeId']);
    const monthIdx = findColIdx(aeHeaders, ['月', '開催月', 'month']);
    const nameIdx = findColIdx(aeHeaders, ['行事名', '名称', '行事', 'name']);
    const dateDescIdx = findColIdx(aeHeaders, ['日程・時期', '日程', '時期', '日付', 'dateDesc']);
    const descIdx = findColIdx(aeHeaders, ['行事内容・備考', '内容', '備考', '説明', 'description']);

    const templeEventsMap = new Map<string, TempleAnnualEvent[]>();

    aeValues.forEach((row, idx) => {
      if (!row || row.length === 0 || !row[0]) return;
      const name = String((nameIdx !== -1 ? row[nameIdx] : row[3]) || '').trim();
      const rawMonth = monthIdx !== -1 ? row[monthIdx] : row[2];
      const monthNum = parseInt(String(rawMonth || '').replace(/[^0-9]/g, ''), 10);
      const month = !isNaN(monthNum) && monthNum >= 1 && monthNum <= 12 ? monthNum : 1;
      if (!name) return;

      let templeId = options?.defaultTempleId || 'temple-main';
      if (templeIdColIdx !== -1 && row[templeIdColIdx]) {
        templeId = String(row[templeIdColIdx]).trim();
      } else if (templeColIdx !== -1 && row[templeColIdx]) {
        const tVal = String(row[templeColIdx]).trim();
        for (const [tName, id] of templeNameToIdMap.entries()) {
          if (tVal.includes(tName) || tName.includes(tVal)) {
            templeId = id;
            break;
          }
        }
      }

      const evId = String((idIdx !== -1 ? row[idIdx] : row[0]) || `AE-${templeId}-${idx + 1}`).trim();
      const dateDesc = String((dateDescIdx !== -1 ? row[dateDescIdx] : row[4]) || '').trim();
      const description = String((descIdx !== -1 ? row[descIdx] : row[5]) || '').trim();

      const ev: TempleAnnualEvent = {
        id: evId,
        month,
        name,
        dateDesc,
        description,
      };

      if (!templeEventsMap.has(templeId)) {
        templeEventsMap.set(templeId, []);
      }
      templeEventsMap.get(templeId)!.push(ev);
    });

    if (templeEventsMap.size > 0) {
      if (temples && temples.length > 0) {
        temples = temples.map((t) => {
          const evs = templeEventsMap.get(t.id);
          if (evs && evs.length > 0) {
            return { ...t, annualEvents: evs };
          }
          return t;
        });
      }
      if (templeInfo) {
        const mainEvs = templeEventsMap.get('temple-main') || templeEventsMap.get(templeInfo.id || '') || Array.from(templeEventsMap.values())[0];
        if (mainEvs && mainEvs.length > 0) {
          templeInfo = { ...templeInfo, annualEvents: mainEvs };
        }
      }
    }
  }

  const isCheckMark = (val: any): boolean => {
    const str = String(val || '').trim();
    if (!str) return false;
    if (['未申込', '未対象', '無', 'なし', '無し', 'false', '0', '未', '×'].includes(str.toLowerCase())) return false;
    return (
      str === '申込' ||
      str === '申込済' ||
      str === '対象' ||
      str === '有' ||
      str === 'あり' ||
      str === '1' ||
      str === '〇' ||
      str === '○' ||
      str === '✓' ||
      str === '✔' ||
      str.toLowerCase() === 'true' ||
      (str.includes('申込') && !str.includes('未')) ||
      (str.includes('対象') && !str.includes('未'))
    );
  };

  // 3. Parse Family Members Map (家族構成)
  const importAudit = getCurrentAuditFields();
  const familySheetName = findSheet(['家族構成', '家族', '家族一覧', '世帯員']);
  const { headers: familyHeaders, rows: familyValues } = getSheetDataByName(familySheetName);
  const familyMembersMap = new Map<string, FamilyMember[]>();
  if (familyValues.length > 0) {
    const isNewFamily = familyHeaders.some((h) => h.includes('所属寺院'));
    const fIdIdx = findColIdx(familyHeaders, ['家族ID', 'ID', 'id', 'No']);
    const hIdIdx = findColIdx(familyHeaders, ['世帯ID (檀家ID)', '世帯ID', '檀家ID', '世帯番号']);
    const nameIdx = findColIdx(familyHeaders, ['氏名', '名前', '家族名']);
    const fFuriIdx = findColIdx(familyHeaders, ['フリガナ', 'ふりがな', 'カナ', '氏名カナ']);
    const relIdx = findColIdx(familyHeaders, ['続柄', '関係']);
    const phoneIdx = findColIdx(familyHeaders, ['電話番号', '電話', '連絡先']);
    const addrIdx = findColIdx(familyHeaders, ['個別住所', '住所', '現住所', '別居住所', '連絡先住所']);
    const chiefIdx = findColIdx(familyHeaders, ['施主指定', '施主フラグ', '施主', 'isChiefMourner', 'isSponsor']);
    const extraToba1 = [templeInfo?.tobaType1, ...(temples?.map(t => t.tobaType1) || [])].filter(Boolean) as string[];
    const extraToba2 = [templeInfo?.tobaType2, ...(temples?.map(t => t.tobaType2) || [])].filter(Boolean) as string[];
    const extraToba3 = [templeInfo?.tobaType3, ...(temples?.map(t => t.tobaType3) || [])].filter(Boolean) as string[];

    const toba1Idx = findColIdx(familyHeaders, ['塔婆申込１', '塔婆申込1', '塔婆１', '塔婆1', '塔婆申込１申込', '施餓鬼塔婆申込', '施餓鬼塔婆', '施餓鬼申込', '施餓鬼', '塔婆申込', 'isSegakiToba', 'toba1Applied', ...extraToba1]);
    const toba1TamegakiIdx = findColIdx(familyHeaders, ['塔婆申込１為書き', '塔婆申込1為書き', '塔婆１為書き', '塔婆1為書き', '施餓鬼為書き', '為書き', '施餓鬼為書', '為書', 'segakiTamegaki', 'toba1Tamegaki', ...extraToba1.map(n => `${n}為書き`)]);
    const toba2Idx = findColIdx(familyHeaders, ['塔婆申込２', '塔婆申込2', '塔婆２', '塔婆2', '塔婆申込２申込', 'toba2Applied', ...extraToba2]);
    const toba2TamegakiIdx = findColIdx(familyHeaders, ['塔婆申込２為書き', '塔婆申込2為書き', '塔婆２為書き', '塔婆2為書き', 'toba2Tamegaki', ...extraToba2.map(n => `${n}為書き`)]);
    const toba3Idx = findColIdx(familyHeaders, ['塔婆申込３', '塔婆申込3', '塔婆３', '塔婆3', '塔婆申込３申込', 'toba3Applied', ...extraToba3]);
    const toba3TamegakiIdx = findColIdx(familyHeaders, ['塔婆申込３為書き', '塔婆申込3為書き', '塔婆３為書き', '塔婆3為書き', 'toba3Tamegaki', ...extraToba3.map(n => `${n}為書き`)]);
    const notesIdx = findColIdx(familyHeaders, ['備考', 'メモ', '特記']);
    const fmCDateIdx = findColIdx(familyHeaders, ['作成日', '作成年月日', '登録日', 'createdDate', 'createdAt']);
    const fmCTimeIdx = findColIdx(familyHeaders, ['作成時間', '作成時刻', 'createdTime']);
    const fmUDateIdx = findColIdx(familyHeaders, ['修正日', '更新日', '修正年月日', '更新年月日', 'updatedDate', 'updatedAt']);
    const fmUTimeIdx = findColIdx(familyHeaders, ['修正時間', '更新時間', '修正時刻', '更新時刻', 'updatedTime']);

    const resolvedHIdIdx = hIdIdx !== -1 ? hIdIdx : (isNewFamily ? 2 : 1);
    const resolvedNameIdx = nameIdx !== -1 ? nameIdx : (isNewFamily ? 3 : 2);
    const resolvedRelIdx = relIdx !== -1 ? relIdx : (isNewFamily ? 4 : 3);
    const resolvedPhoneIdx = phoneIdx !== -1 ? phoneIdx : (isNewFamily ? 5 : 4);
    const resolvedNotesIdx = notesIdx !== -1 ? notesIdx : (isNewFamily ? 6 : 5);

    for (let i = 0; i < familyValues.length; i++) {
      if (i % 128 === 0) { const pause = yieldToScreen(); if (pause) await pause; }
      const row = familyValues[i];
      if (!row || row.length === 0 || (!row[0] && !row[resolvedHIdIdx])) continue;
      const hId = String(row[resolvedHIdIdx] || '').trim();
      if (!hId) continue;

      const fFuri = normalizeFurigana(fFuriIdx !== -1 ? row[fFuriIdx] : '');
      const fAddr = String((addrIdx !== -1 ? row[addrIdx] : '') || '').trim();
      const chiefVal = String((chiefIdx !== -1 ? row[chiefIdx] : '') || '').trim();
      const isChief = chiefVal === '施主' || chiefVal === '代表' || chiefVal === '当家' || chiefVal === '1' || chiefVal.toLowerCase() === 'true';
      
      const isToba1 = isCheckMark(toba1Idx !== -1 ? row[toba1Idx] : '');
      const toba1Tamegaki = String((toba1TamegakiIdx !== -1 ? row[toba1TamegakiIdx] : '') || '').trim();

      const isToba2 = isCheckMark(toba2Idx !== -1 ? row[toba2Idx] : '');
      const toba2Tamegaki = String((toba2TamegakiIdx !== -1 ? row[toba2TamegakiIdx] : '') || '').trim();

      const isToba3 = isCheckMark(toba3Idx !== -1 ? row[toba3Idx] : '');
      const toba3Tamegaki = String((toba3TamegakiIdx !== -1 ? row[toba3TamegakiIdx] : '') || '').trim();

      const rawCDate = fmCDateIdx !== -1 ? row[fmCDateIdx] : '';
      const createdDate = normalizeAuditDate(rawCDate) || '2000/01/01';
      const createdTime = normalizeAuditTime(fmCTimeIdx !== -1 ? row[fmCTimeIdx] : '') || '00:00:00';
      const updatedDate = normalizeAuditDate(fmUDateIdx !== -1 ? row[fmUDateIdx] : '') || createdDate;
      const updatedTime = normalizeAuditTime(fmUTimeIdx !== -1 ? row[fmUTimeIdx] : '') || (fmUDateIdx !== -1 && row[fmUDateIdx] ? '00:00:00' : createdTime);

      const fmTobaApps: Record<string, TobaApplicationItem> = {
        '塔婆申込１': { applied: isToba1, tamegaki: toba1Tamegaki || '' },
        '施餓鬼塔婆': { applied: isToba1, tamegaki: toba1Tamegaki || '' },
        '塔婆申込２': { applied: isToba2, tamegaki: toba2Tamegaki || '' },
        '塔婆申込３': { applied: isToba3, tamegaki: toba3Tamegaki || '' },
      };
      if (templeInfo?.tobaType1) fmTobaApps[templeInfo.tobaType1.trim()] = { applied: isToba1, tamegaki: toba1Tamegaki || '' };
      if (templeInfo?.tobaType2) fmTobaApps[templeInfo.tobaType2.trim()] = { applied: isToba2, tamegaki: toba2Tamegaki || '' };
      if (templeInfo?.tobaType3) fmTobaApps[templeInfo.tobaType3.trim()] = { applied: isToba3, tamegaki: toba3Tamegaki || '' };

      const fm: FamilyMember = {
        id: String((fIdIdx !== -1 ? row[fIdIdx] : row[0]) || `FM-${hId}-${i + 1}`),
        householdId: hId,
        name: String(row[resolvedNameIdx] || '').trim(),
        furigana: fFuri || undefined,
        relationship: String(row[resolvedRelIdx] || '').trim(),
        phone: String(row[resolvedPhoneIdx] || '').trim(),
        address: fAddr || undefined,
        isChiefMourner: isChief,
        isSponsor: isChief,
        isSegakiToba: isToba1,
        segakiTamegaki: toba1Tamegaki || undefined,
        toba1Applied: isToba1,
        toba1Tamegaki: toba1Tamegaki || undefined,
        toba2Applied: isToba2,
        toba2Tamegaki: toba2Tamegaki || undefined,
        toba3Applied: isToba3,
        toba3Tamegaki: toba3Tamegaki || undefined,
        tobaApplications: fmTobaApps,
        notes: String(row[resolvedNotesIdx] || '').trim(),
        createdDate,
        createdTime,
        updatedDate,
        updatedTime,
      };
      if (!familyMembersMap.has(hId)) {
        familyMembersMap.set(hId, []);
      }
      familyMembersMap.get(hId)!.push(fm);
    }
  }

  // 4. Parse Households (檀家名簿)
  const householdSheetName = findSheet(['檀家名簿', '檀家一覧', '名簿', '檀家', '世帯名簿']);
  const { headers: householdHeaders, rows: householdValues } = getSheetDataByName(householdSheetName);
  const households: Household[] = [];
  const householdTempleMap = new Map<string, string>();

  if (householdValues.length > 0) {
    const idIdx = findColIdx(householdHeaders, ['ID', '檀家ID', '世帯ID', '管理番号', '番号']);
    const templeLabelIdx = findColIdx(householdHeaders, ['所属寺院', '寺院名', '寺院']);
    const templeIdColIdx = findColIdx(householdHeaders, ['所属寺院ID', '寺院ID', 'templeId']);
    const yagoIdx = findColIdx(householdHeaders, ['屋号', '家の屋号', 'yago']);
    const headIdx = findColIdx(householdHeaders, ['世帯主名', '世帯主', '氏名', '名前', '施主名']);
    const furiIdx = findColIdx(householdHeaders, ['フリガナ', 'ふりがな', 'カナ', '世帯主フリガナ']);
    const zipIdx = findColIdx(householdHeaders, ['郵便番号', '〒', '郵便']);
    const addrIdx = findColIdx(householdHeaders, ['住所', '現住所', '所在地']);
    const phoneIdx = findColIdx(householdHeaders, ['電話番号', '電話', 'TEL', '固定電話']);
    const mobileIdx = findColIdx(householdHeaders, ['携帯番号', '携帯', '携帯電話', '緊急連絡先']);
    const mailIdx = findColIdx(householdHeaders, ['メール', 'メールアドレス', 'E-mail', 'Email']);
    const typeIdx = findColIdx(householdHeaders, ['区分１', '区分1', '檀家区分', '世帯区分', '区分']);
    const statusIdx = findColIdx(householdHeaders, ['区分２', '区分2', '状態区分', 'ステータス', '状態']);
    const distIdx = findColIdx(householdHeaders, ['総代・世話人', '役職・地区', '総代', '世話人', '地区', '役職']);
    const tombIdx = findColIdx(householdHeaders, ['墓地番号', '墓所番号', '墓地', '納骨場所', '区画']);
    const extraHhToba1 = [templeInfo?.tobaType1, ...(temples?.map(t => t.tobaType1) || [])].filter(Boolean) as string[];
    const extraHhToba2 = [templeInfo?.tobaType2, ...(temples?.map(t => t.tobaType2) || [])].filter(Boolean) as string[];
    const extraHhToba3 = [templeInfo?.tobaType3, ...(temples?.map(t => t.tobaType3) || [])].filter(Boolean) as string[];

    const toba1Idx = findColIdx(householdHeaders, ['塔婆申込１', '塔婆申込1', '塔婆１', '塔婆1', '塔婆申込１申込', '施餓鬼塔婆申込', '施餓鬼塔婆', '施餓鬼申込', '施餓鬼', '塔婆申込', 'isSegakiToba', 'toba1Applied', ...extraHhToba1]);
    const toba1TamegakiIdx = findColIdx(householdHeaders, ['塔婆申込１為書き', '塔婆申込1為書き', '塔婆１為書き', '塔婆1為書き', '施餓鬼為書き', '為書き', '施餓鬼為書', '為書', 'segakiTamegaki', 'toba1Tamegaki', ...extraHhToba1.map(n => `${n}為書き`)]);
    const toba2Idx = findColIdx(householdHeaders, ['塔婆申込２', '塔婆申込2', '塔婆２', '塔婆2', '塔婆申込２申込', 'toba2Applied', ...extraHhToba2]);
    const toba2TamegakiIdx = findColIdx(householdHeaders, ['塔婆申込２為書き', '塔婆申込2為書き', '塔婆２為書き', '塔婆2為書き', 'toba2Tamegaki', ...extraHhToba2.map(n => `${n}為書き`)]);
    const toba3Idx = findColIdx(householdHeaders, ['塔婆申込３', '塔婆申込3', '塔婆３', '塔婆3', '塔婆申込３申込', 'toba3Applied', ...extraHhToba3]);
    const toba3TamegakiIdx = findColIdx(householdHeaders, ['塔婆申込３為書き', '塔婆申込3為書き', '塔婆３為書き', '塔婆3為書き', 'toba3Tamegaki', ...extraHhToba3.map(n => `${n}為書き`)]);
    const fee1AmtIdx = findColIdx(householdHeaders, ['集金１金額', '集金1金額', '集金項目１金額', '集金項目1金額', '集金１', '集金1', '集金項目１', '集金項目1', 'fee1Amount', 'fee1']);
    const fee2AmtIdx = findColIdx(householdHeaders, ['集金２金額', '集金2金額', '集金項目２金額', '集金項目2金額', '集金２', '集金2', '集金項目２', '集金項目2', 'fee2Amount', 'fee2']);
    const fee3AmtIdx = findColIdx(householdHeaders, ['集金３金額', '集金3金額', '集金項目３金額', '集金項目3金額', '集金３', '集金3', '集金項目３', '集金項目3', 'fee3Amount', 'fee3']);
    const tanagyoIdx = findColIdx(householdHeaders, ['棚経・月参り対象', '棚経・月参り', '棚経月参り', '棚経対象', '棚経', '月参り', 'tanagyoMonthlyVisit']);
    const tanagyoDateIdx = findColIdx(householdHeaders, ['棚経訪問日', '訪問日', '棚経日', '棚経日程', 'tanagyoDate']);
    const tanagyoTimeSlotIdx = findColIdx(householdHeaders, ['棚経時間帯', '時間帯', '棚経午前午後', 'tanagyoTimeSlot']);
    const tanagyoPriestIdx = findColIdx(householdHeaders, ['棚経担当僧侶', '棚経担当', '担当僧侶', 'tanagyoPriest', 'tanagyoPriestName']);
    const tanagyoOrderIdx = findColIdx(householdHeaders, ['棚経巡回順序', '棚経順序', '巡回順序', '巡回順', 'tanagyoOrder']);
    const tanagyoAddrIdx = findColIdx(householdHeaders, ['棚経伺い先住所', '棚経訪問先住所', '棚経住所', '伺い先住所', 'tanagyoAddress']);
    const tanagyoNotesIdx = findColIdx(householdHeaders, ['棚経訪問特記', '棚経特記', '棚経備考', 'tanagyoNotes']);
    const nenshiVisitIdx = findColIdx(householdHeaders, ['年始月参り対象', '年始・月参り対象', '年始月参り', '年始・月廻り対象', 'nenshiMonthlyVisit']);
    const nenshiMapNumberIdx = findColIdx(householdHeaders, ['年始月参り訪問マップ番号', '年始月参りマップ番号', '年始マップ番号', 'nenshiMapNumber']);
    const nenshiVisitOrderIdx = findColIdx(householdHeaders, ['年始月参り訪問順番', '年始月参り順番', '年始訪問順番', 'nenshiVisitOrder']);
    const latIdx = findColIdx(householdHeaders, ['緯度', 'ピン緯度', 'latitude', 'lat']);
    const lngIdx = findColIdx(householdHeaders, ['経度', 'ピン経度', 'longitude', 'lng']);
    const notesIdx = findColIdx(householdHeaders, ['メモ', '備考', '特記事項']);
    const createdIdx = findColIdx(householdHeaders, ['登録日時', '登録日', '作成日', '作成日時']);
    const hCDateIdx = findColIdx(householdHeaders, ['作成日', '作成年月日', '登録日', 'createdDate', 'createdAt']);
    const hCTimeIdx = findColIdx(householdHeaders, ['作成時間', '作成時刻', 'createdTime']);
    const hUDateIdx = findColIdx(householdHeaders, ['修正日', '更新日', '修正年月日', '更新年月日', 'updatedDate', 'updatedAt']);
    const hUTimeIdx = findColIdx(householdHeaders, ['修正時間', '更新時間', '修正時刻', '更新時刻', 'updatedTime']);

    const defaultTemple = options?.defaultTempleId || (temples && temples[0]?.id) || 'temple-main';

    for (let i = 0; i < householdValues.length; i++) {
      if (i % 128 === 0) { const pause = yieldToScreen(); if (pause) await pause; }
      const row = householdValues[i];
      if (!row || row.length === 0 || !row[0]) continue;

      const householdId = String((idIdx !== -1 ? row[idIdx] : row[0]) || `DK-${Date.now()}-${i + 1}`).trim();
      let templeId = defaultTemple;

      if (templeIdColIdx !== -1 && row[templeIdColIdx]) {
        templeId = String(row[templeIdColIdx]).trim();
      } else if (templeLabelIdx !== -1 && row[templeLabelIdx]) {
        const tVal = String(row[templeLabelIdx]).trim();
        for (const [tName, id] of templeNameToIdMap.entries()) {
          if (tVal.includes(tName) || tName.includes(tVal)) {
            templeId = id;
            break;
          }
        }
      }

      const familyHead = String((headIdx !== -1 ? row[headIdx] : row[1]) || '氏名未設定').trim();
      const furigana = normalizeFurigana(furiIdx !== -1 ? row[furiIdx] : row[2]);
      const postalCode = String((zipIdx !== -1 ? row[zipIdx] : '') || '').trim();
      const address = String((addrIdx !== -1 ? row[addrIdx] : '') || '').trim();
      const phone = String((phoneIdx !== -1 ? row[phoneIdx] : '') || '').trim();
      const mobile = String((mobileIdx !== -1 ? row[mobileIdx] : '') || '').trim();
      const email = String((mailIdx !== -1 ? row[mailIdx] : '') || '').trim();
      const householdType = String((typeIdx !== -1 ? row[typeIdx] : '') || '').trim();
      const status = String((statusIdx !== -1 ? row[statusIdx] : '') || '').trim();
      const district = String((distIdx !== -1 ? row[distIdx] : '') || '').trim();
      const tombNumber = String((tombIdx !== -1 ? row[tombIdx] : '') || '').trim();

      const isToba1 = isCheckMark(toba1Idx !== -1 ? row[toba1Idx] : '');
      const toba1Tamegaki = String((toba1TamegakiIdx !== -1 ? row[toba1TamegakiIdx] : '') || '').trim();

      const isToba2 = isCheckMark(toba2Idx !== -1 ? row[toba2Idx] : '');
      const toba2Tamegaki = String((toba2TamegakiIdx !== -1 ? row[toba2TamegakiIdx] : '') || '').trim();

      const isToba3 = isCheckMark(toba3Idx !== -1 ? row[toba3Idx] : '');
      const toba3Tamegaki = String((toba3TamegakiIdx !== -1 ? row[toba3TamegakiIdx] : '') || '').trim();

      const fee1Raw = fee1AmtIdx !== -1 ? row[fee1AmtIdx] : undefined;
      const fee1Amount = fee1Raw !== undefined && fee1Raw !== '' && !isNaN(Number(String(fee1Raw).replace(/[^0-9.-]/g, ''))) ? Number(String(fee1Raw).replace(/[^0-9.-]/g, '')) : undefined;
      const fee2Raw = fee2AmtIdx !== -1 ? row[fee2AmtIdx] : undefined;
      const fee2Amount = fee2Raw !== undefined && fee2Raw !== '' && !isNaN(Number(String(fee2Raw).replace(/[^0-9.-]/g, ''))) ? Number(String(fee2Raw).replace(/[^0-9.-]/g, '')) : undefined;
      const fee3Raw = fee3AmtIdx !== -1 ? row[fee3AmtIdx] : undefined;
      const fee3Amount = fee3Raw !== undefined && fee3Raw !== '' && !isNaN(Number(String(fee3Raw).replace(/[^0-9.-]/g, ''))) ? Number(String(fee3Raw).replace(/[^0-9.-]/g, '')) : undefined;

      const tanagyoVal = String((tanagyoIdx !== -1 ? row[tanagyoIdx] : '') || '').trim();
      const tanagyoMonthlyVisit = tanagyoVal === '対象' || tanagyoVal === '棚経' || tanagyoVal === '月参り' || tanagyoVal === '有' || tanagyoVal === '1' || tanagyoVal.toLowerCase() === 'true' || (tanagyoVal.includes('対象') && !tanagyoVal.includes('未'));
      const tanagyoDate = String((tanagyoDateIdx !== -1 ? row[tanagyoDateIdx] : '') || '').trim();
      const rawSlot = String((tanagyoTimeSlotIdx !== -1 ? row[tanagyoTimeSlotIdx] : '') || '').trim();
      const tanagyoTimeSlot: '午前' | '午後' | '時間未定' | undefined =
        rawSlot === '午前' ? '午前' : rawSlot === '午後' ? '午後' : rawSlot === '時間未定' ? '時間未定' : undefined;
      const tanagyoPriestName = String((tanagyoPriestIdx !== -1 ? row[tanagyoPriestIdx] : '') || '').trim();
      const rawOrder = tanagyoOrderIdx !== -1 ? row[tanagyoOrderIdx] : undefined;
      const tanagyoOrder = rawOrder !== undefined && rawOrder !== '' && !isNaN(Number(rawOrder)) ? Number(rawOrder) : undefined;
      const tanagyoAddress = String((tanagyoAddrIdx !== -1 ? row[tanagyoAddrIdx] : '') || '').trim();
      const tanagyoNotes = String((tanagyoNotesIdx !== -1 ? row[tanagyoNotesIdx] : '') || '').trim();
      const nenshiMonthlyVisit = nenshiVisitIdx !== -1 ? parseNenshiVisitFlag(row[nenshiVisitIdx]) : false;
      const nenshiMapNumber = nenshiMapNumberIdx !== -1 ? parsePositiveInt(row[nenshiMapNumberIdx]) : undefined;
      const nenshiVisitOrder = nenshiVisitOrderIdx !== -1 ? parsePositiveInt(row[nenshiVisitOrderIdx]) : undefined;

      const rawLat = latIdx !== -1 ? row[latIdx] : undefined;
      const rawLng = lngIdx !== -1 ? row[lngIdx] : undefined;
      const latitude = parseCoordinateValue(rawLat, -90, 90);
      const longitude = parseCoordinateValue(rawLng, -180, 180);

      const notes = String((notesIdx !== -1 ? row[notesIdx] : '') || '').trim();
      const rawCreated = createdIdx !== -1 ? row[createdIdx] : '';
      const createdAt = normalizeDateInput(rawCreated) || new Date().toISOString().split('T')[0];

      const rawCDate = hCDateIdx !== -1 ? row[hCDateIdx] : rawCreated;
      const createdDate = normalizeAuditDate(rawCDate) || normalizeAuditDate(createdAt) || '2000/01/01';
      const createdTime = normalizeAuditTime(hCTimeIdx !== -1 ? row[hCTimeIdx] : '') || (rawCreated && (rawCreated.includes('T') || rawCreated.includes(' ')) ? normalizeAuditTime(rawCreated) : '00:00:00');
      const updatedDate = normalizeAuditDate(hUDateIdx !== -1 ? row[hUDateIdx] : '') || createdDate;
      const updatedTime = normalizeAuditTime(hUTimeIdx !== -1 ? row[hUTimeIdx] : '') || (hUDateIdx !== -1 && row[hUDateIdx] ? '00:00:00' : createdTime);

      const familyMembers: FamilyMember[] = familyMembersMap.get(householdId) || [];

      householdTempleMap.set(householdId, templeId);

      const hhTemple = (temples && temples.find((t) => (t.id || 'temple-main') === (templeId || 'temple-main'))) || templeInfo;

      // Keep each person's application independent when reading persisted records.
      const finalToba1 = isToba1;
      const finalToba2 = isToba2;
      const finalToba3 = isToba3;
      const finalToba1Tamegaki = toba1Tamegaki;
      const finalToba2Tamegaki = toba2Tamegaki;
      const finalToba3Tamegaki = toba3Tamegaki;

      const tobaApps: Record<string, TobaApplicationItem> = {
        '塔婆申込１': { applied: finalToba1, tamegaki: finalToba1Tamegaki || '' },
        '施餓鬼塔婆': { applied: finalToba1, tamegaki: finalToba1Tamegaki || '' },
        '塔婆申込２': { applied: finalToba2, tamegaki: finalToba2Tamegaki || '' },
        '塔婆申込３': { applied: finalToba3, tamegaki: finalToba3Tamegaki || '' },
      };
      if (hhTemple?.tobaType1) tobaApps[hhTemple.tobaType1.trim()] = { applied: finalToba1, tamegaki: finalToba1Tamegaki || '' };
      if (hhTemple?.tobaType2) tobaApps[hhTemple.tobaType2.trim()] = { applied: finalToba2, tamegaki: finalToba2Tamegaki || '' };
      if (hhTemple?.tobaType3) tobaApps[hhTemple.tobaType3.trim()] = { applied: finalToba3, tamegaki: finalToba3Tamegaki || '' };

      households.push({
        id: householdId,
        templeId,
        familyHead,
        ...readHouseholdChecks(householdHeaders, row),
        yago: yagoIdx >= 0 ? String(row[yagoIdx] || '').trim() : '',
        furigana,
        postalCode,
        address,
        phone,
        mobile,
        email,
        householdType,
        status,
        district,
        tombNumber,
        isSegakiToba: finalToba1,
        segakiTamegaki: finalToba1Tamegaki || undefined,
        toba1Applied: finalToba1,
        toba1Tamegaki: finalToba1Tamegaki || undefined,
        toba2Applied: finalToba2,
        toba2Tamegaki: finalToba2Tamegaki || undefined,
        toba3Applied: finalToba3,
        toba3Tamegaki: finalToba3Tamegaki || undefined,
        tobaApplications: tobaApps,
        fee1Amount: fee1Amount !== undefined ? fee1Amount : undefined,
        fee2Amount: fee2Amount !== undefined ? fee2Amount : undefined,
        fee3Amount: fee3Amount !== undefined ? fee3Amount : undefined,
        fee1: fee1Amount !== undefined ? fee1Amount : undefined,
        fee2: fee2Amount !== undefined ? fee2Amount : undefined,
        fee3: fee3Amount !== undefined ? fee3Amount : undefined,
        tanagyoMonthlyVisit,
        tanagyoDate: tanagyoDate || undefined,
        tanagyoTimeSlot: tanagyoTimeSlot || undefined,
        tanagyoPriestName: tanagyoPriestName || undefined,
        tanagyoOrder: tanagyoOrder !== undefined ? tanagyoOrder : undefined,
        tanagyoAddress: tanagyoAddress || undefined,
        tanagyoNotes: tanagyoNotes || undefined,
        nenshiMonthlyVisit,
        nenshiMapNumber,
        nenshiVisitOrder,
        latitude,
        longitude,
        notes,
        qrToken: `QR-${householdId}`,
        createdAt,
        createdDate,
        createdTime,
        updatedDate,
        updatedTime,
        familyMembers,
      });
    }
  }

  // 5. Parse Past Records (過去帳)
  const pastSheetName = findSheet(['過去帳', '過去帳一覧', '故人名簿', '物故者名簿', '故人一覧']);
  const { headers: pastHeaders, rows: pastRecordValues } = getSheetDataByName(pastSheetName);
  const pastRecords: PastRecord[] = [];

  if (pastRecordValues.length > 0) {
    const idColIdx = findColIdx(pastHeaders, ['ID', '過去帳ID', 'id', '管理番号', '番号']);
    const templeColIdx = findColIdx(pastHeaders, ['所属寺院', '寺院名', '寺院']);
    const templeIdColIdx = findColIdx(pastHeaders, ['所属寺院ID', '寺院ID', 'templeId']);
    const hIdColIdx = findColIdx(pastHeaders, ['檀家ID (世帯ID)', '世帯ID', '檀家ID', '檀家番号', 'householdId']);
    const dharmaColIdx = findColIdx(pastHeaders, ['戒名・法名', '戒名 / 法名', '戒名', '法名', '法号']);
    const secularColIdx = findColIdx(pastHeaders, ['俗名 (故人名)', '故人名 (俗名)', '俗名', '故人名', '故人氏名', '本名', '氏名']);
    const furiColIdx = findColIdx(pastHeaders, ['フリガナ', 'ふりがな', '俗名フリガナ', '故人フリガナ', 'カナ']);
    const deathDateColIdx = findColIdx(pastHeaders, ['命日 (没年月日)', '命日', '没年月日', '死亡日', '逝去日']);
    const ageColIdx = findColIdx(pastHeaders, ['享年 (行年)', '享年 / 行年', '享年', '行年', '没年齢', '年齢']);
    const relColIdx = findColIdx(pastHeaders, ['続柄', '続柄 / 関係', '関係']);
    const headNameColIdx = findColIdx(pastHeaders, ['施主名 (現世帯主等)', '施主・世帯主名', '当時の施主名', '施主名', '世帯主名', '施主', '現世帯主']);
    const burialColIdx = findColIdx(pastHeaders, ['墓地番号', '納骨・墓地位置', '墓所', '納骨位置', '墓地']);
    const niibonColIdx = findColIdx(pastHeaders, ['新盆区分', '新盆', '初盆']);
    const notesColIdx = findColIdx(pastHeaders, ['備考・行状', '備考', 'メモ', '特記', '過去帳備考']);
    const prCDateIdx = findColIdx(pastHeaders, ['作成日', '作成年月日', '登録日', 'createdDate', 'createdAt']);
    const prCTimeIdx = findColIdx(pastHeaders, ['作成時間', '作成時刻', 'createdTime']);
    const prUDateIdx = findColIdx(pastHeaders, ['修正日', '更新日', '修正年月日', '更新年月日', 'updatedDate', 'updatedAt']);
    const prUTimeIdx = findColIdx(pastHeaders, ['修正時間', '更新時間', '修正時刻', '更新時刻', 'updatedTime']);

    for (let i = 0; i < pastRecordValues.length; i++) {
      if (i % 128 === 0) { const pause = yieldToScreen(); if (pause) await pause; }
      const row = pastRecordValues[i];
      if (!row || row.length === 0 || (!row[0] && dharmaColIdx === -1 && secularColIdx === -1)) continue;

      const dharmaName = String((dharmaColIdx !== -1 ? row[dharmaColIdx] : '') || '').trim();
      const secularName = String((secularColIdx !== -1 ? row[secularColIdx] : '') || '').trim();
      if (!dharmaName && !secularName && (!row[0] || row[0] === '')) continue;

      const householdId = String((hIdColIdx !== -1 ? row[hIdColIdx] : '') || '').trim();
      let templeId = (householdId && householdTempleMap.get(householdId)) || options?.defaultTempleId || 'temple-main';

      if (templeIdColIdx !== -1 && row[templeIdColIdx]) {
        templeId = String(row[templeIdColIdx]).trim();
      } else if (templeColIdx !== -1 && row[templeColIdx]) {
        const tVal = String(row[templeColIdx]).trim();
        for (const [tName, id] of templeNameToIdMap.entries()) {
          if (tVal.includes(tName) || tName.includes(tVal)) {
            templeId = id;
            break;
          }
        }
      }

      const furigana = normalizeFurigana(furiColIdx !== -1 ? row[furiColIdx] : '');
      const deathDate = normalizeDateInput(deathDateColIdx !== -1 ? row[deathDateColIdx] : '') || '';
      const ageStr = String((ageColIdx !== -1 ? row[ageColIdx] : '') || '').replace(/[^0-9]/g, '');
      const ageAtDeath = ageStr ? parseInt(ageStr, 10) : undefined;
      const relationship = String((relColIdx !== -1 ? row[relColIdx] : '') || '').trim();
      const headName = String((headNameColIdx !== -1 ? row[headNameColIdx] : '') || '').trim();
      const burialLocation = String((burialColIdx !== -1 ? row[burialColIdx] : '') || '').trim();
      const niibonVal = String((niibonColIdx !== -1 ? row[niibonColIdx] : '') || '').trim();
      const notesVal = String((notesColIdx !== -1 ? row[notesColIdx] : '') || '').trim();

      const recordId = String((idColIdx !== -1 ? row[idColIdx] : row[0]) || `PR-${Date.now()}-${i + 1}`).trim();

      const rawCDate = prCDateIdx !== -1 ? row[prCDateIdx] : '';
      const createdDate = normalizeAuditDate(rawCDate) || '2000/01/01';
      const createdTime = normalizeAuditTime(prCTimeIdx !== -1 ? row[prCTimeIdx] : '') || '00:00:00';
      const updatedDate = normalizeAuditDate(prUDateIdx !== -1 ? row[prUDateIdx] : '') || createdDate;
      const updatedTime = normalizeAuditTime(prUTimeIdx !== -1 ? row[prUTimeIdx] : '') || (prUDateIdx !== -1 && row[prUDateIdx] ? '00:00:00' : createdTime);

      pastRecords.push({
        id: recordId,
        templeId,
        householdId,
        householdHeadName: headName,
        dharmaName,
        secularName,
        deceasedName: secularName,
        furigana,
        deathDate,
        ageAtDeath,
        age: ageAtDeath,
        relationship,
        chiefMourner: headName,
        burialLocation,
        tombNumber: burialLocation,
        niibon: niibonVal || undefined,
        notes: notesVal,
        createdDate,
        createdTime,
        updatedDate,
        updatedTime,
      });
    }
  }

  // 6. Parse Memorial Services (法事予約 / 法事・予約一覧)
  const memorialSheetName = findSheet(['法事予約', '法事・予約一覧', '法事', '法要予約', '予約一覧', '予約']);
  const { headers: memorialHeaders, rows: memorialValues } = getSheetDataByName(memorialSheetName);
  const memorialServices: MemorialService[] = [];

  if (memorialValues.length > 0) {
    const idIdx = findColIdx(memorialHeaders, ['予約ID', 'ID', 'id', '管理番号']);
    const templeColIdx = findColIdx(memorialHeaders, ['所属寺院', '寺院名', '寺院']);
    const templeIdColIdx = findColIdx(memorialHeaders, ['所属寺院ID', '寺院ID', 'templeId']);
    const dateIdx = findColIdx(memorialHeaders, ['予定日', '法要日', '日付', '実施日']);
    const timeIdx = findColIdx(memorialHeaders, ['開始時刻', '予定時刻', '時刻', '時間']);
    const endTimeIdx = findColIdx(memorialHeaders, ['終了時刻', '終了時間']);
    const typeIdx = findColIdx(memorialHeaders, ['種別・回忌', '法要種別', '種別', '回忌', '年忌']);
    const mournerIdx = findColIdx(memorialHeaders, ['施主名', '施主', '申込者']);
    const dharmaIdx = findColIdx(memorialHeaders, ['戒名・法名', '戒名', '法名']);
    const decIdx = findColIdx(memorialHeaders, ['俗名 (故人名)', '故人名', '俗名']);
    const priestNameIdx = findColIdx(memorialHeaders, ['担当僧侶', '担当僧侶名', '担当僧', '担当', 'priestName']);
    const priestIdIdx = findColIdx(memorialHeaders, ['担当僧侶ID', '僧侶ID', 'priestId']);
    const venueIdx = findColIdx(memorialHeaders, ['会場', '場所']);
    const addrIdx = findColIdx(memorialHeaders, ['訪問先住所', '住所', '会場住所']);
    const attIdx = findColIdx(memorialHeaders, ['参列予定人数', '参列人数', '人数']);
    const offIdx = findColIdx(memorialHeaders, ['布施金額', 'お布施', '布施']);
    const tobaCntIdx = findColIdx(memorialHeaders, ['塔婆本数', '塔婆数']);
    const tobaTypeIdx = findColIdx(memorialHeaders, ['塔婆種別', '塔婆タイプ']);
    const tobaFeeIdx = findColIdx(memorialHeaders, ['塔婆料', '塔婆金額']);
    const tobaSponsorIdx = findColIdx(memorialHeaders, ['塔婆志主', '塔婆施主', '志主']);
    const statusIdx = findColIdx(memorialHeaders, ['進捗状況', '案内状況', '状況']);
    const recIdx = findColIdx(memorialHeaders, ['受付状況', 'チェックイン', '受付']);
    const accIdx = findColIdx(memorialHeaders, ['会計記帳状況', '記帳状況', '会計']);
    const hIdIdx = findColIdx(memorialHeaders, ['世帯ID', '檀家ID']);
    const decIdIdx = findColIdx(memorialHeaders, ['過去帳ID', '故人ID', '物故者ID']);
    const txIdIdx = findColIdx(memorialHeaders, ['出納伝票ID', '伝票ID']);
    const notesIdx = findColIdx(memorialHeaders, ['備考・特記', '備考', '特記', 'メモ']);
    const msCDateIdx = findColIdx(memorialHeaders, ['作成日', '作成年月日', '登録日', 'createdDate', 'createdAt']);
    const msCTimeIdx = findColIdx(memorialHeaders, ['作成時間', '作成時刻', 'createdTime']);
    const msUDateIdx = findColIdx(memorialHeaders, ['修正日', '更新日', '修正年月日', '更新年月日', 'updatedDate', 'updatedAt']);
    const msUTimeIdx = findColIdx(memorialHeaders, ['修正時間', '更新時間', '修正時刻', '更新時刻', 'updatedTime']);

    for (let i = 0; i < memorialValues.length; i++) {
      if (i % 128 === 0) { const pause = yieldToScreen(); if (pause) await pause; }
      const row = memorialValues[i];
      if (!row || row.length === 0 || !row[0]) continue;

      const householdId = String((hIdIdx !== -1 ? row[hIdIdx] : '') || '').trim();
      let templeId = (householdId && householdTempleMap.get(householdId)) || options?.defaultTempleId || 'temple-main';

      if (templeIdColIdx !== -1 && row[templeIdColIdx]) {
        templeId = String(row[templeIdColIdx]).trim();
      } else if (templeColIdx !== -1 && row[templeColIdx]) {
        const tVal = String(row[templeColIdx]).trim();
        for (const [tName, id] of templeNameToIdMap.entries()) {
          if (tVal.includes(tName) || tName.includes(tVal)) {
            templeId = id;
            break;
          }
        }
      }

      const tobaSponsorsStr = String((tobaSponsorIdx !== -1 ? row[tobaSponsorIdx] : '') || '');
      const tobaSponsors = tobaSponsorsStr ? tobaSponsorsStr.split(/[、,・]/).map((s) => s.trim()).filter(Boolean) : [];

      const rawCDate = msCDateIdx !== -1 ? row[msCDateIdx] : '';
      const createdDate = normalizeAuditDate(rawCDate) || '2000/01/01';
      const createdTime = normalizeAuditTime(msCTimeIdx !== -1 ? row[msCTimeIdx] : '') || '00:00:00';
      const updatedDate = normalizeAuditDate(msUDateIdx !== -1 ? row[msUDateIdx] : '') || createdDate;
      const updatedTime = normalizeAuditTime(msUTimeIdx !== -1 ? row[msUTimeIdx] : '') || (msUDateIdx !== -1 && row[msUDateIdx] ? '00:00:00' : createdTime);
      const priestName = String((priestNameIdx !== -1 ? row[priestNameIdx] : '') || '').trim();
      const priestId = String((priestIdIdx !== -1 ? row[priestIdIdx] : '') || '').trim();

      const additionalDetails = parseReservationDetails(row[memorialHeaders.indexOf(RESERVATION_DETAILS_HEADER)]);
      memorialServices.push({
        ...additionalDetails,
        id: String((idIdx !== -1 ? row[idIdx] : row[0]) || `MS-${Date.now()}-${i + 1}`),
        templeId,
        priestId,
        priestName,
        scheduledDate: normalizeDateInput(dateIdx !== -1 ? row[dateIdx] : '') || '',
        scheduledTime: String(timeIdx !== -1 ? (row[timeIdx] ?? '') : '10:00'),
        endTime: String(endTimeIdx !== -1 ? (row[endTimeIdx] ?? '') : '11:30'),
        memorialType: (String((typeIdx !== -1 ? row[typeIdx] : '') || '年忌法要') as any),
        chiefMourner: String((mournerIdx !== -1 ? row[mournerIdx] : '') || ''),
        dharmaName: String((dharmaIdx !== -1 ? row[dharmaIdx] : '') || ''),
        deceasedName: String((decIdx !== -1 ? row[decIdx] : '') || ''),
        venue: String(venueIdx !== -1 ? (row[venueIdx] ?? '') : '本堂'),
        address: String((addrIdx !== -1 ? row[addrIdx] : '') || ''),
        attendeeCount: parseInt(String((attIdx !== -1 ? row[attIdx] : '0')), 10) || 0,
        offeringAmount: parseInt(String((offIdx !== -1 ? row[offIdx] : '0')), 10) || 0,
        tobaCount: parseInt(String((tobaCntIdx !== -1 ? row[tobaCntIdx] : '0')), 10) || 0,
        tobaType: String(tobaTypeIdx !== -1 ? (row[tobaTypeIdx] ?? '') : '大塔婆'),
        tobaFee: parseInt(String((tobaFeeIdx !== -1 ? row[tobaFeeIdx] : '0')), 10) || 0,
        tobaSponsors,
        status: (String((statusIdx !== -1 ? row[statusIdx] : '') || '未入金') as any),
        receptionCheckedIn: String(recIdx !== -1 ? row[recIdx] : '').includes('済'),
        accountingRecorded: String(accIdx !== -1 ? row[accIdx] : '').includes('済'),
        householdId,
        deceasedId: String((decIdIdx !== -1 ? row[decIdIdx] : '') || ''),
        transactionId: String((txIdIdx !== -1 ? row[txIdIdx] : '') || ''),
        notes: String((notesIdx !== -1 ? row[notesIdx] : '') || ''),
        createdDate,
        createdTime,
        updatedDate,
        updatedTime,
      });
    }
  }

  // 7. Parse Temple Todos (寺院ToDo / 寺院タスク・ToDo)
  const todoSheetName = findSheet(['寺院ToDo', '寺院タスク・ToDo', '寺院タスク', 'ToDo', 'タスク', 'ToDo一覧', 'task']);
  const { headers: todoHeaders, rows: todoValues } = getSheetDataByName(todoSheetName);
  const templeTodos: TempleTodo[] = [];

  if (todoValues.length > 0) {
    const idColIdx = findColIdx(todoHeaders, ['ToDo-ID', 'タスクID', 'ID', 'id', 'No']);
    const templeColIdx = findColIdx(todoHeaders, ['所属寺院', '寺院名', '寺院']);
    const templeIdColIdx = findColIdx(todoHeaders, ['所属寺院ID', '寺院ID', 'templeId']);
    const dateColIdx = findColIdx(todoHeaders, ['期日', '予定日', '日付', '期限', 'dueDate']);
    const timeColIdx = findColIdx(todoHeaders, ['予定時刻', '時刻', '時間', 'dueTime']);
    const titleColIdx = findColIdx(todoHeaders, ['タスク・行事名', 'タスク内容', 'タスク名', '内容', 'タイトル', '件名', 'title']);
    const catColIdx = findColIdx(todoHeaders, ['区分カテゴリ', '区分・カテゴリ', '区分', 'カテゴリ', '種別', 'category']);
    const priorityColIdx = findColIdx(todoHeaders, ['重要度', '優先度', 'priority']);
    const statusColIdx = findColIdx(todoHeaders, ['完了状況', '完了状態', '状態', '完了', 'ステータス', 'completed', '進捗']);
    const headNameColIdx = findColIdx(todoHeaders, ['関連施主名', '施主・世帯主名', '施主名', '世帯主名', '施主', '世帯主', '氏名']);
    const hIdColIdx = findColIdx(todoHeaders, ['世帯ID', '檀家ID', 'householdId']);
    const serviceIdColIdx = findColIdx(todoHeaders, ['法事予約ID', '関連法要ID', '予約ID', '法要ID', 'relatedServiceId', 'serviceId']);
    const notesColIdx = findColIdx(todoHeaders, ['備考メモ', '備考・特記', '備考', '特記', 'メモ', 'notes']);
    const createdColIdx = findColIdx(todoHeaders, ['作成日時', '登録日', '作成日', 'createdAt']);
    const tdCDateIdx = findColIdx(todoHeaders, ['作成日', '作成年月日', '登録日', 'createdDate', 'createdAt']);
    const tdCTimeIdx = findColIdx(todoHeaders, ['作成時間', '作成時刻', 'createdTime']);
    const tdUDateIdx = findColIdx(todoHeaders, ['修正日', '更新日', '修正年月日', '更新年月日', 'updatedDate', 'updatedAt']);
    const tdUTimeIdx = findColIdx(todoHeaders, ['修正時間', '更新時間', '修正時刻', '更新時刻', 'updatedTime']);

    for (let i = 0; i < todoValues.length; i++) {
      if (i % 128 === 0) { const pause = yieldToScreen(); if (pause) await pause; }
      const row = todoValues[i];
      if (!row || row.length === 0 || !row[0]) continue;

      const title = String((titleColIdx !== -1 ? row[titleColIdx] : '') || '').trim();
      const dueDate = normalizeDateInput(dateColIdx !== -1 ? row[dateColIdx] : '') || new Date().toISOString().split('T')[0];
      if (!title && !dueDate) continue;

      const householdId = String((hIdColIdx !== -1 ? row[hIdColIdx] : '') || '').trim();
      const serviceId = String((serviceIdColIdx !== -1 ? row[serviceIdColIdx] : '') || '').trim();

      let templeId = (householdId && householdTempleMap.get(householdId)) || options?.defaultTempleId || 'temple-main';
      if (templeIdColIdx !== -1 && row[templeIdColIdx]) {
        templeId = String(row[templeIdColIdx]).trim();
      } else if (templeColIdx !== -1 && row[templeColIdx]) {
        const tVal = String(row[templeColIdx]).trim();
        for (const [tName, id] of templeNameToIdMap.entries()) {
          if (tVal.includes(tName) || tName.includes(tVal)) {
            templeId = id;
            break;
          }
        }
      }

      const priorityStr = String((priorityColIdx !== -1 ? row[priorityColIdx] : '') || '');
      const priority: 'urgent' | 'high' | 'medium' | 'low' = 
        priorityStr.includes('至急') ? 'urgent' : priorityStr.includes('高') ? 'high' : priorityStr.includes('低') ? 'low' : 'medium';
      const statusVal = String((statusColIdx !== -1 ? row[statusColIdx] : '') || '').trim();
      const isCompleted = statusVal === '完了' || statusVal === '済' || statusVal === '完了済' || statusVal === '1' || statusVal.toLowerCase() === 'true' || (statusVal.includes('完了') && !statusVal.includes('未完了') && !statusVal.includes('未'));

      const rawCreated = createdColIdx !== -1 ? row[createdColIdx] : '';
      const createdAt = normalizeDateInput(rawCreated) || new Date().toISOString().split('T')[0];

      const rawCDate = tdCDateIdx !== -1 ? row[tdCDateIdx] : rawCreated;
      const createdDate = normalizeAuditDate(rawCDate) || '2000/01/01';
      const createdTime = normalizeAuditTime(tdCTimeIdx !== -1 ? row[tdCTimeIdx] : '') || (rawCreated && (rawCreated.includes('T') || rawCreated.includes(' ')) ? normalizeAuditTime(rawCreated) : '00:00:00');
      const updatedDate = normalizeAuditDate(tdUDateIdx !== -1 ? row[tdUDateIdx] : '') || createdDate;
      const updatedTime = normalizeAuditTime(tdUTimeIdx !== -1 ? row[tdUTimeIdx] : '') || (tdUDateIdx !== -1 && row[tdUDateIdx] ? '00:00:00' : createdTime);

      templeTodos.push({
        id: String((idColIdx !== -1 ? row[idColIdx] : row[0]) || `TD-${Date.now()}-${i + 1}`),
        templeId,
        dueDate,
        dueTime: String((timeColIdx !== -1 ? row[timeColIdx] : '') || '17:00'),
        title: title || '無題のタスク',
        category: (String((catColIdx !== -1 ? row[catColIdx] : '') || '法事') as TodoCategory),
        priority,
        completed: isCompleted,
        householdHeadName: String((headNameColIdx !== -1 ? row[headNameColIdx] : '') || ''),
        contactName: String((headNameColIdx !== -1 ? row[headNameColIdx] : '') || ''),
        householdId,
        serviceId,
        relatedServiceId: serviceId,
        notes: String((notesColIdx !== -1 ? row[notesColIdx] : '') || ''),
        createdAt,
        createdDate,
        createdTime,
        updatedDate,
        updatedTime,
      });
    }
  }

  // 8. Parse Transactions (出納・会計 & 出納アーカイブ)
  const txSheetName = findSheet(
    ['出納・会計', '出納帳', '出納', '会計管理', '取引履歴', '会計'],
    ['勘定科目', '金額', '収支区分', '日付', '取引日']
  );
  const archiveTxSheetName = findSheet(
    ['出納アーカイブ', '出納・会計（過年度）', '出納過年度', '出納アーカイブ（過去）'],
    ['勘定科目', '金額', '収支区分', '日付', '取引日']
  );


  if (options?.requireCompleteSchema) {
    const required = [[templeSheetName || templeInfoSheetName, '寺院情報'], [householdSheetName, '檀家名簿'], [pastSheetName, '過去帳'], [txSheetName, '出納・会計']];
    const missing = required.filter(([name]) => !name || getSheetDataByName(name).headers.length === 0).map(([, label]) => label);
    if (missing.length || !templeInfo?.name) throw new Error('必須シートまたは寺院情報がありません。読み込みを中止しました：' + missing.join('、'));
  }
  const transactions: Transaction[] = [];
  const seenTxIds = new Set<string>();
  const actualArchiveIds = new Set<string>();

  const parseTxSheetRows = async (sheetName: string) => {
    if (!sheetName) return;
    const { headers: tHeaders, rows: tRows } = getSheetDataByName(sheetName);
    if (!tRows || tRows.length === 0) return;

    const idIdx = findColIdx(tHeaders, ['伝票ID', 'ID', 'id', '伝票番号', '番号']);
    const templeColIdx = findColIdx(tHeaders, ['所属寺院', '寺院名', '寺院']);
    const templeIdColIdx = findColIdx(tHeaders, ['所属寺院ID', '寺院ID', 'templeId']);
    const dateIdx = findColIdx(tHeaders, ['日付', '取引日', '年月日']);
    const typeIdx = findColIdx(tHeaders, ['収支区分', '区分', '種別', '収支']);
    const catIdx = findColIdx(tHeaders, ['勘定科目', '科目', '科目名']);
    const amtIdx = findColIdx(tHeaders, ['金額', '取引金額', '収支金額']);
    const nameIdx = findColIdx(tHeaders, ['施主・支払者名', '施主名', '支払者', '相手先', '世帯主名']);
    const payIdx = findColIdx(tHeaders, ['支払方法', '受取方法', '決済方法']);
    const receiptIdx = findColIdx(tHeaders, ['領収書番号', '領収書No', 'レシート番号']);
    const hIdIdx = findColIdx(tHeaders, ['世帯ID', '檀家ID', 'householdId']);
    const notesIdx = findColIdx(tHeaders, ['備考', 'メモ', '摘要', '特記']);
    const txCDateIdx = findColIdx(tHeaders, ['作成日', '作成年月日', '登録日', 'createdDate', 'createdAt']);
    const txCTimeIdx = findColIdx(tHeaders, ['作成時間', '作成時刻', 'createdTime']);
    const txUDateIdx = findColIdx(tHeaders, ['修正日', '更新日', '修正年月日', '更新年月日', 'updatedDate', 'updatedAt']);
    const txUTimeIdx = findColIdx(tHeaders, ['修正時間', '更新時間', '修正時刻', '更新時刻', 'updatedTime']);

    for (let i = 0; i < tRows.length; i++) {
      if (i % 128 === 0) { const pause = yieldToScreen(); if (pause) await pause; }
      const row = tRows[i];
      if (!row || row.length === 0 || !row[0]) continue;

      const id = String((idIdx !== -1 ? row[idIdx] : row[0]) || `TX-${Date.now()}-${i + 1}`);
      const isArchived = (sheetName === archiveTxSheetName && archiveTxSheetName !== txSheetName);
      if (isArchived) actualArchiveIds.add(id);
      if (seenTxIds.has(id)) continue;
      seenTxIds.add(id);

      const householdId = String((hIdIdx !== -1 ? row[hIdIdx] : '') || '').trim();
      const hhTempleId = householdId ? householdTempleMap.get(householdId) : undefined;
      let templeId = hhTempleId || options?.defaultTempleId || 'temple-main';

      if (templeIdColIdx !== -1 && row[templeIdColIdx]) {
        const rawTempleId = String(row[templeIdColIdx]).trim();
        if (hhTempleId && hhTempleId !== 'temple-main' && (rawTempleId === 'temple-main' || rawTempleId === options?.defaultTempleId)) {
          templeId = hhTempleId;
        } else {
          templeId = rawTempleId;
        }
      } else if (templeColIdx !== -1 && row[templeColIdx]) {
        const tVal = String(row[templeColIdx]).trim();
        for (const [tName, tMapId] of templeNameToIdMap.entries()) {
          if (tVal.includes(tName) || tName.includes(tVal)) {
            templeId = tMapId;
            break;
          }
        }
      }

      const rawCDate = txCDateIdx !== -1 ? row[txCDateIdx] : '';
      const createdDate = normalizeAuditDate(rawCDate) || '2000/01/01';
      const createdTime = normalizeAuditTime(txCTimeIdx !== -1 ? row[txCTimeIdx] : '') || '00:00:00';
      const updatedDate = normalizeAuditDate(txUDateIdx !== -1 ? row[txUDateIdx] : '') || createdDate;
      const updatedTime = normalizeAuditTime(txUTimeIdx !== -1 ? row[txUTimeIdx] : '') || (txUDateIdx !== -1 && row[txUDateIdx] ? '00:00:00' : createdTime);

      transactions.push({
        id,
        templeId,
        date: normalizeDateInput(dateIdx !== -1 ? row[dateIdx] : '') || new Date().toISOString().split('T')[0],
        type: ((typeIdx !== -1 ? row[typeIdx] : '収入') as '収入' | '支出') || '収入',
        category: String(catIdx !== -1 ? (row[catIdx] ?? '') : '').trim(),
        amount: parseInt(String((amtIdx !== -1 ? row[amtIdx] : '0')).replace(/[^0-9-]/g, ''), 10) || 0,
        householdHeadName: String((nameIdx !== -1 ? row[nameIdx] : '') || ''),
        paymentMethod: (String((payIdx !== -1 ? row[payIdx] : '') || '現金受付') as any),
        receiptNumber: String((receiptIdx !== -1 ? row[receiptIdx] : '') || ''),
        householdId,
        notes: String((notesIdx !== -1 ? row[notesIdx] : '') || ''),
        createdDate,
        createdTime,
        updatedDate,
        updatedTime,
        isArchived,
      });
    }
  };

  // 出納・会計シート（現行＋前年度）を読み込み
  await parseTxSheetRows(txSheetName);
  // 出納アーカイブシート（前々年度以前）が存在すれば読み込んでマージ
  if (archiveTxSheetName && archiveTxSheetName !== txSheetName) {
    await parseTxSheetRows(archiveTxSheetName);
  }

  // 9. Parse Master Options (マスタ設定（総合） / マスタ設定 & Per-temple master sheets)
  const parseMasterFromRows = (headers: string[], rows: string[][]): MasterOptions | undefined => {
    if (!headers.length || !rows || (!options?.readOnly && rows.length === 0)) return undefined;
    const householdTypes: string[] = [];
    const statuses: string[] = [];
    const districts: string[] = [];
    const incomeCategories: string[] = [];
    const expenseCategories: string[] = [];
    const paymentMethods: string[] = [];

    const hTypeIdx = findColIdx(headers, ['区分１', '区分1', '檀家種別', '世帯区分', '区分']);
    const statusIdx = findColIdx(headers, ['区分２', '区分2', '状態区分', 'ステータス', '状態']);
    const districtIdx = findColIdx(headers, ['総代・世話人', '役職', '地区', '総代', '世話人']);
    const incIdx = findColIdx(headers, ['収入の部 (勘定科目)', '勘定科目（収入）', '勘定科目(収入)', '収入の部', '収入科目', '収入科目名', '収入']);
    const expIdx = findColIdx(headers, ['支出の部 (勘定科目)', '勘定科目（支出）', '勘定科目(支出)', '支出の部', '支出科目', '支出科目名', '支出']);
    const payIdx = findColIdx(headers, ['決済方法', '支払・受取方法', '受取方法', '支払方法', '決済']);

    rows.forEach((row) => {
      const hType = String((hTypeIdx !== -1 ? row[hTypeIdx] : row[0]) || '').trim();
      const st = String((statusIdx !== -1 ? row[statusIdx] : row[1]) || '').trim();
      const dist = String((districtIdx !== -1 ? row[districtIdx] : row[2]) || '').trim();
      const inc = String((incIdx !== -1 ? row[incIdx] : row[3]) || '').trim();
      const exp = String((expIdx !== -1 ? row[expIdx] : row[4]) || '').trim();
      const pay = String((payIdx !== -1 ? row[payIdx] : row[5]) || '').trim();

      if (hType && !householdTypes.includes(hType)) householdTypes.push(hType);
      if (st && !statuses.includes(st)) statuses.push(st);
      if (dist && !districts.includes(dist)) districts.push(dist);
      if (inc && !incomeCategories.includes(inc)) incomeCategories.push(inc);
      if (exp && !expenseCategories.includes(exp)) expenseCategories.push(exp);
      if (pay && !paymentMethods.includes(pay)) paymentMethods.push(pay);
    });

    const incList = incomeCategories.length > 0 || options?.readOnly ? incomeCategories : (INITIAL_MASTER_OPTIONS.incomeCategories || []);
    const expList = expenseCategories.length > 0 || options?.readOnly ? expenseCategories : (INITIAL_MASTER_OPTIONS.expenseCategories || []);

    return {
      householdTypes: householdTypes.length > 0 || options?.readOnly ? householdTypes : INITIAL_MASTER_OPTIONS.householdTypes,
      statuses: statuses, // Respect empty statuses if cleared by user
      districts: districts.length > 0 || options?.readOnly ? districts : INITIAL_MASTER_OPTIONS.districts,
      incomeCategories: incList,
      expenseCategories: expList,
      accountingCategories: [...incList, ...expList.filter((c) => !incList.includes(c))],
      paymentMethods: paymentMethods.length > 0 || options?.readOnly ? paymentMethods : INITIAL_MASTER_OPTIONS.paymentMethods,
    };
  };

  const masterSheetName = findSheet(['マスタ設定（総合）', 'マスタ設定']);
  const { headers: masterHeaders, rows: masterRows } = getSheetDataByName(masterSheetName);
  let masterOptions: MasterOptions | undefined = parseMasterFromRows(masterHeaders, masterRows);

  // Check per-temple master sheets (e.g., マスタ_圓福寺, マスタ_宝蔵寺)
  const templeMasterOptionsMap: Record<string, MasterOptions> = {};
  allSheetNames.forEach((sheetName) => {
    if (sheetName.startsWith('マスタ_') || sheetName.startsWith('マスター_')) {
      const tName = sheetName.replace(/^マスタ[ー]?_/, '').trim();
      const { headers: tHeaders, rows: tRows } = getSheetDataByName(sheetName);
      const parsed = parseMasterFromRows(tHeaders, tRows);
      if (parsed) {
        let matchedId: string | null = null;
        for (const [name, id] of templeNameToIdMap.entries()) {
          if (tName === name || (name && (tName.includes(name) || name.includes(tName)))) {
            matchedId = id;
            break;
          }
        }
        if (matchedId) {
          templeMasterOptionsMap[matchedId] = parsed;
        }
      }
    }
  });

  const mainTempleId = parsedTemples.find((t) => t.isMain)?.id || 'temple-main';
  if (!masterOptions) {
    masterOptions = templeMasterOptionsMap[mainTempleId] || templeMasterOptionsMap['temple-main'];
    if (!masterOptions) {
      const mainKey = Object.keys(templeMasterOptionsMap)[0];
      masterOptions = mainKey ? templeMasterOptionsMap[mainKey] : undefined;
    }
  }

  // 10. Parse Notice Templates (案内文テンプレート)
  const templateSheetName = findSheet(['案内文テンプレート', '案内文', 'テンプレート']);
  const { headers: templateHeaders, rows: templateRows } = getSheetDataByName(templateSheetName);
  let noticeTemplates: { higan: string; niibon: string } | undefined;
  let allNoticeTemplates: NoticeTemplateItem[] = [];

  if (templateRows.length > 0) {
    const idIdx = findColIdx(templateHeaders, ['テンプレートID', 'ID', 'id']);
    const nameIdx = findColIdx(templateHeaders, ['テンプレート名称', 'テンプレート名', '名称', 'name']);
    const titleIdx = findColIdx(templateHeaders, ['文書タイトル', 'title']);
    const typeIdx = findColIdx(templateHeaders, ['用紙種別', '用紙種類', '用紙', '種別', 'type']);
    const catIdx = findColIdx(templateHeaders, ['法要区分', 'テンプレート区分', '区分', 'category']);
    const contentIdx = findColIdx(templateHeaders, ['案内文本文', '本文', '案内文', '内容', 'content']);

    const isNewFormat = typeIdx !== -1 || (templateHeaders.length >= 4 && contentIdx !== -1);

    if (isNewFormat) {
      const importedTemplates: NoticeTemplateItem[] = [];
      templateRows.forEach((row, i) => {
        if (!row || row.length === 0) return;
        const rawContent = String((contentIdx !== -1 ? row[contentIdx] : row[4]) || '').trim();
        if (!rawContent) return;

        const rawId = String((idIdx !== -1 ? row[idIdx] : row[0]) || `tpl-imported-${i}`).trim();
        const rawName = String((nameIdx !== -1 ? row[nameIdx] : row[1]) || `案内文 ${i + 1}`).trim();
        const rawType = String((typeIdx !== -1 ? row[typeIdx] : row[2]) || '').trim();
        const rawCat = String((catIdx !== -1 ? row[catIdx] : row[3]) || '').trim();

        const docType = parseNoticeTemplatePaperType(rawType, rawId, rawName);
        let category: string = 'custom';
        if (rawCat.includes('彼岸')) category = 'higan';
        else if (rawCat.includes('新盆') || rawCat.includes('初盆')) category = 'niibon';
        else if (rawCat.includes('年回忌') || rawCat.includes('年忌')) category = 'memorial';
        else if (rawCat.includes('年中行事') || rawCat.includes('一般')) category = 'general';

        importedTemplates.push({
          id: rawId,
          name: rawName,
          title: titleIdx !== -1 ? String(row[titleIdx] || '').trim() : undefined,
          type: docType,
          category,
          content: rawContent,
          isDefault: false,
        });
      });

      if (importedTemplates.length > 0) {
        allNoticeTemplates = importedTemplates;
        if (!options?.readOnly) saveAllNoticeTemplates(importedTemplates);
        const higanTpl = importedTemplates.find((t) => t.category === 'higan');
        const niibonTpl = importedTemplates.find((t) => t.category === 'niibon');
        noticeTemplates = {
          higan: higanTpl?.content || DEFAULT_HIGAN_TEMPLATE,
          niibon: niibonTpl?.content || DEFAULT_NIIBON_TEMPLATE,
        };
      }
    } else {
      // Legacy 2-column format: [テンプレート区分, 案内文本文]
      let higan = '';
      let niibon = '';
      templateRows.forEach((row) => {
        const type = String(row[0] || '').trim();
        const content = String(row[1] || '').trim();
        if (type.includes('彼岸')) {
          higan = content;
        } else if (type.includes('新盆') || type.includes('初盆')) {
          niibon = content;
        }
      });

      if (higan || niibon) {
        const currentSaved = options?.readOnly ? { higan: '', niibon: '' } : getSavedNoticeTemplates();
        noticeTemplates = {
          higan: higan || currentSaved.higan,
          niibon: niibon || currentSaved.niibon,
        };
        allNoticeTemplates = [
          ...(higan ? [{ id: 'legacy-higan', name: '彼岸案内', type: 'postcard' as const, category: 'higan', content: higan }] : []),
          ...(niibon ? [{ id: 'legacy-niibon', name: '新盆案内', type: 'postcard' as const, category: 'niibon', content: niibon }] : []),
        ];
        if (!options?.readOnly) saveNoticeTemplates(noticeTemplates);
      }
    }
  }

  // 11. Parse Priests (登録僧侶一覧)
  const priestSheetName = findSheet(
    ['登録僧侶一覧', '登録僧侶', '僧侶一覧', '僧侶名簿', '僧侶']
  );
  const { headers: priestHeaders, rows: priestRows } = getSheetDataByName(priestSheetName);
  const parsedPriests: Priest[] = [];

  if (priestRows.length > 0) {
    const idIdx = findColIdx(priestHeaders, ['僧侶ID', 'ID', 'priestid']);
    const nameIdx = findColIdx(priestHeaders, ['僧侶名', '氏名', '名前', '僧名', 'name']);
    const furiIdx = findColIdx(priestHeaders, ['フリガナ', 'ふりがな', 'カナ', 'furigana']);
    const roleIdx = findColIdx(priestHeaders, ['役職・区分', '役職', '区分', '立場', 'role']);
    const danmuIdx = findColIdx(priestHeaders, ['檀務担当', '檀務担当僧侶', '檀務', 'isDanmu', 'isDanmuAssigned']);
    const colorIdx = findColIdx(priestHeaders, ['表示色', 'カラー', '色', 'color']);
    const templeNameIdx = findColIdx(priestHeaders, ['所属寺院名', '寺院名', '所属']);
    const phoneIdx = findColIdx(priestHeaders, ['電話番号', '電話', '連絡先', 'phone', 'tel']);
    const emailIdx = findColIdx(priestHeaders, ['メールアドレス', 'メール', 'email']);
    const notesIdx = findColIdx(priestHeaders, ['備考・特記', '備考', '特記', 'メモ', 'notes']);
    const autoIdx = findColIdx(priestHeaders, ['自動連携区分', '自動連携', '連携']);
    const templeIdIdx = findColIdx(priestHeaders, ['所属寺院ID', '寺院ID', 'templeid']);

    priestRows.forEach((row, idx) => {
      const name = nameIdx !== -1 ? String(row[nameIdx] || '').trim() : '';
      if (!name) return;

      const id = idIdx !== -1 && row[idIdx] ? String(row[idIdx]).trim() : `priest-sheet-${Date.now()}-${idx}`;
      const furigana = furiIdx !== -1 ? normalizeFurigana(String(row[furiIdx] || '')) : '';
      const role = roleIdx !== -1 && row[roleIdx] ? String(row[roleIdx]).trim() : '僧侶';
      const danmuStr = danmuIdx !== -1 ? String(row[danmuIdx] || '').trim() : '';
      const isDanmuAssigned = parseDanmuFlag(danmuStr);
      const color = colorIdx !== -1 && row[colorIdx] ? String(row[colorIdx]).trim() : undefined;
      const templeName = templeNameIdx !== -1 ? String(row[templeNameIdx] || '').trim() : '';
      const phone = phoneIdx !== -1 ? String(row[phoneIdx] || '').trim() : '';
      const email = emailIdx !== -1 ? String(row[emailIdx] || '').trim() : '';
      const notes = notesIdx !== -1 ? String(row[notesIdx] || '').trim() : '';
      const autoStr = autoIdx !== -1 ? String(row[autoIdx] || '').trim() : '';
      const rawTempleId = templeIdIdx !== -1 ? String(row[templeIdIdx] || '').trim() : '';

      parsedPriests.push({
        id,
        name,
        furigana,
        role,
        isDanmu: isDanmuAssigned,
        isDanmuAssigned,
        color,
        templeId: rawTempleId || (temples && temples[0]?.id ? temples[0].id : 'temple-main'),
        templeName: templeName || temples?.find((t) => t.id === rawTempleId)?.name || '',
        phone,
        email,
        notes,
        isAutoChief: autoStr.includes('自動') || role.includes('住職'),
        isMainChief: role.includes('本寺住職'),
      });
    });
  }

  // 12. Parse Operation & Deletion History (操作・削除履歴)
  const parsedDeletedRecords: DeletedRecordEntry[] = [];
  const deletedSheetName = findSheet(['操作・削除履歴', '削除履歴', '操作履歴', '削除ログ']);
  const { headers: dHeaders, rows: dRows } = getSheetDataByName(deletedSheetName);
  if (dRows && dRows.length > 0) {
    const logIdIdx = findColIdx(dHeaders, ['履歴ID', 'ログID', 'logId']);
    const actionTypeIdx = findColIdx(dHeaders, ['操作種別', '種別', 'アクション', 'actionType']);
    const entityTypeIdx = findColIdx(dHeaders, ['対象エンティティ', 'データ種別', 'エンティティ', '対象種別', '対象', 'entityType']);
    const idIdx = findColIdx(dHeaders, ['対象ID', 'レコードID', 'データID', 'targetId', 'recordId']);
    const labelIdx = findColIdx(dHeaders, ['対象名称/内容', '対象名称内容', '名称・内容', '名称', '内容', 'ラベル', '説明', 'label']);
    const deletedAtIdx = findColIdx(dHeaders, ['削除・操作日時', '削除操作日時', '操作日時', '日時', '削除日時', 'deletedAt']);
    const timestampIdx = findColIdx(dHeaders, ['日時(ms)', 'タイムスタンプ(ms)', 'タイムスタンプms', '日時(ミリ秒)', 'タイムスタンプ', 'ms', 'timestamp']);
    const dTempleIdIdx = findColIdx(dHeaders, ['所属寺院ID', '寺院ID', 'templeId']);
    const operatorIdx = findColIdx(dHeaders, ['操作者', '実行者', 'ユーザー', 'operator', 'user']);
    const deviceInfoIdx = findColIdx(dHeaders, ['端末・環境', '端末', '環境', 'デバイス', 'deviceInfo', 'device']);
    const diffColIdx = findColIdx(dHeaders, ['変更差分詳細', '差分詳細', '差分', 'diffs', 'diffPayload']);

    dRows.forEach((row: string[], rowIdx: number) => {
      // row indices fallback: [0:履歴ID, 1:種別, 2:対象エンティティ, 3:対象ID, 4:対象名称/内容, 5:削除・操作日時, 6:日時(ms), 7:所属寺院, 8:所属寺院ID, 9:操作者, 10:端末・環境, 11:変更差分詳細]
      const logId = String((logIdIdx !== -1 ? row[logIdIdx] : (row[0] && String(row[0]).startsWith('LOG-') ? row[0] : '')) || '').trim();
      
      let id = '';
      if (idIdx !== -1 && idIdx !== logIdIdx) {
        id = String(row[idIdx] || '').trim();
      } else {
        id = String(row[3] || row[2] || '').trim();
      }

      // If id was accidentally extracted as a LOG- string and column 3 has the actual record ID
      if (id.startsWith('LOG-') && row[3] && !String(row[3]).startsWith('LOG-')) {
        id = String(row[3]).trim();
      }

      if (!id || id.startsWith('LOG-') || id === 'ID' || id === '対象ID' || id === 'レコードID') return;
      const entityType = (entityTypeIdx !== -1 ? String(row[entityTypeIdx] || '').trim() : (row[2] || 'household')) as any;
      const actionType = (actionTypeIdx !== -1 ? String(row[actionTypeIdx] || '').trim() : (row[1] || 'delete')) as any;
      const label = labelIdx !== -1 ? String(row[labelIdx] || '').trim() : (row[4] || '');
      const deletedAt = deletedAtIdx !== -1 ? String(row[deletedAtIdx] || '').trim() : (row[5] || '');
      let deletedTimestamp = timestampIdx !== -1 ? Number(row[timestampIdx]) : 0;
      if (!deletedTimestamp || isNaN(deletedTimestamp) || deletedTimestamp <= 0) {
        if (row[6] && !isNaN(Number(row[6]))) {
          deletedTimestamp = Number(row[6]);
        } else if (deletedAt) {
          deletedTimestamp = new Date(deletedAt).getTime();
        }
      }
      if (isNaN(deletedTimestamp) || deletedTimestamp <= 0) {
        deletedTimestamp = Date.now();
      }
      const templeId = dTempleIdIdx !== -1 ? String(row[dTempleIdIdx] || '').trim() : (row[8] || undefined);
      const rawOperator = operatorIdx !== -1 ? String(row[operatorIdx] || '').trim() : (row[9] || undefined);
      const operator = normalizeLogOperator(rawOperator);
      const deviceInfo = deviceInfoIdx !== -1 ? String(row[deviceInfoIdx] || '').trim() : (row[10] || undefined);

      let diffs: any = undefined;
      let beforeData: any = undefined;
      let afterData: any = undefined;
      const rawDiffStr = String((diffColIdx !== -1 ? row[diffColIdx] : row[11]) || '').trim();
      if (rawDiffStr) {
        const parsed = parseGoogleSheetDiffCell(rawDiffStr);
        diffs = parsed.diffs;
        beforeData = parsed.beforeData;
        afterData = parsed.afterData;
      }

      parsedDeletedRecords.push({
        logId: logId || `LOG-${deletedTimestamp}-${rowIdx}`,
        id,
        entityType,
        actionType,
        label,
        deletedAt: deletedAt || new Date(deletedTimestamp).toISOString(),
        deletedTimestamp,
        templeId,
        operator: operator || undefined,
        deviceInfo: deviceInfo || undefined,
        diffs,
        beforeData,
        afterData,
      });
    });
  }

  const extractedFamilyMembers = households.flatMap((h) => h.familyMembers || []);

  // Post-import ID sanitization and integrity validation to fix corrupted templeId/householdId mappings
  registerHouseholdSnapshot(physicalSnapshot);
  const sanitized = sanitizeAppDataset({
    households,
    pastRecords,
    transactions,
    memorialServices,
    templeTodos,
    familyMembers: extractedFamilyMembers,
    temples,
    templeInfo,
  });

  const finalHouseholds = sanitized.households;

  const availablePriests = parsedPriests.length > 0 ? parsedPriests : (options?.priests || []);
  if (availablePriests.length > 0) {
    for (const h of finalHouseholds) {
      if (h.tanagyoPriestName && !h.tanagyoPriestId) {
        const matched = availablePriests.find((p) => p.name === h.tanagyoPriestName);
        if (matched) h.tanagyoPriestId = matched.id;
      } else if (h.tanagyoPriestId && !h.tanagyoPriestName) {
        const matched = availablePriests.find((p) => p.id === h.tanagyoPriestId);
        if (matched) h.tanagyoPriestName = matched.name;
      }
    }
  }
  const finalPastRecords = sanitized.pastRecords;
  const finalTransactions = sanitized.transactions;
  const finalMemorialServices = sanitized.memorialServices;
  const finalTempleTodos = sanitized.templeTodos;
  const finalFamilyMembers = sanitized.familyMembers;

  // Use parsed masterOptions directly if present, otherwise merge from data
  const mergedMasterOptions = masterOptions || mergeMasterOptionsWithData(
    EMPTY_MASTER_OPTIONS,
    finalHouseholds,
    finalTransactions
  );

  // 12. Parse Batch Accounting Data (一括会計設定 & 一括会計受付)
  const batchConfigSheetName = findSheet(['一括会計設定', '一括会計設定マスタ', '一括設定']);
  const { headers: batchConfigHeaders, rows: batchConfigRows } = getSheetDataByName(batchConfigSheetName);
  const parsedBatchConfig = batchConfigHeaders.length > 0 && batchConfigRows.length > 0
    ? parseBatchAccountingConfigFromRows([batchConfigHeaders, ...batchConfigRows])
    : null;

  if (parsedBatchConfig && !options?.readOnly) {
    saveBatchAccountingConfig(parsedBatchConfig);
  }

  const batchSheetName = findSheet(['一括会計受付', '一括会計', '一括受付', '一括記帳']);
  const { headers: batchHeaders, rows: batchRows } = getSheetDataByName(batchSheetName);
  let parsedBatchAccountingData: BatchAccountingData | undefined = undefined;
  if ((batchHeaders.length > 0 && batchRows.length > 0) || parsedBatchConfig) {
    const configRows = batchConfigHeaders.length > 0 ? [batchConfigHeaders, ...batchConfigRows] : undefined;
    const receptionRows = batchHeaders.length > 0 ? [batchHeaders, ...batchRows] : undefined;
    const reconstructed = reconstructBatchAccountingData(configRows, receptionRows, finalHouseholds, templeInfo, options?.readOnly);
    if (reconstructed) {
      parsedBatchAccountingData = reconstructed;
      if (!options?.readOnly) saveBatchAccountingData(reconstructed);
    }
  }

  // 15. 戦没・災害物故者命日設定
  const disasterSheetName = findSheet(['戦没・災害物故者命日設定', '戦没災害物故者命日設定', '災害物故者命日設定', '戦没物故者命日設定', '戦没・災害物故者', '災害物故者', '戦没者設定', '災害物故者設定']);
  const { headers: disasterHeaders, rows: disasterRows } = getSheetDataByName(disasterSheetName);
  let parsedDisasterEvents: DisasterMemorialEvent[] | undefined = undefined;
  if (disasterHeaders.length > 0 && disasterRows.length > 0) {
    const events = parseDisasterEventsFromRows([disasterHeaders, ...disasterRows]);
    if (events.length > 0) {
      parsedDisasterEvents = events;
      if (!options?.readOnly) saveDisasterMemorialEvents(events, false);
    }
  }

  const totalRecordsCount =
    finalHouseholds.length +
    finalPastRecords.length +
    finalMemorialServices.length +
    finalTempleTodos.length +
    finalTransactions.length +
    finalFamilyMembers.length +
    parsedPriests.length +
    (parsedDisasterEvents ? parsedDisasterEvents.length : 0);

  const hasAnyData =
    totalRecordsCount > 0 ||
    Boolean(templeInfo) ||
    (temples && temples.length > 0) ||
    parsedPriests.length > 0 ||
    parsedDeletedRecords.length > 0 ||
    Boolean(parsedBatchAccountingData) ||
    Boolean(parsedDisasterEvents && parsedDisasterEvents.length > 0) ||
    Object.keys(templeMasterOptionsMap).length > 0;

  const cleanReviewStart = options?.requireCompleteSchema && options?.readOnly && (options.startupReset || options.discardPendingLocalChanges || options.discardOwnPendingLocalChanges);
  const householdReviews = cleanReviewStart ? [] : await findHouseholdReviews(spreadsheetId, physicalSnapshot);
  const result: SheetsImportResult = {
    templeInfo,
    temples,
    households: finalHouseholds,
    householdReviews,
    familyMembers: finalFamilyMembers,
    pastRecords: finalPastRecords,
    memorialServices: finalMemorialServices,
    templeTodos: finalTempleTodos,
    transactions: finalTransactions,
    needsFiscalRetentionSync: false,
    allNoticeTemplates,
    batchAccountingConfig: parsedBatchConfig,
    masterOptions: mergedMasterOptions,
    templeMasterOptionsMap: Object.keys(templeMasterOptionsMap).length > 0 ? templeMasterOptionsMap : undefined,
    noticeTemplates,
    priests: parsedPriests.length > 0 ? parsedPriests : undefined,
    deletedRecords: parsedDeletedRecords.length > 0 ? parsedDeletedRecords.sort((a, b) => b.deletedTimestamp - a.deletedTimestamp) : undefined,
    batchAccountingData: parsedBatchAccountingData,
    disasterEvents: parsedDisasterEvents,
    hasAnyData,
    totalRecordsCount,
  };
  await maintenance?.finishRead(accessToken, maintenanceRevision);
  await rememberRowSyncRead(spreadsheetId, physicalSnapshot, options?.discardPendingLocalChanges === true && options?.requireCompleteSchema === true, options?.allowUncertainComparison === true && options?.readOnly === true, resetScope);
  if (cleanReviewStart) await resetHouseholdReviewWatches(spreadsheetId);
  return result;
}

/**
 * Reads history only. Append mode requires sorting by timestamp, not physical row position.
 * Used for background polling (every ~10s) without triggering full sheet download or UI sync states.
 */
export async function fetchLatestOperationLogs(
  accessToken: string,
  spreadsheetId: string,
  limit: number = 30
): Promise<{ logs: DeletedRecordEntry[]; latestTimestamp: number } | null> {
  try {
    // Append mode keeps existing rows in place, so recent entries may be at either end.
    // Detailed before/after snapshots in column L are unnecessary for polling.
    const range = encodeURIComponent(`'操作・削除履歴'!A2:G`);
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}?valueRenderOption=FORMATTED_VALUE`;
    const res = await fetchWithRetry(
      url,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      2, // only 2 retries
      350, // fast backoff
      7000 // 7s timeout
    );

    if (!res.ok) {
      throw Object.assign(new Error(`操作履歴を取得できませんでした（HTTP ${res.status}）。`), { status: res.status, isAuthError: res.status === 401 });
    }

    const data = await res.json();
    const rows: string[][] = data.values || [];
    if (!rows || rows.length === 0) {
      return { logs: [], latestTimestamp: 0 };
    }

    const parsed: DeletedRecordEntry[] = [];
    let maxTimestamp = 0;

    rows.forEach((row, idx) => {
      // Row format: [0:履歴ID, 1:操作種別, 2:対象エンティティ, 3:対象ID, 4:対象名称/内容, 5:削除・操作日時, 6:日時(ms), 7:所属寺院, 8:所属寺院ID, 9:操作者, 10:端末・環境, 11:変更差分詳細]
      const logId = String(row[0] || '').trim();
      const id = String(row[3] || '').trim();
      if (!id || id.startsWith('LOG-') || id === 'ID' || id === '対象ID' || id === 'レコードID') return;

      const actionType = (row[1] || 'delete') as any;
      const entityType = (row[2] || 'household') as any;
      const label = row[4] || '';
      const deletedAt = row[5] || '';
      let deletedTimestamp = row[6] ? Number(row[6]) : 0;
      if (!deletedTimestamp || isNaN(deletedTimestamp) || deletedTimestamp <= 0) {
        if (deletedAt) {
          deletedTimestamp = new Date(deletedAt).getTime();
        }
      }
      if (isNaN(deletedTimestamp) || deletedTimestamp <= 0) {
        deletedTimestamp = Date.now();
      }

      if (deletedTimestamp > maxTimestamp) {
        maxTimestamp = deletedTimestamp;
      }

      const templeId = row[8] ? String(row[8]).trim() : undefined;
      const operator = normalizeLogOperator(row[9], row[10]);
      const deviceInfo = row[10] ? String(row[10]).trim() : undefined;

      let diffs: any = undefined;
      let beforeData: any = undefined;
      let afterData: any = undefined;
      if (row[11]) {
        const parsed = parseGoogleSheetDiffCell(String(row[11]).trim());
        diffs = parsed.diffs;
        beforeData = parsed.beforeData;
        afterData = parsed.afterData;
      }

      parsed.push({
        logId: logId || `LOG-${deletedTimestamp}-${idx}`,
        id,
        entityType,
        actionType,
        label,
        deletedAt: deletedAt || new Date(deletedTimestamp).toISOString(),
        deletedTimestamp,
        templeId,
        operator: operator || undefined,
        deviceInfo: deviceInfo || undefined,
        diffs,
        beforeData,
        afterData,
      });
    });

    return { logs: parsed.sort((a, b) => b.deletedTimestamp - a.deletedTimestamp).slice(0, limit), latestTimestamp: maxTimestamp };
  } catch (err) {
    // Preserve auth/network distinctions for the reconnect UI.
    throw err;
  }
}

export async function importFromSheets(...args: Parameters<typeof importFromSheetsCore>): Promise<SheetsImportResult> {
  if (args[2]?.startupReset && typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request('jbtd-row-save-' + args[1], () => importFromSheetsCore(...args));
  }
  return importFromSheetsCore(...args);
}
