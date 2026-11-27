import { captureRowReadBaseline, restoreRowReadBaseline } from './utils/rowSyncClient';
import { directorySaveTables } from './utils/directorySaveScope';
import { recordSyncReason, readSyncReason } from './utils/syncDiagnostics';
import { removeSubsidiary } from './utils/removeSubsidiary';
import { receiptOperations } from './utils/receiptOutbox';
import { hasOnlyIndependentPendingChanges } from './utils/threeWaySheetsMerge';
import { MergeProgress } from './components/MergeProgress';
import { generateNewHouseholdId } from './utils/dankaIdUtils';
import { hasLocalAuditChanges } from './utils/sheetsMergeJournal';
import { changedDuringImport, withoutSharedHistory } from './utils/importChangeGuard';
import { importChanges } from './utils/importAudit';
import { stampTempleUpdate, templeContentChanged, templeValueKey } from './utils/templeAudit';
import { queueAudit, pendingAudit, currentPageAudit, getLocalAuditRevision } from './utils/pendingAudit';
import { HistoryMaintenancePanel } from './components/HistoryMaintenancePanel';
import { maintenanceClient, maintenanceStopped, setMaintenanceLocalStatus } from './utils/historyMaintenance';
import { SheetsWriteSafety } from './utils/sheetsReadSafety';
import { HouseholdReview, watchHouseholdDeletion, reserveHousehold, retainedHouseholds, assertNoDeletedHouseholdReuse, confirmDeletedHouseholdEdit } from './utils/householdRetention';
import { DeletedHouseholdReviewDialog } from './components/DeletedHouseholdReviewDialog';
import { resolveHouseholdDeletionReview } from './lib/googleSheets';
import { Dataset, MergeChoices, stableMergeValue, verifyMergedReadback } from './utils/threeWaySheetsMerge';
import { acknowledgeReceiptOperations, acknowledgeSheets, readMergeBaseline } from './utils/sheetsMergeJournal';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Header } from './components/Header';
import { HouseholdList } from './components/HouseholdList';
import { HouseholdModal } from './components/HouseholdModal';
import { KakochoList } from './components/KakochoList';
import { MemorialServiceManager } from './components/MemorialServiceManager';
import { ReservationCalendarManager } from './components/ReservationCalendarManager';
import { PrintEngine } from './components/PrintEngine';
import { AccountingManager } from './components/AccountingManager';
import { DailyMemorialList } from './components/DailyMemorialList';
import { TempleInfoModal } from './components/TempleInfoModal';
import { MasterOptionsModal } from './components/MasterOptionsModal';
import { GoogleSheetsModal } from './components/GoogleSheetsModal';
import { GoogleSheetsUndoInterruptModal } from './components/GoogleSheetsUndoInterruptModal';
import { ExternalDataImportModal } from './components/ExternalDataImportModal';
import { OperationHistoryModal } from './components/OperationHistoryModal';
import { MobileApp } from './components/mobile/MobileApp';
import { StartupLauncher } from './components/StartupLauncher';
import { PostEmptyStartupPromptModal } from './components/PostEmptyStartupPromptModal';

import { FamilyManager } from './components/FamilyManager';

import { initAuth, getAccessToken, googleSignIn, isAuthError, getCurrentUser, getActiveGoogleAccountName, clearCachedAccessToken } from './lib/googleAuth';
import { 
  findOrCreateSpreadsheet, 
  exportToSheets,
  appendAccountingReceipts,
  exportSpecificTablesToSheets, 
  importFromSheets, 
  clearAllSpreadsheetData, 
  deleteAllExistingSpreadsheetsByName,
  createNewSpreadsheet,
  createAndInitializeEmptySpreadsheet,
  SPREADSHEET_NAME,
  isNotFoundError,
  SheetsImportResult,
  fetchLatestOperationLogs 
} from './lib/googleSheets';
import { GoogleDriveEmptyConfirmModal } from './components/GoogleDriveEmptyConfirmModal';
import { mergeDatasetsWithAuditPriority, MergedDatasetResult } from './utils/syncMergeUtils';
import { exportToExcel, importFromExcel } from './utils/excelUtils';
import { ImportTargetType } from './utils/externalImportUtils';
import { mergeMasterOptionsWithData, getTempleMasterOptions, mergeAllTempleMasterOptions } from './utils/masterOptionsUtils';
import { 
  getSavedBatchAccountingData, 
  getSavedBatchAccountingConfig,
  applyImportedBatchAccountingConfig,
  saveBatchAccountingData, 
  saveBatchAccountingConfig,
  clearBatchAccountingData,
  clearBatchAccountingEntries 
} from './utils/batchAccountingUtils';

import {
  safeStorage,
  saveJsonState,
  cacheJsonState,
  loadJsonState,
  idbGet,
  idbRemove,
  idbClear,
  clearAllTerminalCache,
  clearMemoryStateCache
} from './utils/storageUtils';
import { isTutorialDataRemaining } from './utils/tutorialDetector';

import {
  Household,
  PastRecord,
  MemorialService,
  Transaction,
  TempleInfo,
  TempleProfile,
  MasterOptions,
  FamilyMember,
  AppSnapshot,
  TempleTodo,
  Priest,
  DeletedRecordEntry,
  BatchAccountingData,
  DisasterMemorialEvent
} from './types';
import {
  getSavedDisasterMemorialEvents,
  saveDisasterMemorialEvents,
  DEFAULT_DISASTER_MEMORIAL_EVENTS
} from './utils/disasterMemorialUtils';
import { clearAllStartupCaches } from './utils/startupCleanup';
import {
  getSavedNoticeTemplates,
  getAllSavedNoticeTemplates,
  saveAllNoticeTemplates,
  saveNoticeTemplates,
  calculateNiibonFromDeathDate,
  sortHouseholds,
  normalizeDateInput,
  NoticeTemplateItem,
  MemorialNoticeTarget,
  generateHiganPeriods,
  getUpcomingMailingPeriodId,
  calculateHouseholdMilestoneTargetsMap,
} from './utils/memorialCalculator';
import { stripAutoCarryoverTransactions, getJapanDateString, getFiscalRetentionKey } from './utils/fiscalYearUtils';
import { withCreationAudit, withUpdateAudit, getCurrentAuditFields } from './utils/auditUtils';
import { computeEntityDiff } from './utils/diffUtils';
import { migrateAllDankaIds } from './utils/dankaIdUtils';
import { sanitizeAppDataset } from './utils/sanitizeDataUtils';
import { useAppHistory } from './hooks/useAppHistory';
import { getPreviousDay } from './utils/calendarUtils';
import { syncTobaTodosList } from './utils/tobaTodoSync';
import { 
  recordDeletedRecord, 
  recordDeletedRecordsBatch, 
  loadDeletedRecordsLog,
  MAX_DELETED_LOG_LENGTH,
  saveDeletedRecordsLog,
  clearDeletedRecordsLog,
  unrecordDeletedRecord,
  recordOperationLog,
  mergeDeletedRecordsLogs
} from './utils/deletedRecordsLog';
import {
  INITIAL_TEMPLE_INFO,
  INITIAL_TEMPLES,
  INITIAL_HOUSEHOLDS,
  INITIAL_PAST_RECORDS,
  INITIAL_MEMORIAL_SERVICES,
  INITIAL_TEMPLE_TODOS,
  INITIAL_TRANSACTIONS,
  INITIAL_MASTER_OPTIONS,
  EMPTY_MASTER_OPTIONS,
  EMPTY_TEMPLE_INFO,
  EMPTY_TEMPLES,
  INITIAL_FAMILY_MEMBERS,
  INITIAL_PRIESTS,
} from './data/initialData';

function getSheetsPayload(state: any) {
  return {
    allNoticeTemplates: state.allNoticeTemplates ?? getAllSavedNoticeTemplates(),
    batchAccountingConfig: state.batchAccountingConfig !== undefined ? state.batchAccountingConfig : getSavedBatchAccountingConfig(),
    templeInfo: state.templeInfo, temples: state.temples || [], households: state.households || [],
    pastRecords: state.pastRecords || [], memorialServices: state.memorialServices || [],
    transactions: state.transactions || [], masterOptions: state.masterOptions,
    noticeTemplates: state.noticeTemplates, templeTodos: state.templeTodos || [],
    templeMasterOptionsMap: state.templeMasterOptionsMap || {}, priests: state.priests || [],
    batchAccountingData: state.batchAccountingData || null, deletedRecords: state.deletedRecords || [],
    disasterEvents: state.disasterEvents || [],
  };
}

function computePayloadSignature(payload: any): string {
  if (!payload) return '';
  try {
    const str = JSON.stringify({ payload: getSheetsPayload(payload), fiscalRetention: getFiscalRetentionKey(payload.templeInfo, payload.temples) });
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
    }
    return `${hash >>> 0}_${str.length}`;
  } catch {
    return String(Date.now());
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<string>('households');
  const [calendarTargetDate, setCalendarTargetDate] = useState<string | undefined>(undefined);

  // Shared Collaboration Sheet ID (supports URL parameter: sheetId=...)
  const [sharedInviteSheetId, setSharedInviteSheetId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      // Clean up legacy staff mode flag to ensure full access
      safeStorage.removeItem('renge_staff_mode');
      const params = new URLSearchParams(window.location.search);
      const sId = params.get('sheetId');
      if (sId) {
        safeStorage.setItem('renge_shared_invite_sheet_id', sId);
        return sId;
      }
      return safeStorage.getItem('renge_shared_invite_sheet_id');
    }
    return null;
  });

  // 共有データ接続モード（共有リンク・招待から起動した場合にtrue）
  const [isSharedMode, setIsSharedMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('sheetId')) {
        try {
          sessionStorage.setItem('renge_is_shared_mode', 'true');
        } catch {}
        return true;
      }
      try {
        return sessionStorage.getItem('renge_is_shared_mode') === 'true';
      } catch {
        return false;
      }
    }
    return false;
  });

  // View mode: 'desktop' | 'mobile' (supports responsive auto-detect on phone access & free manual toggle)
  const [viewMode, setViewMode] = useState<'desktop' | 'mobile'>(() => {
    const saved = safeStorage.getItem('renge_view_mode');
    if (saved === 'mobile' || saved === 'desktop') return saved;
    if (typeof window !== 'undefined') {
      const isMobileWidth = window.innerWidth < 768;
      const isTouchOrPhoneAgent = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
      if (isMobileWidth || isTouchOrPhoneAgent) {
        return 'mobile';
      }
    }
    return 'desktop';
  });

  const handleSetViewMode = (mode: 'desktop' | 'mobile') => {
    setViewMode(mode);
    safeStorage.setItem('renge_view_mode', mode);
  };

  // Helper to obtain operator and device info for audit logging
  const getCurrentOperatorInfo = () => {
    const user = getCurrentUser();
    const activeGoogleName = getActiveGoogleAccountName();
    const operator = user?.displayName?.trim() || user?.email?.trim() || activeGoogleName || 'Google未連携';
    const device = viewMode === 'mobile' ? 'スマホ' : 'PC';
    return { operator, deviceInfo: device };
  };

  // Navigate to Calendar with optional target date
  const handleNavigateToCalendar = (targetDate?: string) => {
    if (targetDate) {
      setCalendarTargetDate(targetDate);
    }
    setActiveTab('reservations');
  };

  // Startup Launcher Screen: 起動時・ブラウザ更新時は完全に空の状態で立ち上がり、4つの選択肢を表示
  const [isStartupLauncherOpen, setIsStartupLauncherOpen] = useState<boolean>(true);
  const [isStartupLoading, setIsStartupLoading] = useState<boolean>(false);
  const [startupLoadingMsg, setStartupLoadingMsg] = useState<string>('データを読み込み中...');
  const [showStartupDriveEmptyModal, setShowStartupDriveEmptyModal] = useState<boolean>(false);
  const [startupDriveEmptyToken, setStartupDriveEmptyToken] = useState<string | null>(null);
  const [isStartupDriveEmptyCreating, setIsStartupDriveEmptyCreating] = useState<boolean>(false);

  const isStartupLauncherOpenRef = useRef<boolean>(isStartupLauncherOpen);
  useEffect(() => {
    isStartupLauncherOpenRef.current = isStartupLauncherOpen;
  }, [isStartupLauncherOpen]);

  const isCleanWritingRef = useRef<boolean>(false);
  const [householdReviews, setHouseholdReviews] = useState<HouseholdReview[]>([]);
  const [householdReviewBusy, setHouseholdReviewBusy] = useState(false);
  const [householdReviewError, setHouseholdReviewError] = useState('');

  // Multi-temple profiles & Active temple ID (Default: Empty)
  const [temples, setTemples] = useState<TempleProfile[]>(EMPTY_TEMPLES);
  const [activeTempleId, setActiveTempleId] = useState<string>('temple-main');

  // Application state (Default: Empty on fresh start / reload)
  const [templeInfo, setTempleInfo] = useState<TempleInfo>(EMPTY_TEMPLE_INFO);
  const [masterOptions, setMasterOptions] = useState<MasterOptions>(EMPTY_MASTER_OPTIONS);
  const [templeMasterOptionsMap, setTempleMasterOptionsMap] = useState<Record<string, MasterOptions>>({});
  const [noticeTemplates, setNoticeTemplates] = useState<{ higan: string; niibon: string }>({ higan: '', niibon: '' });
  const [households, setHouseholds] = useState<Household[]>([]);
  const [pastRecords, setPastRecords] = useState<PastRecord[]>([]);
  const [memorialServices, setMemorialServices] = useState<MemorialService[]>([]);
  const [templeTodos, setTempleTodos] = useState<TempleTodo[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [priests, setPriests] = useState<Priest[]>([]);
  const [batchAccountingData, setBatchAccountingData] = useState<BatchAccountingData | null>(null);
  const [deletedRecords, setDeletedRecords] = useState<DeletedRecordEntry[]>([]);
  const [disasterEvents, setDisasterEvents] = useState<DisasterMemorialEvent[]>(() => getSavedDisasterMemorialEvents());
  const [isHistoryMaintenanceOpen, setIsHistoryMaintenanceOpen] = useState(false);
  const [sheetHistoryCount, setSheetHistoryCount] = useState<number | null>(null);
  const [isOperationHistoryModalOpen, setIsOperationHistoryModalOpen] = useState<boolean>(false);

  useEffect(() => {
    const handleDisasterUpdate = (e: any) => {
      const updated = e?.detail || getSavedDisasterMemorialEvents();
      setDisasterEvents(updated);
      if (syncStateRef.current) {
        syncStateRef.current.disasterEvents = updated;
      }
    };
    window.addEventListener('disasterMemorialEventsUpdated', handleDisasterUpdate as EventListener);
    return () => {
      window.removeEventListener('disasterMemorialEventsUpdated', handleDisasterUpdate as EventListener);
    };
  }, []);

  const refreshDeletedRecords = useCallback(() => {
    if (isStartupLauncherOpenRef.current) return;
    const logs = loadDeletedRecordsLog();
    setDeletedRecords(logs);
    if (syncStateRef.current) {
      syncStateRef.current.deletedRecords = logs;
    }
  }, []);

  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'temple_deleted_records_log') {
        refreshDeletedRecords();
      }
    };
    const handleCustomChange = () => {
      refreshDeletedRecords();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('temple_deleted_records_changed', handleCustomChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('temple_deleted_records_changed', handleCustomChange);
    };
  }, [refreshDeletedRecords]);

  // 過去ログの旧「管理者」「寺院関係者」表記を、現在のGoogleアカウント名に自動更新（操作者を正しく判別可能にする）
  useEffect(() => {
    if (isStartupLauncherOpenRef.current) return;
    const rawLogs = loadDeletedRecordsLog();
    const currentUser = getCurrentUser();
    const activeGoogleName = currentUser?.displayName?.trim() || currentUser?.email?.trim() || getActiveGoogleAccountName();
    if (!activeGoogleName) return;

    let hasChanges = false;
    const migrated = rawLogs.map((entry) => {
      const op = entry.operator ? entry.operator.trim() : '';
      let nextOp = op;
      if (!op || op === '管理者' || op === '寺院関係者') {
        nextOp = activeGoogleName;
      }
      if (nextOp !== entry.operator) {
        hasChanges = true;
        return { ...entry, operator: nextOp };
      }
      return entry;
    });

    if (hasChanges) {
      saveDeletedRecordsLog(migrated);
      setDeletedRecords(migrated);
    }
  }, []);

  // ダミー檀家データの住所マイグレーション：丁目・番地は数字のまま、号をすべて「⚫️」に自動同期
  useEffect(() => {
    if (isStartupLauncherOpenRef.current) return;
    const rawHouseholds = loadJsonState<Household[]>('temple_households', []);
    if (!rawHouseholds || rawHouseholds.length === 0) return;

    let hasChanges = false;
    const initialAddressMap = new Map(INITIAL_HOUSEHOLDS.map((h) => [h.id, h.address]));

    const fixedHouseholds = rawHouseholds.map((h) => {
      let nextAddr = h.address;
      let nextTanagyoAddr = h.tanagyoAddress;
      let changed = false;

      // 初期ダミー世帯の場合、最新のINITIAL_HOUSEHOLDS住所（号が⚫️）に同期
      if (initialAddressMap.has(h.id)) {
        const canonicalAddr = initialAddressMap.get(h.id);
        if (canonicalAddr && h.address !== canonicalAddr) {
          nextAddr = canonicalAddr;
          changed = true;
        }
      } else if (h.address && /(\d+)-(\d+)-(\d+)$/.test(h.address)) {
        // 一般のダミーデータ形式（X-Y-Z）で号が数字のままの場合、号を⚫️に変換
        const masked = h.address.replace(/(\d+)-(\d+)-(\d+)$/, '$1-$2-⚫️');
        if (masked !== h.address) {
          nextAddr = masked;
          changed = true;
        }
      }

      if (h.tanagyoAddress && /(\d+)-(\d+)-(\d+)$/.test(h.tanagyoAddress)) {
        const masked = h.tanagyoAddress.replace(/(\d+)-(\d+)-(\d+)$/, '$1-$2-⚫️');
        if (masked !== h.tanagyoAddress) {
          nextTanagyoAddr = masked;
          changed = true;
        }
      }

      if (changed) {
        hasChanges = true;
        return {
          ...h,
          address: nextAddr,
          tanagyoAddress: nextTanagyoAddr,
        };
      }
      return h;
    });

    if (hasChanges) {
      saveJsonState('temple_households', fixedHouseholds);
      setHouseholds(fixedHouseholds);
    }

    // 家族データの住所も同様に号を⚫️に同期
    const rawFamily = loadJsonState<FamilyMember[]>('temple_family_members', []);
    if (rawFamily && rawFamily.length > 0) {
      let familyChanged = false;
      const fixedFamily = rawFamily.map((f) => {
        if (f.address && /(\d+)-(\d+)-(\d+)$/.test(f.address)) {
          const masked = f.address.replace(/(\d+)-(\d+)-(\d+)$/, '$1-$2-⚫️');
          if (masked !== f.address) {
            familyChanged = true;
            return { ...f, address: masked };
          }
        }
        return f;
      });
      if (familyChanged) {
        saveJsonState('temple_family_members', fixedFamily);
        setFamilyMembers(fixedFamily);
      }
    }
  }, []);

  const handleSaveBatchAccountingData = (data: BatchAccountingData | null) => {
    setBatchAccountingData(data);
    syncStateRef.current.batchAccountingData = data;
    if (data) {
      saveBatchAccountingData(data);
      saveBatchAccountingConfig({
        id: `config-${data.templeId || 'temple-main'}`,
        configDate: data.configDate,
        cat1: data.cat1,
        notes1: data.notes1,
        defaultAmount1: data.defaultAmount1,
        cat2: data.cat2,
        notes2: data.notes2,
        defaultAmount2: data.defaultAmount2,
        cat3: data.cat3,
        notes3: data.notes3,
        defaultAmount3: data.defaultAmount3,
        appliedPreset: data.appliedPreset,
        templeId: data.templeId,
        lastSavedAt: data.lastSavedAt,
      });
    } else {
      clearBatchAccountingEntries();
    }
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      'batch-accounting',
      'batchAccounting',
      'update',
      data ? `一括会計受付データを保存（${Object.keys(data.entries || {}).length}件）` : '一括会計受付データをクリア',
      activeTempleId !== 'ALL' ? activeTempleId : (temples[0]?.id || 'temple-main'),
      operator,
      deviceInfo
    );
    refreshDeletedRecords();
    // The debounced autosync saves reception state, transactions and audit together.
    // Starting a second immediate write here races the batch transaction handler.
  };

  const handleSavePriests = (newPriests: Priest[], deferSync = false) => {
    if (templeValueKey(newPriests) === templeValueKey(syncStateRef.current.priests)) return;
    recordHistory('登録僧侶一覧を変更');
    const removedPriests = syncStateRef.current.priests.filter(p => !newPriests.some(next => next.id === p.id));
    setPriests(newPriests);
    saveJsonState('temple_priests', newPriests);
    syncStateRef.current.priests = newPriests;
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    for (const priest of removedPriests) {
      recordOperationLog(priest.id, 'priest', 'delete', `僧侶「${priest.name}」を削除`, priest.templeId, operator, deviceInfo, undefined, priest);
    }
    recordOperationLog(
      'priests-list',
      'priest',
      'update',
      `登録僧侶一覧を変更（${newPriests.length}名）`,
      activeTempleId !== 'ALL' ? activeTempleId : (temples[0]?.id || 'temple-main'),
      operator,
      deviceInfo
    );
    refreshDeletedRecords();
    // Googleシートの該当テーブル（登録僧侶一覧・操作履歴）を初期化して端末側レコードに置き換え
    if (!deferSync) cleanWriteSpecificTablesToGoogleSheets(['登録僧侶一覧', '操作・削除履歴']);
  };

  // Cross-tab states for Print Engine & List Sorting / Excluding
  const [selectedIdsForPrint, setSelectedIdsForPrint] = useState<string[]>([]);
  const [customPrintMessage, setCustomPrintMessage] = useState<string>('');
  const [milestoneTargetsMap, setMilestoneTargetsMap] = useState<Record<string, MemorialNoticeTarget[]>>({});
  const [milestonePeriodLabel, setMilestonePeriodLabel] = useState<string>('');

  // Default initialize milestone targets for upcoming mailing period if not set
  useEffect(() => {
    if (pastRecords.length === 0) return;
    if (!milestonePeriodLabel) {
      const currentYear = new Date().getFullYear();
      const bonSeason = templeInfo?.bonSeason || '8月盆';
      const periods = generateHiganPeriods(currentYear, bonSeason);
      const upcomingId = getUpcomingMailingPeriodId(currentYear, bonSeason);
      const defaultPeriod = periods.find((p) => p.id === upcomingId) || periods[0];
      if (defaultPeriod) {
        const initialMap = calculateHouseholdMilestoneTargetsMap(pastRecords, defaultPeriod, undefined, templeInfo);
        setMilestoneTargetsMap(initialMap);
        setMilestonePeriodLabel(defaultPeriod.label);
      }
    }
  }, [pastRecords.length, templeInfo?.bonSeason, milestonePeriodLabel]);

  const handleUpdateMilestoneTargets = useCallback(
    (targetsMap: Record<string, MemorialNoticeTarget[]>, periodLabel: string) => {
      setMilestoneTargetsMap(targetsMap);
      setMilestonePeriodLabel(periodLabel);
    },
    []
  );

  const [householdSortKey, setHouseholdSortKey] = useState<string>(() => {
    return safeStorage.getItem('household_sort_key') || 'id';
  });
  const [householdSortOrder, setHouseholdSortOrder] = useState<'asc' | 'desc'>(() => {
    return (safeStorage.getItem('household_sort_order') as 'asc' | 'desc') || 'asc';
  });
  const [excludedHouseholdIds, setExcludedHouseholdIds] = useState<string[]>([]);

  // Google Sheets Auto-Sync States
  const [syncStatus, setSyncStatus] = useState<'synced' | 'syncing' | 'error' | 'disconnected'>('disconnected');
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(() => {
    return safeStorage.getItem('temple_google_sheet_last_sync');
  });
  const [syncCompletion, setSyncCompletion] = useState<{ count: number; at: number } | null>(null);
  const [pendingAccountingCount, setPendingAccountingCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const ids = new Set(transactions.map(t => t.id));
    currentPageAudit().then(logs => {
      if (!cancelled) setPendingAccountingCount(new Set(logs.filter(l => l.entityType === 'transaction' && l.actionType === 'create' && ids.has(l.id)).map(l => l.id)).size);
    }).catch(() => { /* The save path reports durable-storage errors. */ });
    return () => { cancelled = true; };
  }, [transactions, deletedRecords, syncStatus]);
  useEffect(() => {
    if (!syncCompletion) return;
    const timer = window.setTimeout(() => setSyncCompletion(null), 5000);
    return () => window.clearTimeout(timer);
  }, [syncCompletion]);
  const syncCompletionNotice = pendingAccountingCount > 0 ? (
    <div role="status" aria-live="polite" className="h-full box-border flex items-center border border-amber-500/60 bg-amber-950/80 text-amber-200 px-3 py-0 shadow-xs text-xs font-sans font-bold leading-none whitespace-nowrap pointer-events-none">
      会計 {pendingAccountingCount.toLocaleString('ja-JP')}件{syncStatus === 'syncing' ? '送信中' : '送信待ち'}
    </div>
  ) : syncCompletion && syncStatus === 'synced' ? (
    <div role="status" aria-live="polite" className="h-full box-border flex items-center border border-emerald-500/60 bg-emerald-950/80 text-emerald-300 px-3 py-0 shadow-xs text-xs font-sans font-bold leading-none whitespace-nowrap pointer-events-none">
      {syncCompletion.count.toLocaleString('ja-JP')}件同期しました
    </div>
  ) : null;
  const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null);
  const [isInitialLoaded, setIsInitialLoaded] = useState<boolean>(false);

  // Snapshot generator for Undo / Redo
  const getCurrentSnapshot = useCallback((): AppSnapshot => {
    return {
      description: '',
      timestamp: Date.now(),
      households,
      pastRecords,
      transactions,
      memorialServices,
      templeTodos,
      templeInfo,
      masterOptions,
      templeMasterOptionsMap,
      selectedIdsForPrint,
      householdSortKey,
      householdSortOrder,
      excludedHouseholdIds,
      priests,
      deletedRecords: loadDeletedRecordsLog(),
    };
  }, [
    households,
    pastRecords,
    transactions,
    memorialServices,
    templeTodos,
    templeInfo,
    masterOptions,
    templeMasterOptionsMap,
    selectedIdsForPrint,
    householdSortKey,
    householdSortOrder,
    excludedHouseholdIds,
    priests,
  ]);

  // Snapshot Restorer for Undo / Redo
  const restoreSnapshot = useCallback((snapshot: AppSnapshot) => {
    if (snapshot.households) setHouseholds(snapshot.households);
    if (snapshot.pastRecords) setPastRecords(snapshot.pastRecords);
    if (snapshot.transactions) setTransactions(snapshot.transactions);
    if (snapshot.memorialServices) setMemorialServices(snapshot.memorialServices);
    if (snapshot.templeTodos) setTempleTodos(snapshot.templeTodos);
    if (snapshot.templeInfo) setTempleInfo(snapshot.templeInfo);
    if (snapshot.masterOptions) setMasterOptions(snapshot.masterOptions);
    if (snapshot.templeMasterOptionsMap) setTempleMasterOptionsMap(snapshot.templeMasterOptionsMap);
    if (snapshot.selectedIdsForPrint) setSelectedIdsForPrint(snapshot.selectedIdsForPrint);
    if (snapshot.householdSortKey) {
      setHouseholdSortKey(snapshot.householdSortKey);
      safeStorage.setItem('household_sort_key', snapshot.householdSortKey);
    }
    if (snapshot.householdSortOrder) {
      setHouseholdSortOrder(snapshot.householdSortOrder);
      safeStorage.setItem('household_sort_order', snapshot.householdSortOrder);
    }
    if (snapshot.excludedHouseholdIds) setExcludedHouseholdIds(snapshot.excludedHouseholdIds);
    if (snapshot.priests) {
      setPriests(snapshot.priests);
      saveJsonState('temple_priests', snapshot.priests);
    }
    if (snapshot.deletedRecords) {
      saveDeletedRecordsLog(snapshot.deletedRecords);
    }
  }, []);

  // Google Sheets Undo / Redo Interrupt Confirmation Modal states
  const [isGoogleSheetsUndoInterruptOpen, setIsGoogleSheetsUndoInterruptOpen] = useState<boolean>(false);
  const [undoInterruptAction, setUndoInterruptAction] = useState<'undo' | 'redo'>('undo');

  const handleRequestUndoRef = useRef<() => void>(() => {});
  const handleRequestRedoRef = useRef<() => void>(() => {});

  const { canUndo, canRedo, undoDescription, redoDescription, undo, redo, recordHistory, clearHistory } = useAppHistory({
    getCurrentSnapshot,
    restoreSnapshot,
    onUndoRequest: () => handleRequestUndoRef.current(),
    onRedoRequest: () => handleRequestRedoRef.current(),
  });

  // Active Google Sheets connection check for Undo / Redo interruption
  const isGoogleConnected = useMemo(() => {
    if (syncStatus === 'disconnected') return false;
    const rawSheetInfo = safeStorage.getItem('temple_google_sheet_info');
    if (!rawSheetInfo) return false;
    try {
      const parsed = JSON.parse(rawSheetInfo);
      return Boolean(parsed && parsed.id);
    } catch {
      return false;
    }
  }, [syncStatus]);

  // Undo / Redo request handlers with Google Sheets connection check
  const handleRequestUndo = useCallback(() => {
    if (!canUndo) return;
    if (isGoogleConnected) {
      setUndoInterruptAction('undo');
      setIsGoogleSheetsUndoInterruptOpen(true);
    } else {
      // 連携していない時はダイアログ表示やバックアップ等を行わず、直接「元に戻す」を実行
      undo();
    }
  }, [canUndo, undo, isGoogleConnected]);

  const handleRequestRedo = useCallback(() => {
    if (!canRedo) return;
    if (isGoogleConnected) {
      setUndoInterruptAction('redo');
      setIsGoogleSheetsUndoInterruptOpen(true);
    } else {
      // 連携していない時はダイアログ表示やバックアップ等を行わず、直接「やり直す」を実行
      redo();
    }
  }, [canRedo, redo, isGoogleConnected]);

  useEffect(() => {
    handleRequestUndoRef.current = handleRequestUndo;
  }, [handleRequestUndo]);

  useEffect(() => {
    handleRequestRedoRef.current = handleRequestRedo;
  }, [handleRequestRedo]);

  // 既存出納データの兼務寺院 templeId 不整合の自動修復
  useEffect(() => {
    if (households.length === 0 || transactions.length === 0) return;

    let hasMisalignedTx = false;
    const mainTemple = temples.find((t) => t.isMain);
    const mainTempleId = mainTemple?.id || 'temple-main';
    const hhMap = new Map(households.map((h) => [h.id, h]));

    for (const t of transactions) {
      if (t.householdId) {
        const hh = hhMap.get(t.householdId);
        const expectedTempleId = hh?.templeId || (/^K\d+-/i.test(t.householdId) ? temples.find((item) => !item.isMain)?.id : undefined);
        if (expectedTempleId && expectedTempleId !== mainTempleId && expectedTempleId !== 'temple-main') {
          if (!t.templeId || t.templeId === mainTempleId || t.templeId === 'temple-main') {
            hasMisalignedTx = true;
            break;
          }
        }
      }
    }

    if (hasMisalignedTx) {
      const sanitized = sanitizeAppDataset({
        households,
        pastRecords,
        transactions,
        memorialServices,
        templeTodos,
        familyMembers,
        temples,
        templeInfo,
      });
      setTransactions(sanitized.transactions);
      syncStateRef.current.transactions = sanitized.transactions;
      saveJsonState('temple_transactions', sanitized.transactions);
    }
  }, [households, transactions, temples, templeInfo, pastRecords, memorialServices, templeTodos, familyMembers]);

  // Active master options based on active temple
  const activeMasterOptions = useMemo(() => {
    if (activeTempleId === 'ALL') {
      return mergeAllTempleMasterOptions(templeMasterOptionsMap, masterOptions);
    }
    return getTempleMasterOptions(activeTempleId, templeMasterOptionsMap, temples, masterOptions);
  }, [activeTempleId, templeMasterOptionsMap, temples, masterOptions]);

  // Active filtered datasets based on activeTempleId ('ALL' or specific temple ID)
  // 檀家名簿: 合算表示は禁止（混乱防止のため個別寺院のみ）。ALLの場合は本寺にフォールバック
  const activeHouseholds = useMemo(() => {
    const mainTemple = temples.find((t) => t.isMain);
    const mainTempleId = mainTemple?.id || 'temple-main';
    const targetId = activeTempleId === 'ALL' ? mainTempleId : activeTempleId;

    return households.filter((h) => {
      const hTempleId = h.templeId || mainTempleId;
      if (targetId === mainTempleId || targetId === 'temple-main') {
        return hTempleId === mainTempleId || hTempleId === 'temple-main';
      }
      return hTempleId === targetId;
    });
  }, [households, activeTempleId, temples]);

  // 左上で選択中の寺院（兼務寺院・本寺）のプロファイル情報を寺院一覧（temples）から動的解決
  const activeTempleInfo: TempleInfo = useMemo(() => {
    if (activeTempleId && activeTempleId !== 'ALL') {
      const matched = temples.find((t) => t.id === activeTempleId);
      if (matched) return matched;
    }
    const mainTemple = temples.find((t) => t.isMain) || temples[0];
    return mainTemple || templeInfo;
  }, [activeTempleId, temples, templeInfo]);

  // 会計処理方法（各寺院個別 / 全寺院合算）の判定
  const mainTempleProfile: TempleInfo = useMemo(() => {
    return temples.find((t) => t.isMain) || temples[0] || templeInfo;
  }, [temples, templeInfo]);

  const isAccountingCombined = useMemo(() => {
    return (mainTempleProfile?.accountingMode || templeInfo?.accountingMode) === 'combined';
  }, [mainTempleProfile, templeInfo]);

  // 会計管理: 各寺院個別モード（選択中寺院）または全寺院合算モード（全取引を本寺集約）
  const activeTransactions = useMemo(() => {
    if (isAccountingCombined) {
      return transactions;
    }
    const mainTempleId = mainTempleProfile?.id || 'temple-main';
    const targetId = activeTempleId === 'ALL' ? mainTempleId : activeTempleId;

    return transactions.filter((t) => {
      const tTempleId = t.templeId || mainTempleId;
      if (targetId === mainTempleId || targetId === 'temple-main') {
        return tTempleId === mainTempleId || tTempleId === 'temple-main';
      }
      return tTempleId === targetId;
    });
  }, [isAccountingCombined, transactions, activeTempleId, mainTempleProfile]);

  // 会計管理用の寺院情報・マスタ・世帯（全寺院合算時は本寺プロファイルを使用）
  const accountingTempleInfo: TempleInfo = useMemo(() => {
    if (isAccountingCombined) {
      return mainTempleProfile;
    }
    return activeTempleInfo;
  }, [isAccountingCombined, mainTempleProfile, activeTempleInfo]);

  const accountingMasterOptions = useMemo(() => {
    if (isAccountingCombined) {
      const mainTempleId = mainTempleProfile?.id || 'temple-main';
      return templeMasterOptionsMap[mainTempleId] || masterOptions;
    }
    return activeMasterOptions;
  }, [isAccountingCombined, mainTempleProfile, templeMasterOptionsMap, masterOptions, activeMasterOptions]);

  const accountingHouseholds = useMemo(() => {
    if (isAccountingCombined) {
      return households;
    }
    return activeHouseholds;
  }, [isAccountingCombined, households, activeHouseholds]);

  // 過去帳: 全寺院合算可能
  const activePastRecords = useMemo(() => {
    if (activeTempleId === 'ALL') return pastRecords;
    const mainTemple = temples.find((t) => t.isMain);
    const mainTempleId = mainTemple?.id || 'temple-main';

    return pastRecords.filter((r) => {
      let targetId = r.templeId;
      if (!targetId && r.householdId) {
        const hh = households.find((h) => h.id === r.householdId);
        if (hh && hh.templeId) {
          targetId = hh.templeId;
        }
      }
      if (!targetId) {
        targetId = mainTempleId;
      }
      if (activeTempleId === mainTempleId || activeTempleId === 'temple-main') {
        return targetId === mainTempleId || targetId === 'temple-main';
      }
      return targetId === activeTempleId;
    });
  }, [pastRecords, households, activeTempleId, temples]);

  // 法事予約カレンダー: 本寺・兼務寺院の情報がマージされたものがデフォルト（左上プルダウン固定）
  const activeMemorialServices = useMemo(() => {
    return memorialServices;
  }, [memorialServices]);

  // 寺院ToDo: 法事予約と連動（全寺院マージ表示・一意のIDによる重複排除）
  const activeTempleTodos = useMemo(() => {
    const seen = new Set<string>();
    return templeTodos.filter((t) => {
      if (!t.id || seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  }, [templeTodos]);

  const activeFamilyMembers = useMemo(() => {
    const activeHhIds = new Set(activeHouseholds.map((h) => h.id));
    return familyMembers.filter((m) => activeHhIds.has(m.householdId));
  }, [familyMembers, activeHouseholds]);

  const sortedHouseholdsForPrint = useMemo(() => {
    return sortHouseholds(activeHouseholds, householdSortKey, householdSortOrder, activeMasterOptions, pastRecords, activeTempleInfo?.bonSeason || '8月盆');
  }, [activeHouseholds, householdSortKey, householdSortOrder, activeMasterOptions, pastRecords, activeTempleInfo?.bonSeason]);

  // Modal open states
  const [isHouseholdModalOpen, setIsHouseholdModalOpen] = useState(false);
  const [editingHousehold, setEditingHousehold] = useState<Household | null>(null);
  const [isTempleModalOpen, setIsTempleModalOpen] = useState(false);
  const [templeModalInitialTab, setTempleModalInitialTab] = useState<'basic' | 'master' | 'priests'>('basic');
  const [isMasterModalOpen, setIsMasterModalOpen] = useState(false);
  const [isGoogleSheetsModalOpen, setIsGoogleSheetsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importModalTargetType, setImportModalTargetType] = useState<ImportTargetType>('household');

  // データ無し立ち上げ直後の初回寺院設定フロー中フラグ＆ダイアログ制御
  const [isFirstSetupAfterEmptyStartup, setIsFirstSetupAfterEmptyStartup] = useState(false);
  const isFirstSetupAfterEmptyStartupRef = useRef(false);
  const [showPostEmptyImportPrompt, setShowPostEmptyImportPrompt] = useState(false);

  const handleOpenTempleModal = (tab: 'basic' | 'master' | 'priests' = 'basic') => {
    setTempleModalInitialTab(tab);
    setIsTempleModalOpen(true);
  };

  const handleSelectPostEmptyImport = () => {
    setShowPostEmptyImportPrompt(false);
    isFirstSetupAfterEmptyStartupRef.current = false;
    setIsFirstSetupAfterEmptyStartup(false);
    setActiveTab('households');
    handleOpenImportModal('household');
  };

  const handleSelectPostEmptyManual = () => {
    setShowPostEmptyImportPrompt(false);
    isFirstSetupAfterEmptyStartupRef.current = false;
    setIsFirstSetupAfterEmptyStartup(false);
    setActiveTab('households');
  };

  // Kakocho tab deep-link navigation states
  const [kakochoInitialTab, setKakochoInitialTab] = useState<'all' | 'daily' | 'milestones'>('all');
  const [kakochoMilestoneSubMode, setKakochoMilestoneSubMode] = useState<'shipping' | 'yearly'>('shipping');
  const [kakochoTargetDate, setKakochoTargetDate] = useState<string | undefined>(undefined);
  const [kakochoNavKey, setKakochoNavKey] = useState<number>(0);

  const handleNavigateToYearlyMilestones = (targetDate?: string) => {
    const validDate = targetDate || new Date().toISOString().slice(0, 10).replace(/-/g, '/');
    setKakochoInitialTab('milestones');
    setKakochoMilestoneSubMode('yearly');
    setKakochoTargetDate(validDate);
    setKakochoNavKey((prev) => prev + 1);
    setActiveTab('kakocho');
  };

  // Google Sheets Disconnect Handler
  const handleDisconnectGoogle = () => {
    setSyncStatus('disconnected');
    setLastSyncTime(null);
    setSyncErrorMessage(null);
    safeStorage.removeItem('temple_google_sheet_info');
    safeStorage.removeItem('temple_google_sheet_last_sync');
    recordHistory('Googleシート連携を解除');
  };

  // ----------------------------------------------------
  // 起動画面（Startup Launcher） 4つの選択肢ハンドラー
  // ----------------------------------------------------
  // ① データ無しで立ち上げ（新規スタート）
  const handleStartWithEmpty = async () => {
    // 各立ち上げ時クリーンアップ：前回のキャッシュ、操作履歴、バックアップ、キューを完全消去
    await clearAllStartupCaches();
    clearHistory();
    setDeletedRecords([]);
    setBatchAccountingData(null);
    setDisasterEvents([]);

    setTemples(EMPTY_TEMPLES);
    setTempleInfo(EMPTY_TEMPLE_INFO);
    setMasterOptions(EMPTY_MASTER_OPTIONS);
    setTempleMasterOptionsMap({});
    setNoticeTemplates({ higan: '', niibon: '' });
    setHouseholds([]);
    setPastRecords([]);
    setMemorialServices([]);
    setTempleTodos([]);
    setTransactions([]);
    setFamilyMembers([]);
    setPriests([]);
    setActiveTempleId('temple-main');

    // ストレージも初期化
    syncStateRef.current = {
      templeInfo: EMPTY_TEMPLE_INFO,
      temples: EMPTY_TEMPLES,
      households: [],
      pastRecords: [],
      memorialServices: [],
      transactions: [],
      familyMembers: [],
      masterOptions: EMPTY_MASTER_OPTIONS,
      noticeTemplates: { higan: '', niibon: '' },
      templeTodos: [],
      templeMasterOptionsMap: {},
      priests: [],
      batchAccountingData: null,
      deletedRecords: [],
      disasterEvents: [],
    };

    saveJsonState('temple_profiles', EMPTY_TEMPLES);
    saveJsonState('temple_info', EMPTY_TEMPLE_INFO);
    saveJsonState('temple_master_options', EMPTY_MASTER_OPTIONS);
    saveJsonState('temple_master_options_map', {});
    saveJsonState('temple_households', []);
    saveJsonState('temple_past_records', []);
    saveJsonState('temple_memorial_services', []);
    saveJsonState('temple_todos', []);
    saveJsonState('temple_transactions', []);
    saveJsonState('temple_family_members', []);
    saveJsonState('temple_priests', []);
    saveNoticeTemplates({ higan: '', niibon: '' });
    saveDeletedRecordsLog([]);
    saveDisasterMemorialEvents([], false);

    setSyncStatus('disconnected');
    setLastSyncTime(null);
    setSyncErrorMessage(null);
    safeStorage.removeItem('temple_google_sheet_info');
    safeStorage.removeItem('temple_google_sheet_last_sync');

    setIsSharedMode(false);
    try {
      sessionStorage.removeItem('renge_is_shared_mode');
      sessionStorage.removeItem('renge_shared_sheet_id');
      safeStorage.removeItem('renge_shared_invite_sheet_id');
    } catch {}
    setSharedInviteSheetId(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('sheetId');
      window.history.replaceState(null, '', url.pathname);
    }

    setIsStartupLauncherOpen(false);
    isStartupLauncherOpenRef.current = false;
    recordHistory('データ無し（新規）で立ち上げ');

    // データ無しで立ち上げを行った場合、最初の画面は寺院情報設定の画面にする
    setActiveTab('households');
    setTempleModalInitialTab('basic');
    isFirstSetupAfterEmptyStartupRef.current = true;
    setIsFirstSetupAfterEmptyStartup(true);
    setIsTempleModalOpen(true);
  };

  // 共有データ接続モードから安全に初期状態（ブラウザ更新・初期ランチャー）へ復帰する処理
  const handleResetToInitialStartup = async () => {
    try {
      await clearAllStartupCaches();
      safeStorage.removeItem('temple_google_sheet_info');
      safeStorage.removeItem('temple_google_sheet_last_sync');
      safeStorage.removeItem('renge_shared_invite_sheet_id');
      sessionStorage.removeItem('renge_is_shared_mode');
      sessionStorage.removeItem('renge_shared_sheet_id');
    } catch {}
    setIsSharedMode(false);
    setSharedInviteSheetId(null);
    setSyncStatus('disconnected');
    setLastSyncTime(null);
    setIsGoogleSheetsModalOpen(false);

    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('sheetId');
      window.history.replaceState(null, '', url.pathname);
      window.location.href = url.pathname;
    }
  };

  // ② チュートリアルデータ（ダミーデータ）ありで立ち上げ
  const handleStartWithTutorial = async () => {
    // 各立ち上げ時クリーンアップ：前回の端末キャッシュ、操作履歴ログ、バックアップ、キューを完全消去
    await clearAllStartupCaches();
    clearHistory();
    setDeletedRecords([]);
    setBatchAccountingData(null);
    if (syncStateRef.current) {
      syncStateRef.current.deletedRecords = [];
      syncStateRef.current.batchAccountingData = null;
    }

    setIsSharedMode(false);
    try {
      sessionStorage.removeItem('renge_is_shared_mode');
      sessionStorage.removeItem('renge_shared_sheet_id');
      safeStorage.removeItem('renge_shared_invite_sheet_id');
    } catch {}
    setSharedInviteSheetId(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('sheetId');
      window.history.replaceState(null, '', url.pathname);
    }
    const formattedPast = INITIAL_PAST_RECORDS.map((r) => ({
      ...r,
      niibon: r.niibon && r.niibon.trim() !== '' ? r.niibon : calculateNiibonFromDeathDate(r.deathDate, INITIAL_TEMPLE_INFO.bonSeason || '8月盆'),
    }));
    const cleanTx = stripAutoCarryoverTransactions(INITIAL_TRANSACTIONS);

    setTemples(INITIAL_TEMPLES);
    setTempleInfo(INITIAL_TEMPLE_INFO);
    setMasterOptions(INITIAL_MASTER_OPTIONS);
    setTempleMasterOptionsMap({ 'temple-main': INITIAL_MASTER_OPTIONS });
    setNoticeTemplates(getSavedNoticeTemplates());
    setHouseholds(INITIAL_HOUSEHOLDS);
    setPastRecords(formattedPast);
    setMemorialServices(INITIAL_MEMORIAL_SERVICES);
    setTempleTodos(INITIAL_TEMPLE_TODOS);
    setTransactions(cleanTx);
    setFamilyMembers(INITIAL_FAMILY_MEMBERS);
    setPriests(INITIAL_PRIESTS);
    setDisasterEvents(DEFAULT_DISASTER_MEMORIAL_EVENTS);
    setActiveTempleId('temple-main');

    setSyncStatus('disconnected');
    setLastSyncTime(null);
    setSyncErrorMessage(null);
    safeStorage.removeItem('temple_google_sheet_info');
    safeStorage.removeItem('temple_google_sheet_last_sync');

    saveJsonState('temple_profiles', INITIAL_TEMPLES);
    saveJsonState('temple_info', INITIAL_TEMPLE_INFO);
    saveJsonState('temple_master_options', INITIAL_MASTER_OPTIONS);
    saveJsonState('temple_master_options_map', { 'temple-main': INITIAL_MASTER_OPTIONS });
    saveJsonState('temple_households', INITIAL_HOUSEHOLDS);
    saveJsonState('temple_past_records', formattedPast);
    saveJsonState('temple_memorial_services', INITIAL_MEMORIAL_SERVICES);
    saveJsonState('temple_todos', INITIAL_TEMPLE_TODOS);
    saveJsonState('temple_transactions', cleanTx);
    saveJsonState('temple_family_members', INITIAL_FAMILY_MEMBERS);
    saveJsonState('temple_priests', INITIAL_PRIESTS);
    saveDisasterMemorialEvents(DEFAULT_DISASTER_MEMORIAL_EVENTS, false);

    setIsStartupLauncherOpen(false);
    isStartupLauncherOpenRef.current = false;
    recordHistory('チュートリアルデータ（ダミーデータ）で立ち上げ');
  };

  // ③ PCからデータ読み込み（JSONバックアップ または Excel）
  const handleStartWithFile = async (file: File) => {
    setIsStartupLoading(true);
    setStartupLoadingMsg(`${file.name} を解析・読み込み中...`);
    try {
      // 各立ち上げ時クリーンアップ：前回の端末キャッシュ、操作履歴ログ、バックアップ等を完全消去
      await clearAllStartupCaches();
      clearHistory();
      setDeletedRecords([]);
      setBatchAccountingData(null);
      if (syncStateRef.current) {
        syncStateRef.current.deletedRecords = [];
        syncStateRef.current.batchAccountingData = null;
      }

      setSyncStatus('disconnected');
      setLastSyncTime(null);
      setSyncErrorMessage(null);
      safeStorage.removeItem('temple_google_sheet_info');
      safeStorage.removeItem('temple_google_sheet_last_sync');

      const fileName = file.name.toLowerCase();
      if (fileName.endsWith('.json')) {
        const text = await file.text();
        const parsed = JSON.parse(text);

        // AppSnapshot または 直接オブジェクト形式の解析
        const importedHouseholds = Array.isArray(parsed.households) ? parsed.households : [];
        assertNoDeletedHouseholdReuse(importedHouseholds);
        const importedPast = Array.isArray(parsed.pastRecords) ? parsed.pastRecords : [];
        const importedMemorial = Array.isArray(parsed.memorialServices) ? parsed.memorialServices : [];
        const importedTodos = Array.isArray(parsed.templeTodos) ? parsed.templeTodos : [];
        const importedTx = Array.isArray(parsed.transactions) ? parsed.transactions : [];
        const importedFam = Array.isArray(parsed.familyMembers) ? parsed.familyMembers : [];
        const importedTemples = Array.isArray(parsed.temples) && parsed.temples.length > 0 
          ? parsed.temples 
          : (parsed.templeInfo ? [parsed.templeInfo] : EMPTY_TEMPLES);
        const importedInfo = parsed.templeInfo || (importedTemples[0] ? importedTemples[0] : EMPTY_TEMPLE_INFO);
        const importedMaster = parsed.masterOptions || EMPTY_MASTER_OPTIONS;
        const importedMasterMap = parsed.templeMasterOptionsMap || {};
        const importedPriests = Array.isArray(parsed.priests) ? parsed.priests : [];
        const importedNotices = parsed.noticeTemplates || { higan: '', niibon: '' };

        const bonSeason = importedInfo.bonSeason || '8月盆';
        const formattedPast = importedPast.map((r: any) => ({
          ...r,
          niibon: r.niibon && r.niibon.trim() !== '' ? r.niibon : calculateNiibonFromDeathDate(r.deathDate, bonSeason),
        }));
        const cleanTx = stripAutoCarryoverTransactions(importedTx);

        setHouseholds(importedHouseholds);
        setPastRecords(formattedPast);
        setMemorialServices(importedMemorial);
        setTempleTodos(importedTodos);
        setTransactions(cleanTx);
        setFamilyMembers(importedFam);
        setTemples(importedTemples);
        setTempleInfo(importedInfo);
        setMasterOptions(importedMaster);
        setTempleMasterOptionsMap(importedMasterMap);
        setPriests(importedPriests);
        setNoticeTemplates(importedNotices);

        const defaultTempleId = importedTemples.find((t: any) => t.isMain)?.id || importedTemples[0]?.id || 'temple-main';
        setActiveTempleId(defaultTempleId);

        saveJsonState('temple_profiles', importedTemples);
        saveJsonState('temple_info', importedInfo);
        saveJsonState('temple_master_options', importedMaster);
        saveJsonState('temple_master_options_map', importedMasterMap);
        saveJsonState('temple_households', importedHouseholds);
        saveJsonState('temple_past_records', formattedPast);
        saveJsonState('temple_memorial_services', importedMemorial);
        saveJsonState('temple_todos', importedTodos);
        saveJsonState('temple_transactions', cleanTx);
        saveJsonState('temple_family_members', importedFam);
        saveJsonState('temple_priests', importedPriests);
        saveNoticeTemplates(importedNotices);

        if (parsed.deletedRecords && Array.isArray(parsed.deletedRecords) && parsed.deletedRecords.length > 0) {
          saveDeletedRecordsLog(parsed.deletedRecords);
          setDeletedRecords(parsed.deletedRecords);
          if (syncStateRef.current) syncStateRef.current.deletedRecords = parsed.deletedRecords;
        } else {
          saveDeletedRecordsLog([]);
          setDeletedRecords([]);
          if (syncStateRef.current) syncStateRef.current.deletedRecords = [];
        }

        setIsStartupLauncherOpen(false);
        isStartupLauncherOpenRef.current = false;
        recordHistory(`PCバックアップファイル（${file.name}）から立ち上げ`);
      } else if (fileName.endsWith('.xlsx') || fileName.endsWith('.xls')) {
        const defaultTemple = 'temple-main';
        const data = await importFromExcel(file, {
          targetTempleId: 'ALL',
          defaultTempleId: defaultTemple,
        });

        if (data.temples && data.temples.length > 0) {
          setTemples(data.temples);
          setTempleInfo(data.temples[0]);
        }
        assertNoDeletedHouseholdReuse(data.households || []);
        if (data.households) setHouseholds(data.households);
        if (data.pastRecords) setPastRecords(data.pastRecords);
        if (data.memorialServices) setMemorialServices(data.memorialServices);
        if (data.transactions) setTransactions(stripAutoCarryoverTransactions(data.transactions));
        if (data.masterOptions) setMasterOptions(data.masterOptions);
        if (data.templeTodos) setTempleTodos(data.templeTodos);
        if (data.priests) setPriests(data.priests);
        if (data.templeMasterOptionsMap) setTempleMasterOptionsMap(data.templeMasterOptionsMap);
        if (data.deletedRecords && Array.isArray(data.deletedRecords) && data.deletedRecords.length > 0) {
          saveDeletedRecordsLog(data.deletedRecords);
          setDeletedRecords(data.deletedRecords);
          if (syncStateRef.current) syncStateRef.current.deletedRecords = data.deletedRecords;
        } else {
          saveDeletedRecordsLog([]);
          setDeletedRecords([]);
          if (syncStateRef.current) syncStateRef.current.deletedRecords = [];
        }

        setIsStartupLauncherOpen(false);
        isStartupLauncherOpenRef.current = false;
        recordHistory(`Excelファイル（${file.name}）から立ち上げ`);
      } else {
        throw new Error('サポートされていないファイル形式です（Excelファイル .xlsx / .xls を選択してください）。');
      }

      setIsSharedMode(false);
      try {
        sessionStorage.removeItem('renge_is_shared_mode');
        sessionStorage.removeItem('renge_shared_sheet_id');
        safeStorage.removeItem('renge_shared_invite_sheet_id');
      } catch {}
      setSharedInviteSheetId(null);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('sheetId');
        window.history.replaceState(null, '', url.pathname);
      }
    } catch (err: any) {
      console.error('File load error:', err);
      throw new Error(`ファイルの読み込みに失敗しました: ${err.message || err}`);
    } finally {
      setIsStartupLoading(false);
    }
  };

  // ④ Googleシートとデータ連携（起動時連携）
  // ユーザー指示: アプリ起動時にGoogleシートとデータ連携で立ち上げる時は、
  // 端末側のキャッシュは操作履歴も含めてすべて消去して、Googleシートのデータを読み込む。
  // Googleシートに端末側のデータを書き込まない。
  const handleStartWithGoogleSheets = async () => {
    setIsStartupLoading(true);
    setStartupLoadingMsg('Googleアカウントでログイン中...');
    try {
      // 1. 各立ち上げ時クリーンアップ：前回の端末キャッシュ・操作履歴・バックアップを完全消去してから連携
      await clearAllStartupCaches();
      clearHistory();
      setDeletedRecords([]);
      if (syncStateRef.current) {
        syncStateRef.current.deletedRecords = [];
      }

      const res = await googleSignIn();
      if (!res) {
        return;
      }

      const isFromSharedInvite = !!sharedInviteSheetId;
      setIsSharedMode(isFromSharedInvite);
      if (isFromSharedInvite) {
        try {
          sessionStorage.setItem('renge_is_shared_mode', 'true');
          sessionStorage.setItem('renge_shared_sheet_id', sharedInviteSheetId);
        } catch {}
      } else {
        try {
          sessionStorage.removeItem('renge_is_shared_mode');
          sessionStorage.removeItem('renge_shared_sheet_id');
          safeStorage.removeItem('renge_shared_invite_sheet_id');
        } catch {}
        setSharedInviteSheetId(null);
      }

      setStartupLoadingMsg('Googleスプレッドシートを確認・接続中...');
      const savedInfo = safeStorage.getItem('temple_google_sheet_info');
      let preferredSheetId: string | undefined = sharedInviteSheetId || undefined;
      if (!preferredSheetId && savedInfo) {
        try {
          preferredSheetId = JSON.parse(savedInfo)?.id;
        } catch {}
      }

      const sheet = await findOrCreateSpreadsheet(res.accessToken, false, {
        preferredSheetId,
        strictSheetIdOnly: isFromSharedInvite,
        createIfNotFound: false,
        onProgress: (msg) => setStartupLoadingMsg(msg),
      });

      if (!sheet) {
        // ドライブに対象データが存在しないため、確認ダイアログを表示
        setStartupDriveEmptyToken(res.accessToken);
        setShowStartupDriveEmptyModal(true);
        setIsStartupLoading(false);
        return;
      }

      // Keep the previous device snapshot until every remote table has been read.
      setStartupLoadingMsg('Googleシートからデータを読み込み中...');
      // isCleanImport: true を渡してGoogleシートからデータを読込（端末データ書き込みなし）
      await syncWithGoogleDrive(res.accessToken, sheet.id, true /* isCleanImport */);

      // 操作履歴（Undo/Redoスタック）を空にして新規同期状態を維持
      clearHistory();

      setIsStartupLauncherOpen(false);
      isStartupLauncherOpenRef.current = false;
      setIsInitialLoaded(true);
    } catch (err: any) {
      if (
        err?.code === 'auth/popup-closed-by-user' ||
        err?.code === 'auth/cancelled-popup-request' ||
        err?.message?.includes('closed-by-user') ||
        err?.message?.includes('キャンセル')
      ) {
        // ユーザーによるキャンセルなのでエラーログは出力せず静かに終了
        return;
      }
      if (
        err?.code === 'auth/popup-blocked' ||
        err?.message?.includes('popup-blocked')
      ) {
        const customErr: any = new Error(
          'ブラウザのポップアップがブロックされました（auth/popup-blocked）。メールアプリやLINE内ではなく、SafariまたはChrome等の通常ブラウザで開き直すか、ブラウザ設定の「ポップアップブロック」を解除してください。'
        );
        customErr.code = 'auth/popup-blocked';
        throw customErr;
      }
      console.error('Google sign in / sync error from startup launcher:', err);
      throw new Error(`Googleシートとの連携に失敗しました: ${err?.message || err}`);
    } finally {
      setIsStartupLoading(false);
    }
  };

  // 起動時にGoogleドライブに対象ファイルがない場合、新たにデータ無しのGoogleシートを作成して立ち上げる
  const handleConfirmStartupCreateEmpty = async () => {
    const token = startupDriveEmptyToken;
    if (!token) return;
    setIsStartupDriveEmptyCreating(true);
    setIsStartupLoading(true);
    setStartupLoadingMsg('データ無しのGoogleシートを作成中...');
    try {
      // 1. 各立ち上げ時クリーンアップ
      await clearAllStartupCaches();
      clearHistory();
      setDeletedRecords([]);
      if (syncStateRef.current) {
        syncStateRef.current.deletedRecords = [];
      }

      // 2. 新しいGoogleシートを作成し、全シートタブのヘッダーと基本設定を初期化
      const newSheet = await createAndInitializeEmptySpreadsheet(token, (msg) => setStartupLoadingMsg(msg));
      safeStorage.setItem('temple_google_sheet_info', JSON.stringify(newSheet));

      // 3. 端末データを空データで初期化
      setTemples(EMPTY_TEMPLES);
      setTempleInfo(EMPTY_TEMPLE_INFO);
      setHouseholds([]);
      setPastRecords([]);
      setMemorialServices([]);
      setTempleTodos([]);
      setTransactions([]);
      setFamilyMembers([]);
      setPriests([]);
      setMasterOptions(EMPTY_MASTER_OPTIONS);
      setTempleMasterOptionsMap({});
      setNoticeTemplates({ higan: '', niibon: '' });
      setActiveTempleId('temple-main');

      syncStateRef.current = {
        templeInfo: EMPTY_TEMPLE_INFO,
        temples: EMPTY_TEMPLES,
        households: [],
        pastRecords: [],
        memorialServices: [],
        transactions: [],
        familyMembers: [],
        masterOptions: EMPTY_MASTER_OPTIONS,
        noticeTemplates: { higan: '', niibon: '' },
        templeTodos: [],
        templeMasterOptionsMap: {},
        priests: [],
        batchAccountingData: null,
        deletedRecords: [],
        disasterEvents: [],
      };

      saveJsonState('temple_profiles', EMPTY_TEMPLES);
      saveJsonState('temple_info', EMPTY_TEMPLE_INFO);
      saveJsonState('temple_master_options', EMPTY_MASTER_OPTIONS);
      saveJsonState('temple_master_options_map', {});
      saveJsonState('temple_households', []);
      saveJsonState('temple_past_records', []);
      saveJsonState('temple_memorial_services', []);
      saveJsonState('temple_todos', []);
      saveJsonState('temple_transactions', []);
      saveJsonState('temple_family_members', []);
      saveJsonState('temple_priests', []);
      saveNoticeTemplates({ higan: '', niibon: '' });
      saveDeletedRecordsLog([]);
      saveDisasterMemorialEvents([], false);

      setStartupLoadingMsg('Googleシートから初期設定を接続中...');
      // 4. 初期化したGoogleシートからデータを読込
      await syncWithGoogleDrive(token, newSheet.id, true /* isCleanImport */);
      clearHistory();

      setShowStartupDriveEmptyModal(false);
      setStartupDriveEmptyToken(null);
      setIsStartupLauncherOpen(false);
      isStartupLauncherOpenRef.current = false;
      setIsInitialLoaded(true);

      // データ無し新規立ち上げのため、寺院情報設定モーダルを開く
      setActiveTab('households');
      setTempleModalInitialTab('basic');
      isFirstSetupAfterEmptyStartupRef.current = true;
      setIsFirstSetupAfterEmptyStartup(true);
      setIsTempleModalOpen(true);
    } catch (err: any) {
      console.error('Failed to create empty spreadsheet on startup:', err);
      alert(`Googleシートの新規作成に失敗しました: ${err?.message || err}`);
    } finally {
      setIsStartupDriveEmptyCreating(false);
      setIsStartupLoading(false);
    }
  };

  const handleCloseStartupDriveEmptyModal = () => {
    setShowStartupDriveEmptyModal(false);
    setStartupDriveEmptyToken(null);
    setIsStartupLoading(false);
  };

  // Sync to safe storage & IndexedDB
  useEffect(() => {
    saveJsonState('temple_info', templeInfo);
  }, [templeInfo]);

  useEffect(() => {
    saveJsonState('temple_profiles', temples);
  }, [temples]);

  useEffect(() => {
    safeStorage.setItem('active_temple_id', activeTempleId);
  }, [activeTempleId]);

  useEffect(() => {
    saveJsonState('temple_master_options', masterOptions);
  }, [masterOptions]);

  useEffect(() => {
    saveJsonState('temple_master_options_map', templeMasterOptionsMap);
  }, [templeMasterOptionsMap]);

  useEffect(() => {
    saveJsonState('temple_households', households);
  }, [households]);

  useEffect(() => {
    saveJsonState('temple_past_records', pastRecords);
  }, [pastRecords]);

  useEffect(() => {
    saveJsonState('temple_memorial_services', memorialServices);
  }, [memorialServices]);

  useEffect(() => {
    saveJsonState('temple_todos', templeTodos);
  }, [templeTodos]);

  useEffect(() => {
    saveJsonState('temple_transactions', transactions);
  }, [transactions]);

  useEffect(() => {
    saveJsonState('temple_family_members', familyMembers);
  }, [familyMembers]);

  useEffect(() => {
    saveNoticeTemplates(noticeTemplates);
  }, [noticeTemplates]);

  const pendingCleanImportRef = useRef(false);
  const isSyncInProgressRef = useRef(false);
  const activeSyncPromiseRef = useRef<Promise<any> | null>(null);
  const lastSyncedSignatureRef = useRef<string>('');

  // Continuously maintain an automatic safety backup snapshot whenever valid records exist
  useEffect(() => {
    if (pendingCleanImportRef.current) return;
    const totalLocalCount = households.length + pastRecords.length + memorialServices.length + templeTodos.length + transactions.length;
    if (totalLocalCount > 0) {
      const snapshot = {
        households,
        pastRecords,
        memorialServices,
        templeTodos,
        transactions,
        familyMembers,
        temples,
        templeInfo,
        masterOptions,
        templeMasterOptionsMap,
        disasterEvents,
        savedAt: new Date().toISOString(),
        recordCount: totalLocalCount,
      };
      saveJsonState('temple_safety_snapshot', snapshot);
    }
  }, [households, pastRecords, memorialServices, templeTodos, transactions, familyMembers, temples, templeInfo, masterOptions, templeMasterOptionsMap, disasterEvents]);

  // Helper to safely merge local state with Google Drive spreadsheet data based on newest creation / modification timestamps
  const applyRemoteSheetsData = useCallback((remoteData: SheetsImportResult, forceCleanImport?: boolean): MergedDatasetResult => {
    const isClean = forceCleanImport || pendingCleanImportRef.current;
    if (isClean) {
      pendingCleanImportRef.current = false;
    }
    const remoteTotal = remoteData.totalRecordsCount;
    
    // 現在のローカルデータを State, ref, storage から最も完全な形で収集
    const currentHouseholds = (households && households.length > 0) ? households : (syncStateRef.current.households || []);
    const currentPastRecords = (pastRecords && pastRecords.length > 0) ? pastRecords : (syncStateRef.current.pastRecords || []);
    const currentMemorials = (memorialServices && memorialServices.length > 0) ? memorialServices : (syncStateRef.current.memorialServices || []);
    const currentTodos = (templeTodos && templeTodos.length > 0) ? templeTodos : (syncStateRef.current.templeTodos || []);
    const currentTransactions = (transactions && transactions.length > 0) ? transactions : (syncStateRef.current.transactions || []);
    const currentFamily = (familyMembers && familyMembers.length > 0) ? familyMembers : (syncStateRef.current.familyMembers || []);

    const currentLocalCount = currentHouseholds.length + currentPastRecords.length + currentMemorials.length + currentTodos.length + currentTransactions.length;

    // ★ データ損失防止ガード: リモートが0件でローカルに既存データがある場合（初期化モードでない時のみ）、空配列での一括上書き消去を絶対に行わない
    if (!isClean && remoteTotal === 0 && currentLocalCount > 0) {
      console.warn('Google Sheets import returned 0 records while local dataset has records. Wiping prevented to protect user data.');
      return {
        households: currentHouseholds,
        familyMembers: currentFamily,
        pastRecords: currentPastRecords,
        memorialServices: currentMemorials,
        templeTodos: currentTodos,
        transactions: currentTransactions,
        temples,
        templeInfo,
        masterOptions,
        templeMasterOptionsMap,
        noticeTemplates,
        stats: {
          householdsUpdated: 0,
          householdsAdded: 0,
          householdsLocalKept: currentHouseholds.length,
          pastRecordsUpdated: 0,
          pastRecordsAdded: 0,
          pastRecordsLocalKept: currentPastRecords.length,
          memorialsUpdated: 0,
          memorialsAdded: 0,
          memorialsLocalKept: currentMemorials.length,
          todosUpdated: 0,
          todosAdded: 0,
          todosLocalKept: currentTodos.length,
          transactionsUpdated: 0,
          transactionsAdded: 0,
          transactionsLocalKept: currentTransactions.length,
          familyMembersUpdated: 0,
          familyMembersAdded: 0,
          totalUpdatedFromRemote: 0,
          totalAddedFromRemote: 0,
          totalLocalKeptNewer: currentLocalCount,
          totalLocalNewer: currentLocalCount,
          totalLocalAdded: currentLocalCount,
          localNewLogsCount: 0,
          hasLocalChanges: true,
        },
        summaryMessage: 'ローカルデータを保持しました。',
        hasLocalChanges: true,
      };
    }

    isImportingRef.current = true;

    // 保存前バックアップスナップショット作成（完全初期化モード時はスキップ）
    if (!isClean && currentLocalCount > 0) {
      const backupSnapshot = {
        households: currentHouseholds,
        pastRecords: currentPastRecords,
        memorialServices: currentMemorials,
        templeTodos: currentTodos,
        transactions: currentTransactions,
        familyMembers: currentFamily,
        temples,
        templeInfo,
        masterOptions,
        templeMasterOptionsMap,
        savedAt: new Date().toISOString(),
        recordCount: currentLocalCount,
      };
      saveJsonState('temple_backup_before_sync', backupSnapshot);
    }

    // 照会・競合解消: 完全初期化モードなら空のローカル状態を基準にし、スプレッドシートデータを100%取り込む
    if (isClean) {
      clearDeletedRecordsLog();
    }

    const currentLocalState = isClean
      ? {
          templeInfo: EMPTY_TEMPLE_INFO,
          temples: [],
          households: [],
          pastRecords: [],
          memorialServices: [],
          templeTodos: [],
          transactions: [],
          familyMembers: [],
          masterOptions: EMPTY_MASTER_OPTIONS,
          templeMasterOptionsMap: {},
          noticeTemplates: { higan: '', niibon: '' },
          priests: [],
          deletedRecords: [],
          disasterEvents: [],
        }
      : {
          templeInfo: syncStateRef.current.templeInfo || templeInfo,
          temples: (syncStateRef.current.temples && syncStateRef.current.temples.length > 0) ? syncStateRef.current.temples : temples,
          households: currentHouseholds,
          pastRecords: currentPastRecords,
          memorialServices: currentMemorials,
          templeTodos: currentTodos,
          transactions: currentTransactions,
          familyMembers: currentFamily,
          masterOptions: syncStateRef.current.masterOptions || masterOptions,
          templeMasterOptionsMap: syncStateRef.current.templeMasterOptionsMap || templeMasterOptionsMap,
          noticeTemplates: syncStateRef.current.noticeTemplates || noticeTemplates,
          priests: syncStateRef.current.priests || priests,
          disasterEvents: syncStateRef.current.disasterEvents || disasterEvents || getSavedDisasterMemorialEvents(),
        };

    const mergeResult: MergedDatasetResult = isClean ? {
      ...remoteData, templeInfo: remoteData.templeInfo || EMPTY_TEMPLE_INFO, templeTodos: remoteData.templeTodos || [],
      familyMembers: remoteData.familyMembers || [],
      stats: {} as MergedDatasetResult['stats'], summaryMessage: 'Googleシートのデータを反映しました。', hasLocalChanges: false,
    } : mergeDatasetsWithAuditPriority(currentLocalState, remoteData);
    if (isClean) {
      Object.assign(mergeResult, {
        households: remoteData.households, familyMembers: remoteData.familyMembers || [],
        pastRecords: remoteData.pastRecords, memorialServices: remoteData.memorialServices,
        transactions: remoteData.transactions, templeTodos: remoteData.templeTodos || [],
        priests: remoteData.priests || [], deletedRecords: remoteData.deletedRecords || [],
        disasterEvents: remoteData.disasterEvents || [], templeMasterOptionsMap: remoteData.templeMasterOptionsMap || {},
        noticeTemplates: remoteData.noticeTemplates || { higan: '', niibon: '' },
      });
      syncStateRef.current.batchAccountingData = remoteData.batchAccountingData || null;
    }
    syncStateRef.current.noticeTemplates = mergeResult.noticeTemplates || { higan: '', niibon: '' };

    // Synchronously update syncStateRef to prevent race conditions during immediate export
    syncStateRef.current.households = mergeResult.households;
    syncStateRef.current.pastRecords = mergeResult.pastRecords;
    syncStateRef.current.memorialServices = mergeResult.memorialServices;
    syncStateRef.current.templeTodos = mergeResult.templeTodos;
    syncStateRef.current.transactions = mergeResult.transactions;
    syncStateRef.current.familyMembers = mergeResult.familyMembers;
    if (mergeResult.temples && mergeResult.temples.length > 0) syncStateRef.current.temples = mergeResult.temples;
    if (mergeResult.templeInfo) syncStateRef.current.templeInfo = mergeResult.templeInfo;
    if (mergeResult.masterOptions) syncStateRef.current.masterOptions = mergeResult.masterOptions;
    if (mergeResult.templeMasterOptionsMap) syncStateRef.current.templeMasterOptionsMap = mergeResult.templeMasterOptionsMap;
    if (mergeResult.priests) syncStateRef.current.priests = mergeResult.priests;
    if (mergeResult.deletedRecords) syncStateRef.current.deletedRecords = mergeResult.deletedRecords;
    if (mergeResult.disasterEvents) syncStateRef.current.disasterEvents = mergeResult.disasterEvents;

    // Keep synchronous readers current; the state effects persist each dataset once.
    // 1. Households
    setHouseholds(mergeResult.households);
    cacheJsonState('temple_households', mergeResult.households);
    
    // 2. Family Members
    setFamilyMembers(mergeResult.familyMembers);
    cacheJsonState('temple_family_members', mergeResult.familyMembers);

    // 3. Past Records
    setPastRecords(mergeResult.pastRecords);
    cacheJsonState('temple_past_records', mergeResult.pastRecords);

    // 4. Memorial Services
    setMemorialServices(mergeResult.memorialServices);
    cacheJsonState('temple_memorial_services', mergeResult.memorialServices);

    // 5. Todos
    setTempleTodos(mergeResult.templeTodos);
    cacheJsonState('temple_todos', mergeResult.templeTodos);

    // 6. Transactions
    setTransactions(mergeResult.transactions);
    cacheJsonState('temple_transactions', mergeResult.transactions);

    // 7. Temples & Temple Info
    if (mergeResult.temples && mergeResult.temples.length > 0) {
      setTemples(mergeResult.temples);
      saveJsonState('temple_profiles_list', mergeResult.temples);
      saveJsonState('temple_profiles', mergeResult.temples);
      setTempleInfo(mergeResult.templeInfo);
      saveJsonState('temple_info', mergeResult.templeInfo);
    } else if (mergeResult.templeInfo) {
      setTempleInfo(mergeResult.templeInfo);
      saveJsonState('temple_info', mergeResult.templeInfo);
    }

    // 8. Master Options
    if (mergeResult.masterOptions) {
      setMasterOptions(mergeResult.masterOptions);
      saveJsonState('temple_master_options', mergeResult.masterOptions);
    }

    // 9. Temple Master Options Map
    if (mergeResult.templeMasterOptionsMap) {
      setTempleMasterOptionsMap(mergeResult.templeMasterOptionsMap);
      saveJsonState('temple_master_options_map', mergeResult.templeMasterOptionsMap);
    } else {
      setTempleMasterOptionsMap({});
      saveJsonState('temple_master_options_map', {});
    }

    // 10. Notice Templates
    if (isClean && remoteData.batchAccountingConfig !== undefined) applyImportedBatchAccountingConfig(remoteData.batchAccountingConfig);
    if (mergeResult.noticeTemplates) {
      setNoticeTemplates(mergeResult.noticeTemplates);
      saveNoticeTemplates(mergeResult.noticeTemplates);
    }
    // Save the full list last: the legacy helper updates every higan/niibon item.
    if (isClean && remoteData.allNoticeTemplates) saveAllNoticeTemplates(remoteData.allNoticeTemplates);

    // 11. Priests
    if (mergeResult.priests) {
      setPriests(mergeResult.priests);
      saveJsonState('temple_priests', mergeResult.priests);
    }

    // 12. Batch Accounting Data (Respect local cleared state / recent terminal operations)
    if (isClean) {
      if (remoteData.batchAccountingData) {
        saveBatchAccountingData(remoteData.batchAccountingData);
        setBatchAccountingData(remoteData.batchAccountingData);
      } else {
        clearBatchAccountingData();
        setBatchAccountingData(null);
      }
    } else if (remoteData.batchAccountingData) {
      const localBatch = syncStateRef.current.batchAccountingData || getSavedBatchAccountingData();
      const localSavedAt = localBatch?.lastSavedAt || '';
      const remoteSavedAt = remoteData.batchAccountingData.lastSavedAt || '';
      // Only overwrite if remote is newer and has entries
      if (remoteSavedAt > localSavedAt && remoteData.batchAccountingData.entries && Object.keys(remoteData.batchAccountingData.entries).length > 0) {
        saveBatchAccountingData(remoteData.batchAccountingData);
        setBatchAccountingData(remoteData.batchAccountingData);
      }
    }

    // 13. Operation / Deletion Logs (Direct from remote if clean, or bidirectional merge)
    if (remoteData.deletedRecords && remoteData.deletedRecords.length > 0) {
      const mergedLogs = isClean
        ? remoteData.deletedRecords
        : mergeDeletedRecordsLogs(loadDeletedRecordsLog(), remoteData.deletedRecords);
      saveDeletedRecordsLog(mergedLogs);
      const persistedLogs = loadDeletedRecordsLog();
      setDeletedRecords(persistedLogs);
      syncStateRef.current.deletedRecords = persistedLogs;
    } else if (isClean) {
      clearDeletedRecordsLog();
      setDeletedRecords([]);
      syncStateRef.current.deletedRecords = [];
    }

    // 14. Disaster & War Memorial Events
    if (mergeResult.disasterEvents) {
      setDisasterEvents(mergeResult.disasterEvents);
      saveDisasterMemorialEvents(mergeResult.disasterEvents, false);
      syncStateRef.current.disasterEvents = mergeResult.disasterEvents;
    } else if (isClean) {
      const cleanEvents = remoteData.disasterEvents || [];
      setDisasterEvents(cleanEvents);
      saveDisasterMemorialEvents(cleanEvents, false);
      syncStateRef.current.disasterEvents = cleanEvents;
    }

    if (isClean) {
      const mainTemple = (mergeResult.temples && mergeResult.temples.find((t) => t.isMain)) || mergeResult.temples?.[0];
      if (mainTemple?.id) {
        // Read the latest tab selection, including switches made during download.
        setActiveTempleId(current => current === 'ALL' || mergeResult.temples?.some(t => t.id === current)
          ? current : mainTemple.id);
      }
    }

    // Set a safety timeout to release importing flag so subsequent user edits sync properly
    setTimeout(() => {
      isImportingRef.current = false;
    }, 2000);

    return mergeResult;
  }, [households, pastRecords, memorialServices, templeTodos, transactions, familyMembers, temples, templeInfo, masterOptions, templeMasterOptionsMap, noticeTemplates, priests, deletedRecords, disasterEvents]);

  const writeSafetyRef = useRef(new SheetsWriteSafety());
  const [mergeSaving, setMergeSaving] = useState(false);
  const [mergeProgress, setMergeProgress] = useState('');
  const dataLinkOpenRef = useRef(isGoogleSheetsModalOpen);
  dataLinkOpenRef.current = isGoogleSheetsModalOpen;
  const isImportingRef = useRef(false);
  const syncStateRef = useRef({
    templeInfo,
    temples,
    households,
    pastRecords,
    memorialServices,
    transactions,
    familyMembers,
    masterOptions,
    noticeTemplates,
    templeTodos,
    templeMasterOptionsMap,
    priests,
    batchAccountingData,
    deletedRecords,
    disasterEvents,
  });

  useEffect(() => {
    syncStateRef.current = {
      templeInfo,
      temples,
      households,
      pastRecords,
      memorialServices,
      transactions,
      familyMembers,
      masterOptions,
      noticeTemplates,
      templeTodos,
      templeMasterOptionsMap,
      priests,
      batchAccountingData,
      deletedRecords,
      disasterEvents,
    };
  }, [templeInfo, temples, households, pastRecords, memorialServices, transactions, familyMembers, masterOptions, noticeTemplates, templeTodos, templeMasterOptionsMap, priests, batchAccountingData, deletedRecords, disasterEvents]);

  const applyRemoteSheetsDataRef = useRef(applyRemoteSheetsData);
  useEffect(() => {
    applyRemoteSheetsDataRef.current = applyRemoteSheetsData;
  }, [applyRemoteSheetsData]);

  // A failed or incomplete read locks every ordinary write path until a full pull succeeds.
  const safeExportWithAutoRecovery = async (token: string, currentSheetId: string, exportFn: (id: string) => Promise<void>) => {
    writeSafetyRef.current.assertCanWrite(currentSheetId);
    try {
      await exportFn(currentSheetId);
      return { id: currentSheetId, url: 'https://docs.google.com/spreadsheets/d/' + currentSheetId };
    } catch (error) { writeSafetyRef.current.block(); throw error; }
  };

  const safeImportWithAutoRecovery = async (token: string, currentSheetId: string, discardPendingLocalChanges = false, startupReset = false) => {
    writeSafetyRef.current.block();
    const oldRows = await captureRowReadBaseline(currentSheetId);
    const localBefore = JSON.stringify(getSheetsPayload(syncStateRef.current));
    const auditBefore = getLocalAuditRevision();
    const data = await importFromSheets(token, currentSheetId, { requireCompleteSchema: true, readOnly: true, discardPendingLocalChanges, startupReset, allowUncertainComparison: true });
    if (!discardPendingLocalChanges && !startupReset && (auditBefore !== getLocalAuditRevision() || localBefore !== JSON.stringify(getSheetsPayload(syncStateRef.current))))
      await restoreRowReadBaseline(currentSheetId, oldRows);
    return { data, sheet: { id: currentSheetId, url: 'https://docs.google.com/spreadsheets/d/' + currentSheetId } };
  };

  // Ordinary synchronization flushes local row operations or pulls a clean snapshot.
  // Only destructive maintenance may stop other terminals.
  const syncWithGoogleDrive = useCallback(async (token: string, explicitSheetId?: string, isCleanImport?: boolean, isSilent?: boolean, discardPendingLocalChanges = false, forceReview = false) => {
    if (isSyncInProgressRef.current || isCleanWritingRef.current) throw new Error('別の保存・読み込み処理が実行中です。');
    const launcherRead = isCleanImport === true && isStartupLauncherOpenRef.current;
    let auditRevisionBefore = getLocalAuditRevision();
    let before = JSON.stringify(getSheetsPayload({ ...syncStateRef.current, deletedRecords: loadDeletedRecordsLog() }));
    isSyncInProgressRef.current = true;
    isImportingRef.current = true;
    writeSafetyRef.current.block();
    setSyncStatus('syncing');
    try {
      const sheetId = explicitSheetId || JSON.parse(safeStorage.getItem('temple_google_sheet_info') || '{}').id;
      setSyncErrorMessage(null);
      if (!sheetId) throw new Error('接続先のGoogleシートを指定してください。');
      if (!isCleanImport && !discardPendingLocalChanges) {
        const receipts = receiptOperations(await currentPageAudit(), syncStateRef.current.transactions || []);
        if (receipts.length) {
          setMergeProgress(`${receipts.length}件の会計を保存しています`);
          await appendAccountingReceipts(token, sheetId, receipts, syncStateRef.current.temples || []);
          await acknowledgeReceiptOperations(sheetId, receipts);
          const confirmed = await readMergeBaseline(sheetId);
          if (confirmed) {
            lastSyncedSignatureRef.current = computePayloadSignature(confirmed.local);
            writeSafetyRef.current.accept(sheetId, JSON.stringify(confirmed.local));
          }
          const time = new Date().toLocaleTimeString('ja-JP', {hour:'2-digit',minute:'2-digit'});
          setLastSyncTime(time);
          safeStorage.setItem('temple_google_sheet_last_sync',time);
          setSyncStatus('synced');
          setSyncErrorMessage(null);
          // Remote refresh is a separate poll. Never pull/merge the workbook in
          // the receipt delivery transaction, including an explicit reconnect.
          return;
        }
      }
      // Ordinary reconnect delivers local operations before pulling. It never
      // escalates unrelated edits into a workbook merge or peer maintenance.
      if (!isCleanImport && !discardPendingLocalChanges) {
        let base = await readMergeBaseline(sheetId);
        const local = getSheetsPayload({...syncStateRef.current, deletedRecords:loadDeletedRecordsLog()});
        const audit = await currentPageAudit();
        if (!base) {
          base = { version: 1, sheetId, local, remote: local };
          await acknowledgeSheets(sheetId, local, local);
        }
        const dirty = stableMergeValue(withoutSharedHistory(base.local)) !== stableMergeValue(withoutSharedHistory(local));
        if (dirty || audit.length) {
          setMergeProgress('端末の変更を保存しています');
          await exportToSheets(token,sheetId,local.templeInfo,local.households,local.pastRecords,
            local.memorialServices,local.transactions,local.masterOptions,local.noticeTemplates,
            local.templeTodos,local.temples,{...local,deletedRecords:audit,targetTempleId:'ALL',onlyChangedTables:true,targetTablesOnly:directorySaveTables(base?.local,local)});
          await acknowledgeSheets(sheetId,local,local);
          lastSyncedSignatureRef.current=computePayloadSignature(local);
          writeSafetyRef.current.accept(sheetId,JSON.stringify(local));
          const time=new Date().toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'});
          setLastSyncTime(time);safeStorage.setItem('temple_google_sheet_last_sync',time);
          setSyncStatus('synced');setSyncErrorMessage(null);
          return {success:true,count:0};
        }
      }
      const { data: remoteData, sheet } = await safeImportWithAutoRecovery(token, sheetId, isCleanImport === true && discardPendingLocalChanges, launcherRead);
      if (!isCleanImport && changedDuringImport(before,JSON.stringify(getSheetsPayload({...syncStateRef.current,deletedRecords:loadDeletedRecordsLog()})),true,auditRevisionBefore,getLocalAuditRevision())) {
        // A user edited during the download. Leave their screen untouched and
        // let the next autosave deliver that operation, without a merge dialog.
        writeSafetyRef.current.accept(sheetId,before);
        setSyncStatus('synced');setSyncErrorMessage(null);
        return {success:true,count:0};
      }
      const now = JSON.stringify(getSheetsPayload({ ...syncStateRef.current, deletedRecords: loadDeletedRecordsLog() }));
      if (changedDuringImport(before, now, true, auditRevisionBefore, getLocalAuditRevision(), launcherRead && isStartupLauncherOpenRef.current)) throw new Error('読み込み中に端末のデータが変更されました。変更を保護するため読み込みを中止しました。');
      setMergeProgress('端末の表示と同期基準を更新しています');
      applyRemoteSheetsDataRef.current(remoteData, true);
      setHouseholdReviews([]);
      saveJsonState('temple_google_sheet_info', sheet);
      const accepted = getSheetsPayload(syncStateRef.current);
      await acknowledgeSheets(sheetId, accepted, getSheetsPayload(remoteData));
      lastSyncedSignatureRef.current = computePayloadSignature(accepted);
      writeSafetyRef.current.accept(sheetId, JSON.stringify(accepted));
      const time = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
      setLastSyncTime(time);
      safeStorage.setItem('temple_google_sheet_last_sync', time);
      setSyncStatus('synced');
      setSyncErrorMessage(null);
      setIsInitialLoaded(true);
      setSyncCompletion({ count: remoteData.totalRecordsCount, at: Date.now() });
      return { success: true, count: remoteData.totalRecordsCount };
    } catch (error: any) {
      writeSafetyRef.current.block();
      setSyncStatus('error');
      if (isAuthError(error)) {
        clearCachedAccessToken();
        setSyncStatus('error');
        setSyncErrorMessage('Googleとの接続の有効期限が切れました。データ連携から再ログインしてください。端末の編集は保持しています。');
      } else setSyncErrorMessage(error.message || '完全な読み込みができなかったため、書き込みを停止しています。');
      throw error;
    } finally {
      isSyncInProgressRef.current = false;
      isImportingRef.current = false;
    }
  }, []);

  // Clean write local terminal data into Google Sheets (deleting existing file, creating brand new spreadsheet, and writing local data)
  const cleanWriteToGoogleSheets = useCallback(async (token: string, explicitSheetId?: string) => {
    if (isSyncInProgressRef.current || isCleanWritingRef.current || isImportingRef.current) throw new Error('別の同期処理が実行中です。');
    // This handler is reached only through the explicit initialization confirmation.
    // Recovery from Excel must work even when the old sheet cannot be read.
    // Keep ordinary saves blocked until this separate operation fully succeeds.
    writeSafetyRef.current.block();
    isCleanWritingRef.current = true;
    isImportingRef.current = true; // prevent auto-sync debounce trigger
    setSyncStatus('syncing');
    try {
      // 1. Delete existing spreadsheet file(s) named 「寺院管理・檀家過去帳データ」 in Google Drive
      const savedSheet = loadJsonState<{ id: string; url: string }>('temple_google_sheet_info', null);
      const targetFileIdToDelete = explicitSheetId || savedSheet?.id;
      await deleteAllExistingSpreadsheetsByName(token, SPREADSHEET_NAME, targetFileIdToDelete);

      // 2. Create a brand new Google Spreadsheet file
      const newSheet = await createNewSpreadsheet(token, SPREADSHEET_NAME);
      saveJsonState('temple_google_sheet_info', newSheet);

      // Snapshot the exact current local state
      const state = { ...syncStateRef.current };
      const localCount = state.households.length + state.pastRecords.length + state.memorialServices.length + state.templeTodos.length + state.transactions.length;

      // 3. Clear any delete logs / tombstones so clean slate is preserved
      saveDeletedRecordsLog([]);

      // 4. Clear cached safety snapshots that might resurrect old data
      safeStorage.removeItem('temple_safety_snapshot');
      safeStorage.removeItem('temple_backup_before_sync');

      // 5. Write current terminal data from scratch into the newly created spreadsheet
      await exportToSheets(
        token,
        newSheet.id,
        state.templeInfo,
        state.households,
        state.pastRecords,
        state.memorialServices,
        state.transactions,
        state.masterOptions,
        state.noticeTemplates,
        state.templeTodos,
        state.temples,
        {
          targetTempleId: 'ALL',
          templeMasterOptionsMap: state.templeMasterOptionsMap,
          priests: state.priests,
          deletedRecords: [],
          batchAccountingData: state.batchAccountingData || getSavedBatchAccountingData() || undefined,
          disasterEvents: state.disasterEvents || disasterEvents || getSavedDisasterMemorialEvents(),
        }
      );

      const nowTime = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
      setLastSyncTime(nowTime);
      safeStorage.setItem('temple_google_sheet_last_sync', nowTime);
      lastSyncedSignatureRef.current = computePayloadSignature({
        templeInfo: state.templeInfo,
        households: state.households,
        pastRecords: state.pastRecords,
        memorialServices: state.memorialServices,
        transactions: state.transactions,
        masterOptions: state.masterOptions,
        noticeTemplates: state.noticeTemplates,
        templeTodos: state.templeTodos,
        temples: state.temples,
        templeMasterOptionsMap: state.templeMasterOptionsMap,
        priests: state.priests,
        batchAccountingData: state.batchAccountingData,
        deletedRecords: [],
        disasterEvents: state.disasterEvents || disasterEvents,
      });
      const initialized = getSheetsPayload({ ...state, deletedRecords: [] });
      await acknowledgeSheets(newSheet.id, initialized, initialized);
      setDeletedRecords([]);
      syncStateRef.current.deletedRecords = [];
      writeSafetyRef.current.accept(newSheet.id, JSON.stringify(initialized));
      setSyncStatus('synced');
      setSyncErrorMessage(null);
      return { success: true, count: localCount, sheetInfo: newSheet };
    } catch (err: any) {
      writeSafetyRef.current.block();
      console.error('Google Sheets clean write failed:', err);
      setSyncStatus('error');
      if (isAuthError(err)) {
        setSyncErrorMessage('Google認証の有効期限が切れました。データ連携画面より再度ログインしてください。');
      } else if (err?.isNetworkError || err?.message?.includes('fetch') || err?.message?.includes('NetworkError')) {
        setSyncErrorMessage('Googleサーバーとの通信に失敗しました。ネットワーク環境をご確認ください。');
      } else {
        setSyncErrorMessage(err.message || 'Googleシートへの初期化書き込みに失敗しました。');
      }
      throw err;
    } finally {
      setTimeout(() => {
        isCleanWritingRef.current = false;
        isImportingRef.current = false;
      }, 1000);
    }
  }, []);

  // 端末データを初期化して読込 (端末側のデータを完全消去してGoogleシート「寺院管理・檀家過去帳データ」を取り込み)
  // アプリ起動時のデータ連携と同様、端末側のキャッシュ・操作履歴・削除履歴を完全消去し、
  // Googleシートからデータを読み込む。Googleシート側には端末側のデータを書き込まない。
  const handleResetAndCleanImportFromSheets = useCallback(async (token: string, sheetId: string) => {
    const result = await syncWithGoogleDrive(token, sheetId, true, false, true);
    clearHistory();
    setSelectedIdsForPrint([]);
    setExcludedHouseholdIds([]);
    return result;
  }, [clearHistory, syncWithGoogleDrive]);

  const handleHouseholdReview = async (restore: boolean) => {
    const review = householdReviews[0];
    if (!review || householdReviewBusy) return;
    setHouseholdReviewBusy(true);
    setHouseholdReviewError('');
    try {
      if (isSyncInProgressRef.current || isImportingRef.current || isCleanWritingRef.current) throw new Error('同期の完了を待ってから選択してください。');
      const current = getSheetsPayload({ ...syncStateRef.current, deletedRecords: loadDeletedRecordsLog() });
      if (JSON.parse(safeStorage.getItem('temple_google_sheet_info') || '{}').id !== review.sheetId) throw new Error('接続先が変わりました。再連携してください。');
      const token = await getAccessToken();
      if (!token) throw new Error('データ連携から再ログインしてください。');
      if (writeSafetyRef.current.hasPending(JSON.stringify(current))) {
        await syncWithGoogleDrive(token, review.sheetId);
        return;
      }
      if (isSyncInProgressRef.current || isImportingRef.current || isCleanWritingRef.current) throw new Error('同期の完了を待ってから選択してください。');
      isSyncInProgressRef.current = true;
      try { await resolveHouseholdDeletionReview(token, review, restore, getCurrentOperatorInfo()); }
      finally { isSyncInProgressRef.current = false; }
      if (restore) await syncWithGoogleDrive(token, review.sheetId, true);
      else setHouseholdReviews(items=>items.filter(item=>item.id!==review.id || item.signature!==review.signature));
      setHouseholdReviewError('');
    } catch (error: any) {
      setHouseholdReviewError(error.message || '確認結果を保存できませんでした。');
      // Keep the dialog and re-fetch the latest prompt without discarding edits.
      try {
        const token = await getAccessToken();
        if (token && !isSyncInProgressRef.current && !isImportingRef.current && !isCleanWritingRef.current) {
          const data = await importFromSheets(token, review.sheetId, { requireCompleteSchema: true, readOnly: true, allowUncertainComparison: true });
          setHouseholdReviews(data.householdReviews || []);
        }
      } catch { /* preserve the original prompt on network failure */ }
    } finally { setHouseholdReviewBusy(false); }
  };

  // Clean write specific tables to Google Sheets (clears target sheet rows and overwrites with current local terminal records)
  const cleanWriteSpecificTablesToGoogleSheets = useCallback(async (targetTables: string[]) => {
    let ownsWrite = false;
    try {
      const token = await getAccessToken();
      const savedSheetInfo = safeStorage.getItem('temple_google_sheet_info');
      if (!token || !savedSheetInfo) return;

      let sheet: { id: string; url: string };
      try {
        sheet = JSON.parse(savedSheetInfo);
      } catch {
        sheet = await findOrCreateSpreadsheet(token);
      }
      if (isSyncInProgressRef.current || isImportingRef.current || isCleanWritingRef.current) return; // autosave retains these changes
      writeSafetyRef.current.assertCanWrite(sheet.id);
      const state = syncStateRef.current;

      // 「データ連携中」スピナーアニメーションを確実に起動
      setSyncStatus('syncing');
      isCleanWritingRef.current = true;
      ownsWrite = true;

      // 操作履歴の即時整合性を担保するため、常に「操作・削除履歴」テーブルも同時に同期
      const tablesToWrite = Array.from(new Set([...targetTables, '操作・削除履歴']));

      await safeExportWithAutoRecovery(token, sheet.id, async (targetId) => {
        await exportSpecificTablesToSheets(
          token,
          targetId,
          tablesToWrite,
          state.templeInfo,
          state.households,
          state.pastRecords,
          state.memorialServices,
          state.transactions,
          state.masterOptions,
          state.noticeTemplates,
          state.templeTodos,
          state.temples,
          {
            targetTempleId: 'ALL',
            templeMasterOptionsMap: state.templeMasterOptionsMap,
            priests: state.priests,
            deletedRecords: loadDeletedRecordsLog(),
            batchAccountingData: state.batchAccountingData !== undefined ? state.batchAccountingData : (getSavedBatchAccountingData() || undefined),
            disasterEvents: state.disasterEvents || disasterEvents || getSavedDisasterMemorialEvents(),
          }
        );
      });

      const nowTime = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
      setLastSyncTime(nowTime);
      safeStorage.setItem('temple_google_sheet_last_sync', nowTime);
      setSyncStatus('synced');
      setSyncErrorMessage(null);
    } catch (err: any) {
      console.warn('Specific tables Google Sheets clean-write warning:', err);
      setSyncStatus('error');
      setSyncErrorMessage(err?.message || 'Googleシートへの保存に失敗しました。');
    } finally {
      if (ownsWrite) { isCleanWritingRef.current = false; setFiscalSyncTick(n => n + 1); }
    }
  }, []);

  const syncWithGoogleDriveRef = useRef(syncWithGoogleDrive);
  useEffect(() => {
    syncWithGoogleDriveRef.current = syncWithGoogleDrive;
  }, [syncWithGoogleDrive]);

  const manualSyncInProgressRef = useRef(false);
  const [isManualSyncPending, setIsManualSyncPending] = useState(false);

  // Initial Auto-Import on Auth/App Load (runs only on mount)
  useEffect(() => {
    const unsubscribe = initAuth(async (user, token) => {
      if (user) {
        const activeName = user.displayName?.trim() || user.email?.trim() || '';
        if (activeName) {
          const rawLogs = loadDeletedRecordsLog();
          let hasChanges = false;
          const migrated = rawLogs.map((entry) => {
            const op = entry.operator ? entry.operator.trim() : '';
            if (!op || op === '管理者' || op === '寺院関係者') {
              hasChanges = true;
              return { ...entry, operator: activeName };
            }
            return entry;
          });
          if (hasChanges) {
            saveDeletedRecordsLog(migrated);
            setDeletedRecords(migrated);
          }
        }
      }
      if (user && token) {
        // The data-link dialog owns login and destination selection.
        if (dataLinkOpenRef.current || manualSyncInProgressRef.current) return;
        // Do not auto-import from Google Sheets if launcher is still open or clean write is underway
        if (isStartupLauncherOpenRef.current || isCleanWritingRef.current) {
          setSyncStatus('synced');
          lastSyncedSignatureRef.current = computePayloadSignature(syncStateRef.current);
          setIsInitialLoaded(true);
          return;
        }
        try {
          if (!loadJsonState<{ id: string }>('temple_google_sheet_info', null)?.id) return;
          await syncWithGoogleDriveRef.current(token);
        } catch (e) {
          // Handled inside syncWithGoogleDrive
        }
      } else {
        setSyncStatus('disconnected');
        setIsInitialLoaded(true);
      }
    }, () => {
      setSyncStatus('disconnected');
      setIsInitialLoaded(true);
    });

    return () => unsubscribe();
  }, []);

  // Continuous Auto-Sync on User Data Changes (Debounced 2.5s)
  // A successful sync wakes edits made in flight. An error does not trigger an
  // endless retry loop; the next edit or an explicit sync can retry it.
  const [fiscalSyncTick, setFiscalSyncTick] = useState(0);
  useEffect(() => {
    let date = getJapanDateString();
    const wake = () => setFiscalSyncTick(value => value + 1);
    const checkDate = () => {
      const current = getJapanDateString();
      if (current !== date) { date = current; wake(); }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') { checkDate(); wake(); } };
    const timer = setInterval(checkDate, 60000);
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); window.removeEventListener('online', wake); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  const isSyncSettled = syncStatus === 'synced';
  const autoSyncDueRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isInitialLoaded) return;

    if (isImportingRef.current || isCleanWritingRef.current || isSyncInProgressRef.current) {
      return;
    }

    let timer: NodeJS.Timeout;
    let cancelled = false;

    const performAutoSync = async () => {
      if (maintenanceStopped()) return;
      if (isCleanWritingRef.current || isSyncInProgressRef.current || isImportingRef.current) return;
      const token = await getAccessToken();
      if (cancelled || isCleanWritingRef.current || isSyncInProgressRef.current || isImportingRef.current) return;
      const savedSheetInfo = safeStorage.getItem('temple_google_sheet_info');
      if (!token || !savedSheetInfo) return;
      let destination: string;
      try { destination = JSON.parse(savedSheetInfo).id; } catch { return; }
      if (!writeSafetyRef.current.canWrite(destination)) return;

      const localBase = await readMergeBaseline(destination);
      if (!(await currentPageAudit()).length && localBase &&
          stableMergeValue(withoutSharedHistory(localBase.local)) === stableMergeValue(withoutSharedHistory(getSheetsPayload(syncStateRef.current)))) return;
      if (cancelled || isCleanWritingRef.current || isSyncInProgressRef.current || isImportingRef.current) return;
      const curState = syncStateRef.current;
      const currentHouseholds = curState.households;
      const currentPastRecords = curState.pastRecords;
      const currentMemorials = curState.memorialServices;
      const currentTodos = curState.templeTodos;
      const currentTransactions = curState.transactions;

      const exportPayload = {
        allNoticeTemplates: getAllSavedNoticeTemplates(),
        batchAccountingConfig: getSavedBatchAccountingConfig(),
        templeInfo: curState.templeInfo || templeInfo,
        households: currentHouseholds,
        pastRecords: currentPastRecords,
        memorialServices: currentMemorials,
        transactions: currentTransactions,
        masterOptions: curState.masterOptions || masterOptions,
        noticeTemplates: curState.noticeTemplates || noticeTemplates,
        templeTodos: currentTodos,
        temples: (curState.temples && curState.temples.length > 0) ? curState.temples : temples,
        templeMasterOptionsMap: curState.templeMasterOptionsMap || templeMasterOptionsMap,
        priests: curState.priests || priests,
        deletedRecords: loadDeletedRecordsLog(),
        batchAccountingData: curState.batchAccountingData !== undefined ? curState.batchAccountingData : (getSavedBatchAccountingData() || undefined),
        disasterEvents: curState.disasterEvents || disasterEvents || getSavedDisasterMemorialEvents(),
      };

      const payloadSig = computePayloadSignature(exportPayload);
      if (lastSyncedSignatureRef.current && payloadSig === lastSyncedSignatureRef.current) {
        // No local changes detected since last successful sync, avoid redundant export
        return;
      }


      isSyncInProgressRef.current = true;
      autoSyncDueRef.current = null;
      let openConflictReview = false;
      let receiptSave = false;
      try {
        let sheet: { id: string; url: string };
        try {
          sheet = JSON.parse(savedSheetInfo);
        } catch {
          sheet = await findOrCreateSpreadsheet(token);
        }
        setSyncStatus('syncing');

        const receipts = receiptOperations(await currentPageAudit(), exportPayload.transactions);
        if (receipts.length) {
          receiptSave = true;
          await appendAccountingReceipts(token, sheet.id, receipts, exportPayload.temples);
          await acknowledgeReceiptOperations(sheet.id, receipts);
          const confirmed = await readMergeBaseline(sheet.id);
          if (confirmed) {
            lastSyncedSignatureRef.current = computePayloadSignature(confirmed.local);
            writeSafetyRef.current.accept(sheet.id, JSON.stringify(confirmed.local));
          }
          const nowTime = new Date().toLocaleTimeString('ja-JP', {hour:'2-digit',minute:'2-digit'});
          setLastSyncTime(nowTime);
          safeStorage.setItem('temple_google_sheet_last_sync',nowTime);
          setSyncStatus('synced');
          setSyncErrorMessage(null);
          return;
        }
        await safeExportWithAutoRecovery(token, sheet.id, async (targetId) => {
          await exportToSheets(
            token,
            targetId,
            exportPayload.templeInfo,
            exportPayload.households,
            exportPayload.pastRecords,
            exportPayload.memorialServices,
            exportPayload.transactions,
            exportPayload.masterOptions,
            exportPayload.noticeTemplates,
            exportPayload.templeTodos,
            exportPayload.temples,
            {
              targetTempleId: 'ALL',
              onlyChangedTables: true,
              targetTablesOnly: directorySaveTables(localBase?.local, exportPayload),
              allNoticeTemplates: exportPayload.allNoticeTemplates,
              batchAccountingConfig: exportPayload.batchAccountingConfig,
              templeMasterOptionsMap: exportPayload.templeMasterOptionsMap,
              priests: exportPayload.priests,
              deletedRecords: exportPayload.deletedRecords,
              batchAccountingData: exportPayload.batchAccountingData !== undefined ? exportPayload.batchAccountingData : (getSavedBatchAccountingData() || undefined),
              disasterEvents: exportPayload.disasterEvents,
            }
          );
        });

        lastSyncedSignatureRef.current = payloadSig;
        await acknowledgeSheets(destination, getSheetsPayload(exportPayload), getSheetsPayload(exportPayload));
        writeSafetyRef.current.accept(destination, JSON.stringify(getSheetsPayload(exportPayload)));
        const nowTime = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
        setLastSyncTime(nowTime);
        safeStorage.setItem('temple_google_sheet_last_sync', nowTime);
        setSyncStatus('synced');
        setSyncErrorMessage(null);
      } catch (err: any) {
        openConflictReview = false; // Record-level failures remain local; no workbook merge.
        if (openConflictReview) safeStorage.setItem('jbtd-sync-review-trigger',err?.message || '不明');
        console.error('Auto sync to Google Sheets failed:', err);
        setSyncStatus('error');
        if (isAuthError(err)) {
          clearCachedAccessToken();
          setSyncStatus('error');
          setSyncErrorMessage('Google認証の有効期限が切れました。データ連携画面より再度ログインしてください。');
        } else if (err?.isTimeout || err?.message?.includes('タイムアウト')) {
          setSyncErrorMessage('Googleサーバーとの通信がタイムアウトしました。通信環境をご確認の上、再度お試しください。');
        } else if (err?.isNetworkError || err?.message?.includes('fetch') || err?.message?.includes('NetworkError')) {
          setSyncErrorMessage('Googleサーバーとの通信に一時的に失敗しました。ネットワーク接続をご確認ください。');
        } else {
          setSyncErrorMessage(err.message || '自動同期に失敗しました。');
        }
      } finally {
        isSyncInProgressRef.current = false;
      }
      if (openConflictReview) {
        try { await syncWithGoogleDriveRef.current(token, destination, false, false, false, true); } catch { /* Sync owns the error and preserves edits. */ }
      }
    };

    // Continuous reception must not postpone every upload until typing stops.
    if (autoSyncDueRef.current === null) autoSyncDueRef.current = Date.now() + 2500;
    timer = setTimeout(() => {
      performAutoSync();
    }, Math.max(0, autoSyncDueRef.current - Date.now()));

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [templeInfo, temples, masterOptions, templeMasterOptionsMap, households, pastRecords, memorialServices, templeTodos, transactions, familyMembers, noticeTemplates, priests, batchAccountingData, deletedRecords, disasterEvents, isInitialLoaded, isSyncSettled, fiscalSyncTick]);

  const resumeCheckRef = useRef({ busy: false, last: 0 });
  const resumeStateRef = useRef({ syncStatus, syncErrorMessage, mergeSaving });
  resumeStateRef.current = { syncStatus, syncErrorMessage, mergeSaving };

  // ★ バックグラウンド操作履歴監視（約10秒間隔で「操作・削除履歴」シートのみを軽量監視）
  // 画面に「データ連携処理中」を出さず、他スタッフ・別端末からのデータ更新が検出されたらサイレントに自動同期
  useEffect(() => {
    if (!isInitialLoaded || syncStatus === 'disconnected') return;

    let isDisposed = false;
    let pollTimer: NodeJS.Timeout | null = null;
    let isChecking = false;

    const checkOperationLogs = async () => {
      if (isDisposed || isChecking || syncStatus === 'error' || maintenanceStopped()) return;
      // ユーザーの作業中や別同期中、タブ非アクティブ時はスキップ
      if (
        document.visibilityState !== 'visible' ||
        isStartupLauncherOpenRef.current ||
        isCleanWritingRef.current ||
        isSyncInProgressRef.current ||
        isImportingRef.current ||
        resumeCheckRef.current.busy ||
        Date.now() - resumeCheckRef.current.last < 5000
      ) {
        return;
      }

      const savedSheetInfo = safeStorage.getItem('temple_google_sheet_info');
      if (!savedSheetInfo) return;

      let sheet: { id: string; url: string };
      try {
        sheet = JSON.parse(savedSheetInfo);
      } catch {
        return;
      }
      if (!sheet?.id) return;

      const token = await getAccessToken();
      if (!token) return;

      isChecking = true;
      try {
        // 履歴の基本列だけ取得し、物理的な行順に依存せず最新の操作を確認する。
        const result = await fetchLatestOperationLogs(token, sheet.id, 25);
        if (isDisposed || isSyncInProgressRef.current || isCleanWritingRef.current || isImportingRef.current || safeStorage.getItem('temple_google_sheet_info') !== savedSheetInfo) return;
        if (!result) throw new Error('他の端末の更新を確認できません。同期を一時停止しています。');
        resumeCheckRef.current.last = Date.now();
        if (isDisposed || !result.logs || result.logs.length === 0) {
          isChecking = false;
          return;
        }

        const remoteLogs = result.logs;
        const tabBaseline = await readMergeBaseline(sheet.id);
        if (hasOnlyIndependentPendingChanges(tabBaseline, getSheetsPayload({ ...syncStateRef.current, deletedRecords: await currentPageAudit() }))) {
          // Let autosave finish independent additions or proven deletions first.
          // A pull here would unnecessarily start an all-device merge.
          return;
        }
        const localLogs = tabBaseline?.remote.deletedRecords || [];

        // 既存ローカルログのキー集合（ID + アクション + 2秒単位タイムスタンプ）
        const localLogKeys = new Set(
          localLogs.map((l) => l.logId || `${l.id}_${l.actionType}_${Math.floor((l.deletedTimestamp || 0) / 2000) * 2000}`)
        );

        // 自端末のローカルログにまだ存在しない「新しい操作」があるかをチェック
        const hasIncomingRemoteUpdates = remoteLogs.some((rl) => {
          const key = rl.logId || `${rl.id}_${rl.actionType}_${Math.floor((rl.deletedTimestamp || 0) / 2000) * 2000}`;
          return !localLogKeys.has(key);
        });

        if (hasIncomingRemoteUpdates && !isDisposed) {
          // 他スタッフや別端末からのデータ更新が操作履歴から判明したため、データ連携を黄色表示にして端末データを更新
          if (!isSyncInProgressRef.current && !isCleanWritingRef.current) {
            await syncWithGoogleDriveRef.current(token, sheet.id, false /* isClean */, false /* isSilent: false で必ず黄色回転マーク表示 */);
          }
        }
      } catch (err: any) {
        if (isDisposed || isSyncInProgressRef.current || isCleanWritingRef.current || safeStorage.getItem('temple_google_sheet_info') !== savedSheetInfo) return;
        writeSafetyRef.current.block();
        setSyncStatus('error');
        if (isAuthError(err)) {
          clearCachedAccessToken();
          setSyncStatus('error');
          setSyncErrorMessage('Googleとの接続の有効期限が切れました。データ連携から再ログインしてください。端末の編集は保持しています。');
        } else {
          const reason = err?.status === 429
            ? 'Googleのアクセス回数制限に達しました（HTTP 429）。他のウィンドウでの連携操作を控え、約1分待ってからデータ連携をやり直してください。'
            : err?.isTimeout
              ? '操作履歴の読込がタイムアウトしました。通信状態を確認して、データ連携をやり直してください。'
              : err?.isNetworkError
                ? 'Googleへの接続に失敗しました。通信状態を確認して、データ連携をやり直してください。'
                : (err?.message || '操作履歴の読込に失敗しました。') + ' データ連携をやり直してください。';
          setSyncErrorMessage('他の端末の更新を確認できないため、同期を停止しています。' + reason + ' 端末の編集は保持しています。');
        }
      } finally {
        isChecking = false;
      }
    };

    // 初回はマウント後5秒、以降は10秒間隔で定期巡回
    const scheduleNext = () => {
      if (isDisposed) return;
      pollTimer = setTimeout(async () => {
        await checkOperationLogs();
        scheduleNext();
      }, 10000);
    };

    const initialTimer = setTimeout(() => {
      checkOperationLogs();
      scheduleNext();
    }, 5000);

    return () => {
      isDisposed = true;
      clearTimeout(initialTimer);
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [isInitialLoaded, syncStatus]);

  const handleManualSync = async (forceLogin = false) => {
    if (manualSyncInProgressRef.current || isSyncInProgressRef.current || isCleanWritingRef.current) return;
    const sheet = loadJsonState<{ id: string }>('temple_google_sheet_info', null);
    if (!sheet?.id) {
      setSyncErrorMessage('接続先のGoogleシートが未設定です。データ連携画面で接続先を設定してください。');
      setIsGoogleSheetsModalOpen(true);
      return;
    }
    manualSyncInProgressRef.current = true;
    setIsManualSyncPending(true);
    setSyncErrorMessage(null);
    try {
      let token = forceLogin === true ? null : await getAccessToken();
      if (!token) {
        const login = await googleSignIn();
        if (!login) throw new Error('Googleログインがキャンセルされたため、同期していません。');
        token = login.accessToken;
      }
      if (loadJsonState<{ id: string }>('temple_google_sheet_info', null)?.id !== sheet.id) throw new Error('接続先が変更されたため同期を中止しました。もう一度実行してください。');
      // Read the configured sheet directly. Never create/reset a workbook here.
      await syncWithGoogleDrive(token, sheet.id);
    } catch (error: any) {
      setSyncStatus('error');
      if (isAuthError(error)) clearCachedAccessToken();
      setSyncErrorMessage(error?.message || 'Googleシートを確認できませんでした。もう一度同期してください。');
    } finally {
      manualSyncInProgressRef.current = false;
      setIsManualSyncPending(false);
    }
  };

  useEffect(() => {
    let disposed = false;
    const resumeVisibleSync = async (trigger: 'visibility' | 'focus' | 'online' = 'focus') => {
      const { syncStatus: currentSyncStatus, syncErrorMessage: currentSyncErrorMessage, mergeSaving: isMergeSaving } = resumeStateRef.current;
      if (document.visibilityState !== 'visible' || navigator.onLine === false ||
          isStartupLauncherOpenRef.current || dataLinkOpenRef.current || isMergeSaving ||
          maintenanceStopped() || manualSyncInProgressRef.current || isSyncInProgressRef.current ||
          isCleanWritingRef.current || isImportingRef.current || resumeCheckRef.current.busy) return;
      // Do not retry uncertain saves or data conflicts automatically.
      if (currentSyncStatus === 'error' && !/有効期限|再ログイン|通信|ネットワーク|タイムアウト|接続に失敗/.test(currentSyncErrorMessage || '')) return;
      const sheet = loadJsonState<{id:string}>('temple_google_sheet_info', null);
      const cooldownMs = trigger === 'focus' ? 30000 : 3000;
      if (!sheet?.id || Date.now() - resumeCheckRef.current.last < cooldownMs) return;
      resumeCheckRef.current.busy = true;
      try {
        const token = await getAccessToken();
        if (disposed || isSyncInProgressRef.current || isCleanWritingRef.current || isImportingRef.current ||
            loadJsonState<{id:string}>('temple_google_sheet_info', null)?.id !== sheet.id) return;
        if (!token) {
          resumeCheckRef.current.last = Date.now();
          setSyncStatus('error');
          setSyncErrorMessage('接続の有効期限が切れました。「再接続」を押してください。未保存の編集は保持しています。');
          return;
        }
        const latest = await fetchLatestOperationLogs(token, sheet.id, 25);
        if (disposed || isSyncInProgressRef.current || isCleanWritingRef.current || isImportingRef.current ||
            loadJsonState<{id:string}>('temple_google_sheet_info', null)?.id !== sheet.id) return;
        if (!latest) throw new Error('通信状態を確認できません。再接続してください。');
        const baseline = await readMergeBaseline(sheet.id);
        const pendingEntries = await currentPageAudit();
        if (disposed || isSyncInProgressRef.current || isCleanWritingRef.current || isImportingRef.current) return;
        resumeCheckRef.current.last = Date.now();
        const latestStatus = resumeStateRef.current.syncStatus;
        if (latestStatus !== 'error' && writeSafetyRef.current.canWrite(sheet.id) &&
            hasOnlyIndependentPendingChanges(baseline, getSheetsPayload({ ...syncStateRef.current, deletedRecords: pendingEntries }))) return;
        const known = new Set((baseline?.remote.deletedRecords || []).map((entry: any) => entry.logId));
        if (latestStatus !== 'synced' || latest.logs.some(entry => !entry.logId || !known.has(entry.logId))) {
          await syncWithGoogleDriveRef.current(token, sheet.id);
          resumeCheckRef.current.last = Date.now();
        }
      } catch (error: any) {
        if (disposed) return;
        resumeCheckRef.current.last = Date.now();
        if (isAuthError(error)) {
          clearCachedAccessToken();
          setSyncStatus('error');
          setSyncErrorMessage('接続の有効期限が切れました。「再接続」を押してください。未保存の編集は保持しています。');
        } else if (!isSyncInProgressRef.current) {
          setSyncStatus('error');
          setSyncErrorMessage(error.message || '通信を再開できません。時間をおいて再接続してください。');
        }
      } finally { resumeCheckRef.current.busy = false; }
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') void resumeVisibleSync('visibility'); };
    const onFocus = () => { void resumeVisibleSync('focus'); };
    const onOnline = () => { void resumeVisibleSync('online'); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    return () => { disposed = true; document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('focus', onFocus); window.removeEventListener('online', onOnline); };
  }, []);

  const handlePullFromSheets = async () => {
    const token = await getAccessToken();
    const sheet = loadJsonState<{ id: string }>('temple_google_sheet_info', null);
    if (!token || !sheet?.id) { setIsGoogleSheetsModalOpen(true); return; }
    await syncWithGoogleDrive(token, sheet.id);
  };

  // Manual Restore from Safety Backup Snapshot
  const handleRestoreFromBackup = async (): Promise<{ success: boolean; message: string }> => {
    try {
      const backup = (await idbGet<any>('temple_safety_snapshot')) 
        || loadJsonState<any>('temple_safety_snapshot', null) 
        || (await idbGet<any>('temple_backup_before_sync')) 
        || loadJsonState<any>('temple_backup_before_sync', null);

      if (!backup || (!backup.recordCount && !backup.households?.length && !backup.pastRecords?.length)) {
        return { success: false, message: '復元可能なバックアップデータが見つかりませんでした。' };
      }

      if (backup.households && Array.isArray(backup.households)) setHouseholds(backup.households);
      if (backup.pastRecords && Array.isArray(backup.pastRecords)) setPastRecords(backup.pastRecords);
      if (backup.memorialServices && Array.isArray(backup.memorialServices)) setMemorialServices(backup.memorialServices);
      if (backup.templeTodos && Array.isArray(backup.templeTodos)) setTempleTodos(backup.templeTodos);
      if (backup.transactions && Array.isArray(backup.transactions)) setTransactions(backup.transactions);
      if (backup.familyMembers && Array.isArray(backup.familyMembers)) setFamilyMembers(backup.familyMembers);
      if (backup.temples && Array.isArray(backup.temples)) setTemples(backup.temples);
      if (backup.templeInfo) setTempleInfo(backup.templeInfo);
      if (backup.masterOptions) setMasterOptions(backup.masterOptions);
      if (backup.templeMasterOptionsMap) setTempleMasterOptionsMap(backup.templeMasterOptionsMap);
      if (backup.disasterEvents && Array.isArray(backup.disasterEvents)) {
        setDisasterEvents(backup.disasterEvents);
        saveDisasterMemorialEvents(backup.disasterEvents, false);
      }

      const totalRestored = (backup.households?.length || 0) + (backup.pastRecords?.length || 0) + (backup.memorialServices?.length || 0) + (backup.transactions?.length || 0);
      recordHistory(`バックアップスナップショットからデータを復元（総レコード数: ${totalRestored}件）`);
      return { success: true, message: `セーフティバックアップから正常に復元しました（檀家名簿 ${backup.households?.length || 0}件、過去帳 ${backup.pastRecords?.length || 0}件、予定 ${backup.memorialServices?.length || 0}件、会計 ${backup.transactions?.length || 0}件）。` };
    } catch (err: any) {
      return { success: false, message: `復元エラー: ${err.message || '復元に失敗しました。'}` };
    }
  };

  // Local Excel Export & Import Handlers
  const handleExportExcel = (targetTempleId?: string | 'ALL') => {
    try {
      const activeBatch = getSavedBatchAccountingData(targetTempleId !== 'ALL' ? targetTempleId : undefined);
      exportToExcel(
        templeInfo,
        households,
        pastRecords,
        memorialServices,
        transactions,
        activeMasterOptions,
        noticeTemplates,
        templeTodos,
        temples,
        {
          targetTempleId: targetTempleId || 'ALL',
          templeMasterOptionsMap,
          priests,
          batchAccountingData: activeBatch || undefined,
          deletedRecords: loadDeletedRecordsLog(),
          disasterEvents: disasterEvents || getSavedDisasterMemorialEvents(),
        }
      );
    } catch (err: any) {
      console.error('Excel Export error:', err);
      alert(`Excelファイルの書き出しに失敗しました: ${err.message || err}`);
    }
  };

  // Googleシート連携中断ダイアログでの「元に戻すを実行」確認ハンドラー
  const handleConfirmUndoInterrupt = () => {
    // 1. Googleシートとの連携を解除
    handleDisconnectGoogle();

    // 2. Excel入出力の「全寺院データを一括書き出し」をダイアログなしに実行
    handleExportExcel('ALL');

    // 3. Undo / Redo を実行
    if (undoInterruptAction === 'redo') {
      redo();
    } else {
      undo();
    }

    // 4. ダイアログを閉じる
    setIsGoogleSheetsUndoInterruptOpen(false);
  };

  const handleImportExcel = async (file: File, targetTempleId?: string | 'ALL') => {
    const modeLabel = targetTempleId && targetTempleId !== 'ALL'
      ? `指定寺院（${temples.find((t) => t.id === targetTempleId)?.name || '指定寺院'}）へのデータ取り込み`
      : '全寺院データの一括取り込み';

    recordHistory(`Excelデータ取り込み（${modeLabel}）`);

    isImportingRef.current = true;
    try {
      const defaultTemple = activeTempleId !== 'ALL' ? activeTempleId : (temples[0]?.id || 'temple-main');
      const data = await importFromExcel(file, {
        targetTempleId: targetTempleId || 'ALL',
        defaultTempleId: defaultTemple,
      });

      // If batch accounting data is present in imported file, restore it
      if (data.batchAccountingData) {
        saveBatchAccountingData(data.batchAccountingData);
        setBatchAccountingData(data.batchAccountingData);
      }

      const importedHouseholds = data.households || [];
      assertNoDeletedHouseholdReuse(importedHouseholds);
      const importedPast = data.pastRecords || [];
      const importedMem = data.memorialServices || [];
      const importedTodos = data.templeTodos || [];
      const importedTx = data.transactions || [];

      const totalParsed = importedHouseholds.length + importedPast.length + importedMem.length + importedTodos.length + importedTx.length;
      if (totalParsed === 0 && !data.temples?.length && !data.templeInfo) {
        throw new Error('Excelファイルから有効なデータ（檀家名簿・過去帳・法事予約・ToDo・出納）を検出できませんでした。シート名や見出し列名をご確認ください。');
      }

      if (!targetTempleId || targetTempleId === 'ALL') {
        // 全寺院一括取り込み：既存の全データベース（寺院情報、兼務寺、区分、勘定科目、全レコード）を完全消去・初期化してから反映
        
        // 1. 操作履歴の復元：Excelファイル内に操作履歴があればそれを完全上書き（現在の端末ログとマージしない）。
        // なければ、一時的な架空操作ログ等が合体して復活しないよう空に初期化
        const restoredLogs = data.deletedRecords && Array.isArray(data.deletedRecords) ? data.deletedRecords : [];
        saveDeletedRecordsLog(restoredLogs);
        setDeletedRecords(restoredLogs);

        // 2. 基本レコードの完全置き換え
        setHouseholds(importedHouseholds);
        setPastRecords(importedPast);
        setMemorialServices(importedMem);
        setTempleTodos(importedTodos);
        setTransactions(importedTx);

        const extractedFamily = importedHouseholds.flatMap((h) => h.familyMembers || []);
        setFamilyMembers(extractedFamily);

        setSelectedIdsForPrint([]);
        setExcludedHouseholdIds([]);
        setEditingHousehold(null);

        const finalPriests = data.priests && data.priests.length > 0 ? data.priests : [];
        setPriests(finalPriests);
        saveJsonState('temple_priests', finalPriests);

        // 3. 寺院情報・兼務寺院の完全置き換え
        let finalTemples: TempleProfile[] = [];
        let finalTempleInfo: TempleInfo;

        if (data.temples && data.temples.length > 0) {
          finalTemples = data.temples;
          finalTempleInfo = data.templeInfo || data.temples[0];
        } else if (data.templeInfo) {
          finalTemples = [{ ...data.templeInfo, id: data.templeInfo.id || 'temple-main', isMain: true }];
          finalTempleInfo = data.templeInfo;
        } else {
          finalTemples = EMPTY_TEMPLES;
          finalTempleInfo = EMPTY_TEMPLE_INFO;
        }

        setTemples(finalTemples);
        setTempleInfo(finalTempleInfo);
        setActiveTempleId(finalTemples[0]?.id || 'temple-main');

        // 4. マスタ設定（区分・勘定科目すべて）の完全置き換え
        const newMaster = data.masterOptions || INITIAL_MASTER_OPTIONS;
        const finalMaster = data.masterOptions
          ? data.masterOptions
          : mergeMasterOptionsWithData(newMaster, importedHouseholds, importedTx);
        setMasterOptions(finalMaster);
        const newMasterMap = data.templeMasterOptionsMap || {};
        setTempleMasterOptionsMap(newMasterMap);

        // 5. 永続化ストレージへの完全上書き保存（旧データの完全消去）
        saveJsonState('temple_households', importedHouseholds);
        saveJsonState('temple_family_members', extractedFamily);
        saveJsonState('temple_past_records', importedPast);
        saveJsonState('temple_memorial_services', importedMem);
        saveJsonState('temple_todos', importedTodos);
        saveJsonState('temple_transactions', importedTx);
        saveJsonState('temple_profiles_list', finalTemples);
        saveJsonState('temple_info', finalTempleInfo);
        saveJsonState('temple_master_options', finalMaster);
        saveJsonState('temple_master_options_map', newMasterMap);
        saveJsonState('temple_excluded_households', []);
        saveJsonState('temple_selected_print_ids', []);

        // 6. 戦没・災害物故者命日設定の完全反映
        const finalDisasterEvents = data.disasterEvents && Array.isArray(data.disasterEvents) ? data.disasterEvents : [];
        setDisasterEvents(finalDisasterEvents);
        saveDisasterMemorialEvents(finalDisasterEvents, false);

        // 7. 案内文テンプレート
        const finalNoticeTemplates = data.noticeTemplates || { higan: '', niibon: '' };
        if (data.noticeTemplates) {
          setNoticeTemplates(data.noticeTemplates);
          saveNoticeTemplates(data.noticeTemplates);
        }

        // 8. 【重要】即座に syncStateRef.current を Excelの完全復帰データで一括同期
        // （その直後にGoogleシート初期化書き込みを行っても、以前の架空データが混ざらないよう防護）
        syncStateRef.current = {
          templeInfo: finalTempleInfo,
          temples: finalTemples,
          households: importedHouseholds,
          pastRecords: importedPast,
          memorialServices: importedMem,
          transactions: importedTx,
          familyMembers: extractedFamily,
          masterOptions: finalMaster,
          noticeTemplates: finalNoticeTemplates,
          templeTodos: importedTodos,
          templeMasterOptionsMap: newMasterMap,
          priests: finalPriests,
          batchAccountingData: data.batchAccountingData || null,
          deletedRecords: restoredLogs,
          disasterEvents: finalDisasterEvents,
        };
      } else {
        // 指定寺院のみの置き換え・統合
        if (data.deletedRecords && data.deletedRecords.length > 0) {
          const mergedLogs = mergeDeletedRecordsLogs(loadDeletedRecordsLog(), data.deletedRecords);
          saveDeletedRecordsLog(mergedLogs);
          setDeletedRecords(mergedLogs);
          if (syncStateRef.current) syncStateRef.current.deletedRecords = mergedLogs;
        }

        const targetId = targetTempleId;
        let nextH = households;
        if (importedHouseholds.length > 0) {
          nextH = [
            ...households.filter((h) => (h.templeId || 'temple-main') !== targetId),
            ...importedHouseholds,
          ];
          setHouseholds(nextH);
        }
        let nextP = pastRecords;
        if (importedPast.length > 0) {
          nextP = [
            ...pastRecords.filter((r) => (r.templeId || 'temple-main') !== targetId),
            ...importedPast,
          ];
          setPastRecords(nextP);
        }
        let nextTx = transactions;
        if (importedTx.length > 0) {
          nextTx = [
            ...transactions.filter((t) => (t.templeId || 'temple-main') !== targetId),
            ...importedTx,
          ];
          setTransactions(nextTx);
        }
        let nextM = memorialServices;
        if (importedMem.length > 0) {
          nextM = [
            ...memorialServices.filter((m) => (m.templeId || 'temple-main') !== targetId),
            ...importedMem,
          ];
          setMemorialServices(nextM);
        }
        let nextTd = templeTodos;
        if (importedTodos.length > 0) {
          nextTd = [
            ...templeTodos.filter((td) => (td.templeId || 'temple-main') !== targetId),
            ...importedTodos,
          ];
          setTempleTodos(nextTd);
        }

        if (data.masterOptions) {
          setTempleMasterOptionsMap((prev) => {
            const next = { ...prev, [targetId]: data.masterOptions! };
            saveJsonState('temple_master_options_map', next);
            return next;
          });
          if (targetId === 'temple-main' || targetId === temples[0]?.id) {
            setMasterOptions(data.masterOptions);
            saveJsonState('temple_master_options', data.masterOptions);
          }
        }

        if (data.templeInfo || (data.temples && data.temples.length > 0)) {
          const importedT = data.templeInfo || data.temples?.find((t) => t.id === targetId) || data.temples?.[0];
          if (importedT) {
            setTemples((prev) => prev.map((t) => {
              if (t.id === targetId || (targetId === 'temple-main' && t.isMain)) {
                return {
                  ...t,
                  ...importedT,
                  id: t.id,
                  isMain: t.isMain,
                  annualEvents: importedT.annualEvents && importedT.annualEvents.length > 0 ? importedT.annualEvents : t.annualEvents,
                };
              }
              return t;
            }));
            if (targetId === 'temple-main' || targetId === temples[0]?.id) {
              setTempleInfo((prev) => ({
                ...prev,
                ...importedT,
                id: prev.id || 'temple-main',
                isMain: true,
                annualEvents: importedT.annualEvents && importedT.annualEvents.length > 0 ? importedT.annualEvents : prev.annualEvents,
              }));
            }
          }
        }

        if (data.noticeTemplates) {
          setNoticeTemplates(data.noticeTemplates);
          saveNoticeTemplates(data.noticeTemplates);
        }

        if (data.disasterEvents && data.disasterEvents.length > 0) {
          setDisasterEvents(data.disasterEvents);
          saveDisasterMemorialEvents(data.disasterEvents, false);
        }

        if (syncStateRef.current) {
          syncStateRef.current.households = nextH;
          syncStateRef.current.pastRecords = nextP;
          syncStateRef.current.transactions = nextTx;
          syncStateRef.current.memorialServices = nextM;
          syncStateRef.current.templeTodos = nextTd;
          if (data.disasterEvents) syncStateRef.current.disasterEvents = data.disasterEvents;
        }
      }

      const summaryParts: string[] = [];
      if (importedHouseholds.length > 0) summaryParts.push(`檀家名簿 ${importedHouseholds.length}件`);
      if (importedPast.length > 0) summaryParts.push(`過去帳 ${importedPast.length}件`);
      if (importedMem.length > 0) summaryParts.push(`法事予約 ${importedMem.length}件`);
      if (importedTodos.length > 0) summaryParts.push(`ToDo ${importedTodos.length}件`);
      if (importedTx.length > 0) summaryParts.push(`出納 ${importedTx.length}件`);
      if (data.deletedRecords && data.deletedRecords.length > 0) summaryParts.push(`操作履歴 ${data.deletedRecords.length}件`);
      if (data.disasterEvents && data.disasterEvents.length > 0) summaryParts.push(`戦没・災害物故者設定 ${data.disasterEvents.length}件`);

      const summaryText = summaryParts.length > 0 ? summaryParts.join('、') : '設定情報';
      return {
        success: true,
        message: `取り込み完了: ${summaryText} を反映しました。`,
      };
    } finally {
      // 処理完了後に同期抑制フラグを解除
      isImportingRef.current = false;
    }
  };

  // External Database Wizard Import Handlers
  const handleOpenImportModal = (target: ImportTargetType = 'household') => {
    setImportModalTargetType(target);
    setIsImportModalOpen(true);
  };

  const handleImportExternalSuccess = (data: {
    households?: Household[];
    pastRecords?: PastRecord[];
    transactions?: Transaction[];
    memorialServices?: MemorialService[];
    mode?: 'append' | 'merge' | 'replace';
    clearAll?: boolean;
    masterOptions?: MasterOptions;
    targetTempleId?: string;
  }) => {
    assertNoDeletedHouseholdReuse(data.households || []);
    const beforeImport = syncStateRef.current;
    recordHistory('外部データベース取込');

    let nextHouseholds = households;
    let nextTransactions = transactions;

    if (data.mode === 'replace') {
      if (data.clearAll) {
        // Full database wipe and replace
        nextHouseholds = data.households || [];
        nextTransactions = data.transactions || [];
        setHouseholds(nextHouseholds);
        setPastRecords(data.pastRecords || []);
        setTransactions(nextTransactions);
        setMemorialServices(data.memorialServices || []);
      } else {
        // Wipe and replace only the imported collections
        if (data.households !== undefined) {
          nextHouseholds = data.households;
          setHouseholds(nextHouseholds);
        }
        if (data.pastRecords !== undefined) {
          setPastRecords(data.pastRecords);
        }
        if (data.transactions !== undefined) {
          nextTransactions = data.transactions;
          setTransactions(nextTransactions);
        }
        if (data.memorialServices !== undefined) {
          setMemorialServices(data.memorialServices);
        }
      }
    } else {
      if (data.households) {
        nextHouseholds = data.households;
        setHouseholds(nextHouseholds);
      }
      if (data.pastRecords) {
        setPastRecords(data.pastRecords);
      }
      if (data.transactions) {
        nextTransactions = data.transactions;
        setTransactions(nextTransactions);
      }
    }

    // Always merge imported unique householdTypes, statuses, districts, categories, and paymentMethods into masterOptions and persist to storage
    const targetTemple = data.targetTempleId || (activeTempleId === 'ALL' ? (temples[0]?.id || 'temple-main') : activeTempleId);
    const updatedMaster = data.masterOptions || mergeMasterOptionsWithData(
      activeMasterOptions,
      data.households || nextHouseholds,
      data.transactions || nextTransactions
    );
    handleSaveMasterOptions(updatedMaster, targetTemple, undefined, true);
    const clear = data.mode === 'replace' && data.clearAll;
    const nextPastRecords = data.pastRecords ?? (clear ? [] : beforeImport.pastRecords);
    const nextMemorials = data.memorialServices ?? (clear ? [] : beforeImport.memorialServices);
    const groups = [
      { name: '名簿', entity: 'household' as const, before: beforeImport.households, after: nextHouseholds },
      { name: '過去帳', entity: 'pastRecord' as const, before: beforeImport.pastRecords, after: nextPastRecords },
      { name: '会計', entity: 'transaction' as const, before: beforeImport.transactions, after: nextTransactions },
      { name: '法要予約', entity: 'memorialService' as const, before: beforeImport.memorialServices, after: nextMemorials },
    ];
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    const descriptions = groups.map(group => {
      const changes = importChanges<{ id: string; templeId?: string }>(group.before, group.after);
      for (const row of changes.deleted) {
        recordOperationLog(row.id, group.entity, 'delete', '取込による' + group.name + 'の削除', row.templeId || targetTemple, operator, deviceInfo);
      }
      return group.name + '：追加' + changes.added.length + '件・更新' + changes.updated.length + '件・削除' + changes.deleted.length + '件';
    });
    const templeLabel = clear ? '全寺院' : (temples.find(t => t.id === targetTemple)?.name || targetTemple);
    recordOperationLog('import-' + crypto.randomUUID(), 'temple', 'update', 'データ取込：' + templeLabel + '（' + descriptions.join(' / ') + '）', targetTemple, operator, deviceInfo);
    refreshDeletedRecords();
    syncStateRef.current = { ...syncStateRef.current, households: nextHouseholds, pastRecords: nextPastRecords, transactions: nextTransactions, memorialServices: nextMemorials };
    saveJsonState('temple_households', nextHouseholds);
    saveJsonState('temple_past_records', nextPastRecords);
    saveJsonState('temple_transactions', nextTransactions);
    saveJsonState('temple_memorial_services', nextMemorials);
    void cleanWriteSpecificTablesToGoogleSheets(['檀家名簿', '家族構成', '過去帳', '出納・会計', '法事予約', 'マスタ']);
  };

  // Operation history log formatting helpers
  const formatHouseholdLogDesc = (h: Partial<Household>, action: 'create' | 'update' | 'delete'): string => {
    const headName = h.familyHead ? `${h.familyHead} 様` : `世帯(ID: ${h.id || '新規'})`;
    const typeTag = h.householdType ? `【${h.householdType}】` : '';
    const details: string[] = [];
    if (h.address) details.push(h.address);
    if (h.phone) details.push(`電話: ${h.phone}`);
    if (h.mobile) details.push(`携帯: ${h.mobile}`);
    if (h.familyMembers && h.familyMembers.length > 0) details.push(`家族: ${h.familyMembers.length}名`);
    const detailStr = details.length > 0 ? `（${details.join(' / ')}）` : '';
    const actionText = action === 'create' ? '世帯台帳の新規登録' : (action === 'update' ? '世帯台帳の更新' : '世帯台帳の削除');
    return `${actionText}：${headName}${typeTag}${detailStr}`;
  };

  const formatPastRecordLogDesc = (record: Partial<PastRecord>, action: 'create' | 'update' | 'delete'): string => {
    const names: string[] = [];
    if (record.dharmaName) names.push(`法名: ${record.dharmaName}`);
    if (record.secularName) names.push(`俗名: ${record.secularName} 様`);
    const mainTitle = names.length > 0 ? names.join(' / ') : `故人(ID: ${record.id || '新規'})`;

    const details: string[] = [];
    if (record.deathDate) details.push(`命日: ${record.deathDate}`);
    const ageVal = record.ageAtDeath ?? record.age;
    if (typeof ageVal === 'number') details.push(`行年・享年: ${ageVal}歳`);
    if (record.householdHeadName) details.push(`施主・世帯: ${record.householdHeadName} 様`);
    const detailStr = details.length > 0 ? `（${details.join(' / ')}）` : '';

    const actionText = action === 'create' ? '過去帳の新規登録' : (action === 'update' ? '過去帳の更新' : '過去帳の削除');
    return `${actionText}：${mainTitle}${detailStr}`;
  };

  const formatServiceLogDesc = (service: Partial<MemorialService>, action: 'create' | 'update' | 'delete'): string => {
    const deceased = service.dharmaName || service.deceasedName || '故人';
    const mType = service.memorialType || '法要';
    const details: string[] = [];
    if (service.scheduledDate) {
      details.push(`日時: ${service.scheduledDate}${service.scheduledTime ? ` ${service.scheduledTime}` : ''}`);
    }
    if (service.chiefMourner) details.push(`施主: ${service.chiefMourner} 様`);
    if (service.venue) details.push(`会場: ${service.venue}`);
    if (service.notes) details.push(`備考: ${service.notes}`);
    const detailStr = details.length > 0 ? `（${details.join(' / ')}）` : '';
    const actionText = action === 'create' ? '法要予約の新規受付' : (action === 'update' ? '法要予約内容の変更' : '法要予約の削除');
    return `${actionText}：${deceased}の${mType}${detailStr}`;
  };

  const formatTodoLogDesc = (todo: Partial<TempleTodo>, action: 'create' | 'update' | 'delete'): string => {
    const title = todo.title || 'タスク';
    const details: string[] = [];
    if (todo.dueDate) details.push(`期日: ${todo.dueDate}`);
    if (todo.category) details.push(`区分: ${todo.category}`);
    if (todo.completed) details.push('完了済');
    const detailStr = details.length > 0 ? `（${details.join(' / ')}）` : '';
    const actionText = action === 'create' ? '寺院ToDoの追加' : (action === 'update' ? '寺院ToDoの更新' : '寺院ToDoの削除');
    return `${actionText}：${title}${detailStr}`;
  };

  const formatFamilyMemberLogDesc = (member: Partial<FamilyMember>, action: 'create' | 'update' | 'delete', headName?: string): string => {
    const name = member.name ? `${member.name} 様` : `家族(ID: ${member.id || '新規'})`;
    const details: string[] = [];
    if (member.relationship) details.push(`続柄: ${member.relationship}`);
    if (member.phone) details.push(`電話: ${member.phone}`);
    if (headName) details.push(`世帯主: ${headName} 様`);
    const detailStr = details.length > 0 ? `（${details.join(' / ')}）` : '';
    const actionText = action === 'create' ? '家族構成員の追加' : (action === 'update' ? '家族構成員の更新' : '家族構成員の削除');
    return `${actionText}：${name}${detailStr}`;
  };

  const formatTransactionLogDesc = (tx: Partial<Transaction>, action: 'create' | 'update' | 'delete'): string => {
    const typeStr = tx.type === '支出' ? '支出' : '収入';
    const amountStr = typeof tx.amount === 'number' ? `¥${tx.amount.toLocaleString()}` : '';
    const catStr = tx.category || '科目未設定';
    const details: string[] = [];
    if (tx.date) details.push(`日付: ${tx.date}`);
    if (tx.householdHeadName) details.push(`世帯: ${tx.householdHeadName} 様`);
    if (tx.notes) details.push(`摘要: ${tx.notes}`);
    const detailStr = details.length > 0 ? `（${details.join(' / ')}）` : '';
    const actionText = action === 'create' ? '出納記帳（新規）' : (action === 'update' ? '出納帳の修正' : '出納レコードの削除');
    return `${actionText}：【${typeStr}】${catStr} ${amountStr}${detailStr}`;
  };

  // Handlers: Household CRUD
  const handleSaveHousehold = (household: Household, creating = false, onCreated?: (id: string) => void) => {
    if (creating) {
      // Allocate from all current records at commit time; never interpret a new
      // household as an update just because its provisional ID is occupied.
      const related = [...pastRecords, ...transactions, ...memorialServices, ...familyMembers, ...templeTodos,
        ...loadDeletedRecordsLog().filter(e => e.entityType === 'household').map(e => ({ householdId: e.id }))];
      const id = generateNewHouseholdId(household.templeId || 'temple-main', households, temples, related);
      household = { ...household, id, qrToken: 'QR-' + id,
        familyMembers: household.familyMembers?.map(m => ({ ...m, householdId: id })) };
    }
    const existing = households.find((h) => h.id === household.id);
    if (creating && existing) { alert('新規IDの重複を検出しました。入力内容は保持しています。もう一度保存してください。'); return false; }
    if (!existing && retainedHouseholds()[household.id]) {
      alert('この檀家IDは使用済みです。削除済みの檀家と重複しない、新しいIDを指定してください。');
      return false;
    }
    const exists = !!existing;
    const auditedHousehold = exists
      ? withUpdateAudit(household, existing)
      : withCreationAudit(household);
    reserveHousehold(household.id, household.familyHead);

    recordHistory(exists ? `世帯「${household.familyHead || household.id}」を更新` : `世帯「${household.familyHead || household.id}」を追加`);

    const diffs = exists ? computeEntityDiff('household', existing, auditedHousehold) : undefined;
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      auditedHousehold.id,
      'household',
      exists ? 'update' : 'create',
      formatHouseholdLogDesc(auditedHousehold, exists ? 'update' : 'create'),
      auditedHousehold.templeId,
      operator,
      deviceInfo,
      diffs,
      exists ? existing : undefined,
      auditedHousehold
    );

    setHouseholds((prev) => {
      if (exists) {
        return prev.map((h) => (h.id === household.id ? auditedHousehold : h));
      } else {
        return [auditedHousehold, ...prev];
      }
    });
    if (creating) onCreated?.(auditedHousehold.id);
  };

  const handleBatchUpdateHouseholds = (updatedList: Household[], description?: string) => {
    const existingMap = new Map(households.map((h) => [h.id, h]));

    // 実際に差分のある世帯のみ抽出（変更のない無関係な世帯を二重除外）
    const actuallyChangedList = updatedList.filter((h) => {
      const exist = existingMap.get(h.id);
      if (!exist) return true;
      // 実質的データに差分があるか比較
      return (
        (h.familyHead || '') !== (exist.familyHead || '') ||
        (h.postalCode || '') !== (exist.postalCode || '') ||
        (h.address || '') !== (exist.address || '') ||
        (h.phone || '') !== (exist.phone || '') ||
        (h.mobile || '') !== (exist.mobile || '') ||
        h.tanagyoMonthlyVisit !== exist.tanagyoMonthlyVisit ||
        (h.tanagyoDate || '') !== (exist.tanagyoDate || '') ||
        (h.tanagyoTimeSlot || '') !== (exist.tanagyoTimeSlot || '') ||
        (h.tanagyoPriestId || '') !== (exist.tanagyoPriestId || '') ||
        (h.tanagyoPriestName || '') !== (exist.tanagyoPriestName || '') ||
        h.tanagyoOrder !== exist.tanagyoOrder ||
        h.latitude !== exist.latitude ||
        h.longitude !== exist.longitude ||
        (h.tanagyoAddress || '') !== (exist.tanagyoAddress || '') ||
        (h.tanagyoNotes || '') !== (exist.tanagyoNotes || '') ||
        h.nenshiMonthlyVisit !== exist.nenshiMonthlyVisit ||
        h.nenshiMapNumber !== exist.nenshiMapNumber ||
        h.nenshiVisitOrder !== exist.nenshiVisitOrder ||
        (h.templeId || '') !== (exist.templeId || '') ||
        JSON.stringify(h) !== JSON.stringify(exist)
      );
    });

    if (actuallyChangedList.length === 0) {
      return;
    }

    recordHistory(description || `${actuallyChangedList.length}件の世帯情報を一括更新`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    const updateMap = new Map(
      actuallyChangedList.map((h) => {
        const exist = existingMap.get(h.id);
        const audited = withUpdateAudit(h, exist);
        const diffs = exist ? computeEntityDiff('household', exist, audited) : undefined;
        recordOperationLog(
          audited.id,
          'household',
          'update',
          formatHouseholdLogDesc(audited, 'update'),
          audited.templeId,
          operator,
          deviceInfo,
          diffs,
          exist,
          audited
        );
        return [h.id, audited];
      })
    );
    setHouseholds((prev) => {
      const nextList = prev.map((h) => updateMap.get(h.id) || h);
      saveJsonState('temple_households', nextList);
      syncStateRef.current.households = nextList;
      return nextList;
    });
  };

  const handleDeleteHousehold = async (id: string) => {
    const target = households.find((h) => h.id === id);
    try {
      const sheetId = JSON.parse(safeStorage.getItem('temple_google_sheet_info') || '{}').id;
      if (sheetId) await watchHouseholdDeletion(sheetId, id, target?.familyHead || id);
    } catch { alert('削除の確認記録を保存できませんでした。削除を中止しました。'); return; }
    reserveHousehold(id, target?.familyHead || id, true);
    recordHistory(`世帯「${target?.familyHead || id}」を削除`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordDeletedRecord(
      id,
      'household',
      formatHouseholdLogDesc(target || { id }, 'delete'),
      target?.templeId,
      'delete',
      operator,
      deviceInfo,
      target
    );

    setHouseholds((prev) => prev.filter((h) => h.id !== id));
    // Related records and their original household IDs are retained permanently.
  };

  // Handlers: Past Record CRUD
  const handleAddPastRecord = (record: PastRecord) => {
    if (!confirmDeletedHouseholdEdit([record.householdId])) return;
    recordHistory(`過去帳「${record.dharmaName || record.secularName || record.id}」を追加`);
    const audited = withCreationAudit(record);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      audited.id,
      'pastRecord',
      'create',
      formatPastRecordLogDesc(audited, 'create'),
      audited.templeId,
      operator,
      deviceInfo,
      undefined,
      undefined,
      audited
    );
    setPastRecords((prev) => [audited, ...prev]);
  };

  const handleBatchAddPastRecords = (records: PastRecord[], description?: string) => {
    if (!confirmDeletedHouseholdEdit(records.map(r => r.householdId))) return;
    recordHistory(description || `${records.length}件の過去帳（精霊）を一括追加`);
    const audited = records.map((r) => withCreationAudit(r));
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    audited.forEach((r) => {
      recordOperationLog(
        r.id,
        'pastRecord',
        'create',
        formatPastRecordLogDesc(r, 'create'),
        r.templeId,
        operator,
        deviceInfo,
        undefined,
        undefined,
        r
      );
    });
    setPastRecords((prev) => [...audited, ...prev]);
  };

  const handleUpdatePastRecord = (record: PastRecord) => {
    if (!confirmDeletedHouseholdEdit([record.householdId])) return;
    recordHistory(`過去帳「${record.dharmaName || record.secularName || record.id}」を更新`);
    const existing = pastRecords.find((r) => r.id === record.id);
    const audited = withUpdateAudit(record, existing);
    const diffs = existing ? computeEntityDiff('pastRecord', existing, audited) : undefined;
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      audited.id,
      'pastRecord',
      'update',
      formatPastRecordLogDesc(audited, 'update'),
      audited.templeId,
      operator,
      deviceInfo,
      diffs,
      existing,
      audited
    );
    setPastRecords((prev) => prev.map((r) => (r.id === record.id ? audited : r)));
  };

  const handleDeletePastRecord = (id: string) => {
    const target = pastRecords.find((r) => r.id === id);
    recordHistory(`過去帳「${target?.dharmaName || target?.secularName || id}」を削除`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordDeletedRecord(
      id,
      'pastRecord',
      formatPastRecordLogDesc(target || { id }, 'delete'),
      target?.templeId,
      'delete',
      operator,
      deviceInfo,
      target
    );
    setPastRecords((prev) => prev.filter((r) => r.id !== id));
  };

  // Create Memorial Service from Past Record Milestone
  const handleCreateMemorialFromPastRecord = (
    pastRecord: PastRecord,
    milestoneType: string,
    scheduledDate: string,
    noticeText?: string
  ) => {
    recordHistory(`年回忌法要「${pastRecord.dharmaName} ${milestoneType}」を作成`);

    const household = households.find((h) => h.id === pastRecord.householdId);
    const mainTempleId = temples.find((t) => t.isMain)?.id || 'temple-main';
    const targetTempleId = pastRecord.templeId || household?.templeId || (activeTempleId !== 'ALL' ? activeTempleId : mainTempleId);

    const rawService: MemorialService = {
      id: `MS-${Date.now()}`,
      templeId: targetTempleId,
      householdId: pastRecord.householdId,
      deceasedId: pastRecord.id,
      deceasedName: pastRecord.secularName,
      dharmaName: pastRecord.dharmaName,
      memorialType: milestoneType as any,
      scheduledDate,
      scheduledTime: '11:00',
      venue: '本堂',
      address: household?.address || '',
      status: noticeText ? '案内送付済' : '未入金',
      chiefMourner: household ? household.familyHead : pastRecord.householdHeadName,
      attendeeCount: 10,
      offeringAmount: 100000,
      noticeText: noticeText || '',
      notes: `${pastRecord.dharmaName} (${pastRecord.secularName}) ${milestoneType}法要`,
      receptionCheckedIn: false,
    };

    const newService = withCreationAudit(rawService);

    setMemorialServices((prev) => [newService, ...prev]);
    if (pastRecord.householdId) {
      setSelectedIdsForPrint([pastRecord.householdId]);
    } else if (pastRecord.householdHeadName) {
      const found = households.find(
        (h) => h.familyHead.includes(pastRecord.householdHeadName) || pastRecord.householdHeadName.includes(h.familyHead)
      );
      if (found) {
        setSelectedIdsForPrint([found.id]);
      }
    }
    if (noticeText) {
      setCustomPrintMessage(noticeText);
    }
    setActiveTab('print');
  };

  // Handlers: Memorial Services CRUD
  const handleAddService = (service: MemorialService) => {
    recordHistory(`法要「${service.notes || service.id}」を追加`);
    const auditedService = withCreationAudit(service);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      auditedService.id,
      'memorialService',
      'create',
      formatServiceLogDesc(auditedService, 'create'),
      auditedService.templeId,
      operator,
      deviceInfo,
      undefined,
      undefined,
      auditedService
    );
    setMemorialServices((prev) => [auditedService, ...prev]);
    
    // 塔婆ToDoの自動作成/同期
    setTempleTodos((prevTodos) =>
      syncTobaTodosList(auditedService, prevTodos, {
        pastRecords,
        temples,
        activeTempleId,
      })
    );

    if (service.scheduledDate) {
      setCalendarTargetDate(service.scheduledDate);
    }
    // 兼務寺の法要を予約した場合、カレンダー側でもその寺院の予定が表示されるようアクティブ寺院を連動
    if (service.templeId && activeTempleId !== 'ALL' && activeTempleId !== service.templeId) {
      setActiveTempleId(service.templeId);
    }
    setActiveTab('reservations');
  };

  const updateServiceTodos = (service: MemorialService, existing?: MemorialService) => {
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    // 塔婆ToDoの自動更新/同期
    const currentTodos = syncStateRef.current.templeTodos;
    const newTodos = syncTobaTodosList(service, currentTodos, {
      pastRecords,
      temples,
      activeTempleId,
      oldService: existing,
    });
    // 既存の塔婆ToDoが削除された場合（塔婆本数が0本に変更等）、削除履歴を記録
    if (newTodos.length < currentTodos.length) {
      const removedTodos = currentTodos.filter((ct) => !newTodos.some((nt) => nt.id === ct.id));
      if (removedTodos.length > 0) {
        const deletedTodoItems = removedTodos.map((t) => ({
          id: t.id,
          entityType: 'templeTodo' as const,
          label: formatTodoLogDesc(t, 'delete'),
          templeId: t.templeId,
        }));
        recordDeletedRecordsBatch(deletedTodoItems, operator, deviceInfo);
        refreshDeletedRecords();
      }
    }
    setTempleTodos(newTodos);
    saveJsonState('temple_todos', newTodos);
    syncStateRef.current.templeTodos = newTodos;
  };

  const handleUpdateService = (service: MemorialService) => {
    recordHistory(`法要「${service.notes || service.id}」を更新`);
    const existing = memorialServices.find((s) => s.id === service.id);
    const auditedService = withUpdateAudit(service, existing);
    const diffs = existing ? computeEntityDiff('memorialService', existing, auditedService) : undefined;
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      auditedService.id,
      'memorialService',
      'update',
      formatServiceLogDesc(auditedService, 'update'),
      auditedService.templeId,
      operator,
      deviceInfo,
      diffs,
      existing,
      auditedService
    );
    setMemorialServices((prev) => prev.map((s) => (s.id === service.id ? auditedService : s)));

    updateServiceTodos(auditedService, existing);
  };

  const handleDeleteService = (id: string) => {
    const existing = memorialServices.find((s) => s.id === id) || syncStateRef.current.memorialServices?.find((s) => s.id === id);
    recordHistory(`法要を削除`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordDeletedRecord(
      id,
      'memorialService',
      formatServiceLogDesc(existing || { id }, 'delete'),
      existing?.templeId,
      'delete',
      operator,
      deviceInfo,
      existing
    );

    // 関連する塔婆タスク・ToDoも連動して確実に特定
    const currentTodos = (templeTodos && templeTodos.length > 0) ? templeTodos : (syncStateRef.current.templeTodos || []);
    const targetDate = existing?.scheduledDate ? (normalizeDateInput(existing.scheduledDate) || existing.scheduledDate) : null;
    const prevDate = targetDate ? getPreviousDay(targetDate) : null;
    const dharma = existing?.dharmaName?.trim();
    const deceased = existing?.deceasedName?.trim();
    const cleanMourner = existing?.chiefMourner?.replace(/(家|様)+$/g, '').trim();

    const todosToDelete: TempleTodo[] = [];
    const remainingTodos: TempleTodo[] = [];

    currentTodos.forEach((t) => {
      // Explicit links take precedence over legacy household/date matching.
      const linkedServiceId = t.relatedServiceId || t.serviceId;
      if (linkedServiceId) {
        if (linkedServiceId === id) todosToDelete.push(t);
        else remainingTodos.push(t);
        return;
      }

      // 2. existingが存在し、塔婆作成・塔婆関連のタスクである場合
      if (existing) {
        const isTobaTask =
          t.category === '塔婆揮毫' ||
          t.category === '塔婆準備' ||
          t.category === '塔婆' ||
          t.title?.includes('塔婆作成') ||
          t.title?.includes('塔婆');

        if (isTobaTask) {
          // 日程が法要予定日またはその前日と一致
          const dateMatch = targetDate && (t.dueDate === targetDate || t.dueDate === prevDate);

          // 世帯が一致
          const householdMatch = existing.householdId && t.householdId && t.householdId === existing.householdId;

          // 戒名・俗名・施主名がタイトルやメモ、施主名と一致
          const nameMatch =
            (dharma && (t.title?.includes(dharma) || t.notes?.includes(dharma))) ||
            (deceased && (t.title?.includes(deceased) || t.notes?.includes(deceased))) ||
            (cleanMourner && (t.title?.includes(cleanMourner) || t.householdHeadName?.includes(cleanMourner) || t.notes?.includes(cleanMourner)));

          if (dateMatch && (householdMatch || nameMatch)) {
            todosToDelete.push(t);
            return;
          }
        }
      }

      remainingTodos.push(t);
    });

    // 削除対象ToDoの削除履歴（Tombstone）を同期的に記録
    if (todosToDelete.length > 0) {
      const deletedTodoItems = todosToDelete.map((t) => ({
        id: t.id,
        entityType: 'templeTodo' as const,
        label: t.title,
        templeId: t.templeId,
      }));
      recordDeletedRecordsBatch(deletedTodoItems, operator, deviceInfo);
    }

    refreshDeletedRecords();

    const nextMemorials = memorialServices.filter((s) => s.id !== id);
    setMemorialServices(nextMemorials);
    saveJsonState('temple_memorial_services', nextMemorials);
    syncStateRef.current.memorialServices = nextMemorials;

    setTempleTodos(remainingTodos);
    saveJsonState('temple_todos', remainingTodos);
    syncStateRef.current.templeTodos = remainingTodos;

    // Googleシート連携が有効な場合、法事予約シート、寺院ToDoシート、操作・削除履歴シートから即座に消去・更新
    const savedSheetInfo = safeStorage.getItem('temple_google_sheet_info');
    if (savedSheetInfo) {
      cleanWriteSpecificTablesToGoogleSheets(['法事予約', '予定・法要', '寺院ToDo', '操作・削除履歴']).catch((err) => {
        console.warn('Failed to clean write deleted service and toba todos to sheets:', err);
      });
    }
  };

  // Handlers: Temple Todos CRUD
  const handleAddTodo = (todo: TempleTodo) => {
    recordHistory(`タスク「${todo.title}」を追加`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    setTempleTodos((prev) => {
      const existing = prev.find((t) => t.id === todo.id);
      if (existing) {
        const audited = withUpdateAudit(todo, existing);
        const diffs = computeEntityDiff('templeTodo', existing, audited);
        recordOperationLog(
          audited.id,
          'templeTodo',
          'update',
          formatTodoLogDesc(audited, 'update'),
          audited.templeId,
          operator,
          deviceInfo,
          diffs,
          existing,
          audited
        );
        return prev.map((t) => (t.id === todo.id ? audited : t));
      }
      const audited = withCreationAudit(todo);
      recordOperationLog(
        audited.id,
        'templeTodo',
        'create',
        formatTodoLogDesc(audited, 'create'),
        audited.templeId,
        operator,
        deviceInfo,
        undefined,
        undefined,
        audited
      );
      return [audited, ...prev];
    });
  };

  const handleUpdateTodo = (todo: TempleTodo) => {
    recordHistory(`タスク「${todo.title}」を更新`);
    const existing = templeTodos.find((t) => t.id === todo.id);
    const audited = withUpdateAudit(todo, existing);
    const diffs = existing ? computeEntityDiff('templeTodo', existing, audited) : undefined;
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      audited.id,
      'templeTodo',
      'update',
      formatTodoLogDesc(audited, 'update'),
      audited.templeId,
      operator,
      deviceInfo,
      diffs,
      existing,
      audited
    );
    setTempleTodos((prev) => prev.map((t) => (t.id === todo.id ? audited : t)));
  };

  const handleDeleteTodo = (id: string) => {
    const target = templeTodos.find((t) => t.id === id) || syncStateRef.current.templeTodos?.find((t) => t.id === id);
    recordHistory(`タスクを削除`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordDeletedRecord(
      id,
      'templeTodo',
      formatTodoLogDesc(target || { id }, 'delete'),
      target?.templeId,
      'delete',
      operator,
      deviceInfo,
      target
    );
    refreshDeletedRecords();

    const nextTodos = templeTodos.filter((t) => t.id !== id);
    setTempleTodos(nextTodos);
    saveJsonState('temple_todos', nextTodos);
    syncStateRef.current.templeTodos = nextTodos;

    const savedSheetInfo = safeStorage.getItem('temple_google_sheet_info');
    if (savedSheetInfo) {
      cleanWriteSpecificTablesToGoogleSheets(['寺院ToDo', '操作・削除履歴']).catch((err) => {
        console.warn('Failed to clean write deleted todo to sheets:', err);
      });
    }
  };

  // Handlers: Family Members CRUD
  const handleAddFamilyMember = (member: FamilyMember) => {
    recordHistory(`家族「${member.name}」を追加`);
    const audited = withCreationAudit(member);
    const relatedHousehold = households.find((h) => h.id === member.householdId);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      audited.id,
      'familyMember',
      'create',
      formatFamilyMemberLogDesc(audited, 'create', relatedHousehold?.familyHead),
      relatedHousehold?.templeId,
      operator,
      deviceInfo,
      undefined,
      undefined,
      audited
    );
    setFamilyMembers((prev) => [audited, ...prev]);
  };

  const handleUpdateFamilyMember = (member: FamilyMember) => {
    recordHistory(`家族「${member.name}」を更新`);
    const existing = familyMembers.find((m) => m.id === member.id);
    const audited = withUpdateAudit(member, existing);
    const diffs = existing ? computeEntityDiff('familyMember', existing, audited) : undefined;
    const relatedHousehold = households.find((h) => h.id === member.householdId);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      audited.id,
      'familyMember',
      'update',
      formatFamilyMemberLogDesc(audited, 'update', relatedHousehold?.familyHead),
      relatedHousehold?.templeId,
      operator,
      deviceInfo,
      diffs,
      existing,
      audited
    );
    setFamilyMembers((prev) => prev.map((m) => (m.id === member.id ? audited : m)));
  };

  const handleDeleteFamilyMember = (id: string) => {
    const target = familyMembers.find((m) => m.id === id);
    const relatedHousehold = target ? households.find((h) => h.id === target.householdId) : undefined;
    recordHistory(`家族を削除`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordDeletedRecord(
      id,
      'familyMember',
      formatFamilyMemberLogDesc(target || { id }, 'delete', relatedHousehold?.familyHead),
      relatedHousehold?.templeId,
      'delete',
      operator,
      deviceInfo,
      target
    );
    setFamilyMembers((prev) => prev.filter((m) => m.id !== id));
  };

  // Handlers: Transactions CRUD
  const resolveTxTempleId = (tx: Partial<Transaction>): string => {
    const mainTempleId = mainTempleProfile?.id || 'temple-main';

    // 1. 紐付く世帯がある場合、世帯の所属寺院を最優先
    if (tx.householdId) {
      const hh = households.find((h) => h.id === tx.householdId);
      if (hh?.templeId) {
        return hh.templeId;
      }
      // 世帯IDプレフィックス (K0-, K1- など) からの推測
      const cleanHId = tx.householdId.trim().toUpperCase();
      const kMatch = cleanHId.match(/^K(\d+)-/);
      if (kMatch) {
        const kNum = parseInt(kMatch[1], 10);
        const nonMainTemples = temples.filter((t) => !t.isMain);
        if (nonMainTemples[kNum]) {
          return nonMainTemples[kNum].id;
        }
        if (nonMainTemples.length > 0) {
          return nonMainTemples[0].id;
        }
      }
    }

    // 2. 紐付く法要がある場合、法要の所属寺院
    if (tx.relatedServiceId) {
      const s = memorialServices.find((item) => item.id === tx.relatedServiceId);
      if (s?.templeId) {
        return s.templeId;
      }
    }

    // 3. 既に明示的に兼務寺院のtempleIdがセットされている場合
    if (tx.templeId && tx.templeId !== mainTempleId && tx.templeId !== 'temple-main') {
      return tx.templeId;
    }

    // 4. 明示的なtempleIdが指定されていればそれを使用
    if (tx.templeId) {
      return tx.templeId;
    }

    // 5. デフォルト寺院（合算時は本寺、個別時はactiveTempleId、全寺院表示時は本寺）
    return isAccountingCombined
      ? mainTempleId
      : (activeTempleId === 'ALL' ? mainTempleId : activeTempleId);
  };

  const handleAddTransaction = (transaction: Transaction) => {
    if (!confirmDeletedHouseholdEdit([transaction.householdId])) return;
    recordHistory(`出納「${transaction.notes || transaction.category}」を追加`);
    const resolvedTempleId = resolveTxTempleId(transaction);
    const normalizedDate = normalizeDateInput(transaction.date) || (transaction.date || '').replace(/-/g, '/');
    const txWithTemple: Transaction = {
      ...transaction,
      date: normalizedDate,
      templeId: resolvedTempleId,
    };
    const auditedTx = withCreationAudit(txWithTemple);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      auditedTx.id,
      'transaction',
      'create',
      formatTransactionLogDesc(auditedTx, 'create'),
      auditedTx.templeId,
      operator,
      deviceInfo,
      undefined,
      undefined,
      auditedTx
    );
    setTransactions((prev) => [auditedTx, ...prev]);
  };

  const handleAddBatchTransactions = (newTransactions: Transaction[]) => {
    if (!confirmDeletedHouseholdEdit(newTransactions.map(t => t.householdId))) return;
    if (newTransactions.length === 0) return;
    recordHistory(`出納「一括会計受付」${newTransactions.length}件を追加`);
    const auditedList = newTransactions.map((t) => {
      const resolvedTempleId = resolveTxTempleId(t);
      const normalizedDate = normalizeDateInput(t.date) || (t.date || '').replace(/-/g, '/');
      return withCreationAudit({
        ...t,
        date: normalizedDate,
        templeId: resolvedTempleId,
      });
    });
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    auditedList.forEach((auditedTx) => {
      recordOperationLog(
        auditedTx.id,
        'transaction',
        'create',
        formatTransactionLogDesc(auditedTx, 'create'),
        auditedTx.templeId,
        operator,
        deviceInfo,
        undefined,
        undefined,
        auditedTx
      );
    });
    setTransactions((prev) => {
      const nextTx = [...auditedList, ...prev];
      syncStateRef.current.transactions = nextTx;
      return nextTx;
    });
    // Reception clearing runs immediately after this handler. Let the ordinary
    // autosync capture both final states in one verified save.
  };

  const handleUpdateTransaction = (transaction: Transaction) => {
    if (!confirmDeletedHouseholdEdit([transaction.householdId])) return;
    recordHistory(`出納「${transaction.notes || transaction.category}」を更新`);
    const existing = transactions.find((t) => t.id === transaction.id);
    const auditedTx = withUpdateAudit(transaction, existing);
    const diffs = existing ? computeEntityDiff('transaction', existing, auditedTx) : undefined;
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      auditedTx.id,
      'transaction',
      'update',
      formatTransactionLogDesc(auditedTx, 'update'),
      auditedTx.templeId,
      operator,
      deviceInfo,
      diffs,
      existing,
      auditedTx
    );
    setTransactions((prev) => prev.map((t) => (t.id === transaction.id ? auditedTx : t)));
  };

  const handleDeleteTransaction = (id: string) => {
    const targetTx = transactions.find((t) => t.id === id);
    recordHistory(`出納レコードを削除`);
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordDeletedRecord(
      id,
      'transaction',
      formatTransactionLogDesc(targetTx || { id }, 'delete'),
      targetTx?.templeId,
      'delete',
      operator,
      deviceInfo,
      targetTx
    );
    const relatedSrvId = targetTx?.relatedServiceId;

    const nextTransactions = transactions.filter((t) => t.id !== id);
    setTransactions(nextTransactions);

    // If this transaction was linked to a memorial service, check if all transactions are deleted
    if (relatedSrvId) {
      const remainingForService = nextTransactions.filter(
        (t) => t.relatedServiceId === relatedSrvId
      );
      if (remainingForService.length === 0) {
        setMemorialServices((prev) =>
          prev.map((s) => {
            if (s.id === relatedSrvId) {
              const normDate = normalizeDateInput(s.scheduledDate) || s.scheduledDate;
              const todayIso = new Date().toISOString().slice(0, 10).replace(/-/g, '/');
              const newStatus = normDate > todayIso ? '法要前' : '未入金';
              return {
                ...s,
                status: newStatus,
                accountingRecorded: false,
                transactionId: undefined,
              };
            }
            return s;
          })
        );
      }
    }
  };

  // Handler: 監査ログからの差分復旧・レコード復元
  const handleRestoreFromLog = (entry: DeletedRecordEntry, fieldKey?: string): { success: boolean; message: string } => {
    const { entityType, id, actionType, beforeData, diffs } = entry;
    // Publish the exact restored snapshot before the immediate async export.
    const publish = (key: 'households' | 'pastRecords' | 'transactions' | 'memorialServices' | 'templeTodos', update: (items: any[]) => any[]) => {
      const next = update(syncStateRef.current[key]);
      syncStateRef.current = { ...syncStateRef.current, [key]: next };
      const setters = { households: setHouseholds, pastRecords: setPastRecords, transactions: setTransactions, memorialServices: setMemorialServices, templeTodos: setTempleTodos };
      setters[key](next);
      const keys = { households: 'temple_households', pastRecords: 'temple_past_records', transactions: 'temple_transactions', memorialServices: 'temple_memorial_services', templeTodos: 'temple_todos' };
      saveJsonState(keys[key], next);
    };
    const { operator, deviceInfo } = getCurrentOperatorInfo();

    // 1. 削除されたレコードの復旧
    if (actionType === 'delete' || actionType === 'batch_delete') {
      if (!beforeData) {
        return { success: false, message: 'この操作ログには復元用のデータが保存されていないため復帰できません。' };
      }
      const cleanBefore = JSON.parse(JSON.stringify(beforeData));

      switch (entityType) {
        case 'household': {
          const audited = withUpdateAudit(cleanBefore);
          publish('households', (prev) => {
            if (prev.some((h) => h.id === audited.id)) {
              return prev.map((h) => (h.id === audited.id ? audited : h));
            }
            return [audited, ...prev];
          });
          recordOperationLog(
            audited.id,
            'household',
            'restore',
            `【復元】削除された世帯「${audited.familyHead || audited.id}」を復元`,
            audited.templeId,
            operator,
            deviceInfo
          );
          cleanWriteSpecificTablesToGoogleSheets(['檀家名簿', '家族構成', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `世帯「${audited.familyHead || audited.id}」を復元しました。` };
        }
        case 'pastRecord': {
          const audited = withUpdateAudit(cleanBefore);
          publish('pastRecords', (prev) => {
            if (prev.some((r) => r.id === audited.id)) {
              return prev.map((r) => (r.id === audited.id ? audited : r));
            }
            return [audited, ...prev];
          });
          recordOperationLog(
            audited.id,
            'pastRecord',
            'restore',
            `【復元】削除された過去帳「${audited.dharmaName || audited.secularName || audited.id}」を復元`,
            audited.templeId,
            operator,
            deviceInfo
          );
          cleanWriteSpecificTablesToGoogleSheets(['過去帳', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `過去帳「${audited.dharmaName || audited.secularName || audited.id}」を復元しました。` };
        }
        case 'transaction': {
          const audited = withUpdateAudit(cleanBefore);
          publish('transactions', (prev) => {
            if (prev.some((t) => t.id === audited.id)) {
              return prev.map((t) => (t.id === audited.id ? audited : t));
            }
            return [audited, ...prev];
          });
          recordOperationLog(
            audited.id,
            'transaction',
            'restore',
            `【復元】削除された出納記録（${audited.category}）を復元`,
            audited.templeId,
            operator,
            deviceInfo
          );
          cleanWriteSpecificTablesToGoogleSheets(['出納・会計', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `出納記録を復元しました。` };
        }
        case 'memorialService': {
          const previous = syncStateRef.current.memorialServices.find(service => service.id === id);
          const audited = withUpdateAudit(cleanBefore);
          updateServiceTodos(audited, previous);
          publish('memorialServices', (prev) => {
            if (prev.some((s) => s.id === audited.id)) {
              return prev.map((s) => (s.id === audited.id ? audited : s));
            }
            return [audited, ...prev];
          });
          recordOperationLog(
            audited.id,
            'memorialService',
            'restore',
            `【復元】削除された法要予約「${audited.notes || audited.id}」を復元`,
            audited.templeId,
            operator,
            deviceInfo
          );
          cleanWriteSpecificTablesToGoogleSheets(['法事予約', '寺院ToDo', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `法要予約を復元しました。` };
        }
        case 'templeTodo': {
          const audited = withUpdateAudit(cleanBefore);
          publish('templeTodos', (prev) => {
            if (prev.some((t) => t.id === audited.id)) {
              return prev.map((t) => (t.id === audited.id ? audited : t));
            }
            return [audited, ...prev];
          });
          recordOperationLog(
            audited.id,
            'templeTodo',
            'restore',
            `【復元】削除されたToDo「${audited.title || audited.id}」を復元`,
            audited.templeId,
            operator,
            deviceInfo
          );
          cleanWriteSpecificTablesToGoogleSheets(['寺院ToDo', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `寺院ToDoを復元しました。` };
        }
        default:
          return { success: false, message: 'この種別の削除復元には対応していません。' };
      }
    }

    // 2. 新規作成の取り消し（作成されたレコードを削除）
    if (actionType === 'create' || actionType === 'batch_create') {
      switch (entityType) {
        case 'household': {
          const current = households.find((h) => h.id === id);
          if (!current) {
            return { success: false, message: 'このレコードは既に削除されているため取り消せません。' };
          }
          publish('households', (prev) => prev.filter((h) => h.id !== id));
          recordOperationLog(
            id,
            'household',
            'delete',
            `【取消】新規作成された世帯「${current.familyHead || id}」を取消（削除）`,
            current.templeId,
            operator,
            deviceInfo,
            undefined,
            current
          );
          cleanWriteSpecificTablesToGoogleSheets(['檀家名簿', '家族構成', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `世帯「${current.familyHead || id}」の新規作成を取り消しました。` };
        }
        case 'pastRecord': {
          const current = pastRecords.find((r) => r.id === id);
          if (!current) {
            return { success: false, message: 'このレコードは既に削除されているため取り消せません。' };
          }
          publish('pastRecords', (prev) => prev.filter((r) => r.id !== id));
          recordOperationLog(
            id,
            'pastRecord',
            'delete',
            `【取消】新規作成された過去帳「${current.dharmaName || current.secularName || id}」を取消（削除）`,
            current.templeId,
            operator,
            deviceInfo,
            undefined,
            current
          );
          cleanWriteSpecificTablesToGoogleSheets(['過去帳', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `過去帳「${current.dharmaName || current.secularName || id}」の新規作成を取り消しました。` };
        }
        case 'transaction': {
          const current = transactions.find((t) => t.id === id);
          if (!current) {
            return { success: false, message: 'このレコードは既に削除されているため取り消せません。' };
          }
          publish('transactions', (prev) => prev.filter((t) => t.id !== id));
          recordOperationLog(
            id,
            'transaction',
            'delete',
            `【取消】新規作成された出納記録（${current.category}）を取消（削除）`,
            current.templeId,
            operator,
            deviceInfo,
            undefined,
            current
          );
          cleanWriteSpecificTablesToGoogleSheets(['出納・会計', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `新規作成された出納記録の登録を取り消しました。` };
        }
        case 'memorialService': {
          const current = memorialServices.find((s) => s.id === id);
          if (!current) {
            return { success: false, message: 'このレコードは既に削除されているため取り消せません。' };
          }
          updateServiceTodos({ ...current, tobaCount: 0, tobaItems: [] }, current);
          publish('memorialServices', (prev) => prev.filter((s) => s.id !== id));
          recordOperationLog(
            id,
            'memorialService',
            'delete',
            `【取消】新規作成された法要予約「${current.notes || id}」を取消（削除）`,
            current.templeId,
            operator,
            deviceInfo,
            undefined,
            current
          );
          cleanWriteSpecificTablesToGoogleSheets(['法事予約', '寺院ToDo', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `新規作成された法要予約の登録を取り消しました。` };
        }
        case 'templeTodo': {
          const current = templeTodos.find((t) => t.id === id);
          if (!current) {
            return { success: false, message: 'このレコードは既に削除されているため取り消せません。' };
          }
          publish('templeTodos', (prev) => prev.filter((t) => t.id !== id));
          recordOperationLog(
            id,
            'templeTodo',
            'delete',
            `【取消】新規作成されたToDo「${current.title || id}」を取消（削除）`,
            current.templeId,
            operator,
            deviceInfo,
            undefined,
            current
          );
          cleanWriteSpecificTablesToGoogleSheets(['寺院ToDo', '操作・削除履歴']).catch(() => {});
          return { success: true, message: `新規作成された寺院ToDoの登録を取り消しました。` };
        }
        default:
          return { success: false, message: 'この種別の新規作成取消には対応していません。' };
      }
    }

    // 2. 変更・更新の差分復旧
    switch (entityType) {
      case 'household': {
        const current = households.find((h) => h.id === id);
        if (!current) {
          return { success: false, message: 'このレコードは削除されているため復帰できません。' };
        }
        const updated = { ...current };
        const restoredLabels: string[] = [];

        if (fieldKey) {
          const diff = diffs?.find((d) => d.field === fieldKey);
          if (diff) {
            (updated as any)[fieldKey] = diff.before;
            restoredLabels.push(diff.label);
          } else if (beforeData && beforeData[fieldKey] !== undefined) {
            (updated as any)[fieldKey] = beforeData[fieldKey];
            restoredLabels.push(fieldKey);
          }
        } else if (diffs && diffs.length > 0) {
          diffs.forEach((d) => {
            (updated as any)[d.field] = d.before;
            restoredLabels.push(d.label);
          });
        } else if (beforeData) {
          Object.keys(beforeData).forEach((k) => {
            if (k !== 'id' && !k.startsWith('created') && !k.startsWith('updated')) {
              (updated as any)[k] = beforeData[k];
            }
          });
          restoredLabels.push('全変更項目');
        }

        if (restoredLabels.length === 0) {
          return { success: false, message: '復元対象の差分項目が見つかりませんでした。' };
        }

        const audited = withUpdateAudit(updated, current);
        publish('households', (prev) => prev.map((h) => (h.id === id ? audited : h)));

        recordOperationLog(
          id,
          'household',
          'update',
          `【差分復元】世帯「${audited.familyHead || id}」の［${restoredLabels.join(', ')}］を以前の値に復元`,
          audited.templeId,
          operator,
          deviceInfo
        );
        cleanWriteSpecificTablesToGoogleSheets(['檀家名簿', '家族構成', '操作・削除履歴']).catch(() => {});
        return { success: true, message: `世帯「${audited.familyHead || id}」の［${restoredLabels.join(', ')}］を復元しました。` };
      }

      case 'pastRecord': {
        const current = pastRecords.find((r) => r.id === id);
        if (!current) {
          return { success: false, message: 'このレコードは削除されているため復帰できません。' };
        }
        const updated = { ...current };
        const restoredLabels: string[] = [];

        if (fieldKey) {
          const diff = diffs?.find((d) => d.field === fieldKey);
          if (diff) {
            (updated as any)[fieldKey] = diff.before;
            restoredLabels.push(diff.label);
          } else if (beforeData && beforeData[fieldKey] !== undefined) {
            (updated as any)[fieldKey] = beforeData[fieldKey];
            restoredLabels.push(fieldKey);
          }
        } else if (diffs && diffs.length > 0) {
          diffs.forEach((d) => {
            (updated as any)[d.field] = d.before;
            restoredLabels.push(d.label);
          });
        } else if (beforeData) {
          Object.keys(beforeData).forEach((k) => {
            if (k !== 'id' && !k.startsWith('created') && !k.startsWith('updated')) {
              (updated as any)[k] = beforeData[k];
            }
          });
          restoredLabels.push('全変更項目');
        }

        if (restoredLabels.length === 0) {
          return { success: false, message: '復元対象の差分項目が見つかりませんでした。' };
        }

        const audited = withUpdateAudit(updated, current);
        publish('pastRecords', (prev) => prev.map((r) => (r.id === id ? audited : r)));

        recordOperationLog(
          id,
          'pastRecord',
          'update',
          `【差分復元】過去帳「${audited.dharmaName || audited.secularName || id}」の［${restoredLabels.join(', ')}］を以前の値に復元`,
          audited.templeId,
          operator,
          deviceInfo
        );
        cleanWriteSpecificTablesToGoogleSheets(['過去帳', '操作・削除履歴']).catch(() => {});
        return { success: true, message: `過去帳「${audited.dharmaName || audited.secularName || id}」の［${restoredLabels.join(', ')}］を復元しました。` };
      }

      case 'transaction': {
        const current = transactions.find((t) => t.id === id);
        if (!current) {
          return { success: false, message: 'このレコードは削除されているため復帰できません。' };
        }
        const updated = { ...current };
        const restoredLabels: string[] = [];

        if (fieldKey) {
          const diff = diffs?.find((d) => d.field === fieldKey);
          if (diff) {
            (updated as any)[fieldKey] = diff.before;
            restoredLabels.push(diff.label);
          } else if (beforeData && beforeData[fieldKey] !== undefined) {
            (updated as any)[fieldKey] = beforeData[fieldKey];
            restoredLabels.push(fieldKey);
          }
        } else if (diffs && diffs.length > 0) {
          diffs.forEach((d) => {
            (updated as any)[d.field] = d.before;
            restoredLabels.push(d.label);
          });
        } else if (beforeData) {
          Object.keys(beforeData).forEach((k) => {
            if (k !== 'id' && !k.startsWith('created') && !k.startsWith('updated')) {
              (updated as any)[k] = beforeData[k];
            }
          });
          restoredLabels.push('全変更項目');
        }

        if (restoredLabels.length === 0) {
          return { success: false, message: '復元対象の差分項目が見つかりませんでした。' };
        }

        const audited = withUpdateAudit(updated, current);
        publish('transactions', (prev) => prev.map((t) => (t.id === id ? audited : t)));

        recordOperationLog(
          id,
          'transaction',
          'update',
          `【差分復元】出納「${audited.category}」の［${restoredLabels.join(', ')}］を以前の値に復元`,
          audited.templeId,
          operator,
          deviceInfo
        );
        cleanWriteSpecificTablesToGoogleSheets(['出納・会計', '操作・削除履歴']).catch(() => {});
        return { success: true, message: `出納レコードの［${restoredLabels.join(', ')}］を復元しました。` };
      }

      case 'memorialService': {
        const current = memorialServices.find((s) => s.id === id);
        if (!current) {
          return { success: false, message: 'このレコードは削除されているため復帰できません。' };
        }
        const updated = { ...current };
        const restoredLabels: string[] = [];

        if (fieldKey) {
          const diff = diffs?.find((d) => d.field === fieldKey);
          if (diff) {
            (updated as any)[fieldKey] = diff.before;
            restoredLabels.push(diff.label);
          } else if (beforeData && beforeData[fieldKey] !== undefined) {
            (updated as any)[fieldKey] = beforeData[fieldKey];
            restoredLabels.push(fieldKey);
          }
        } else if (diffs && diffs.length > 0) {
          diffs.forEach((d) => {
            (updated as any)[d.field] = d.before;
            restoredLabels.push(d.label);
          });
        } else if (beforeData) {
          Object.keys(beforeData).forEach((k) => {
            if (k !== 'id' && !k.startsWith('created') && !k.startsWith('updated')) {
              (updated as any)[k] = beforeData[k];
            }
          });
          restoredLabels.push('全変更項目');
        }

        if (restoredLabels.length === 0) {
          return { success: false, message: '復元対象の差分項目が見つかりませんでした。' };
        }

        const audited = withUpdateAudit(updated, current);
        updateServiceTodos(audited, current);
        publish('memorialServices', (prev) => prev.map((s) => (s.id === id ? audited : s)));

        recordOperationLog(
          id,
          'memorialService',
          'update',
          `【差分復元】法要予約「${audited.notes || id}」の［${restoredLabels.join(', ')}］を以前の値に復元`,
          audited.templeId,
          operator,
          deviceInfo
        );
        cleanWriteSpecificTablesToGoogleSheets(['法事予約', '寺院ToDo', '操作・削除履歴']).catch(() => {});
        return { success: true, message: `法要予約の［${restoredLabels.join(', ')}］を復元しました。` };
      }

      case 'templeTodo': {
        const current = templeTodos.find((t) => t.id === id);
        if (!current) {
          return { success: false, message: 'このレコードは削除されているため復帰できません。' };
        }
        const updated = { ...current };
        const restoredLabels: string[] = [];

        if (fieldKey) {
          const diff = diffs?.find((d) => d.field === fieldKey);
          if (diff) {
            (updated as any)[fieldKey] = diff.before;
            restoredLabels.push(diff.label);
          } else if (beforeData && beforeData[fieldKey] !== undefined) {
            (updated as any)[fieldKey] = beforeData[fieldKey];
            restoredLabels.push(fieldKey);
          }
        } else if (diffs && diffs.length > 0) {
          diffs.forEach((d) => {
            (updated as any)[d.field] = d.before;
            restoredLabels.push(d.label);
          });
        } else if (beforeData) {
          Object.keys(beforeData).forEach((k) => {
            if (k !== 'id' && !k.startsWith('created') && !k.startsWith('updated')) {
              (updated as any)[k] = beforeData[k];
            }
          });
          restoredLabels.push('全変更項目');
        }

        if (restoredLabels.length === 0) {
          return { success: false, message: '復元対象の差分項目が見つかりませんでした。' };
        }

        const audited = withUpdateAudit(updated, current);
        publish('templeTodos', (prev) => prev.map((t) => (t.id === id ? audited : t)));

        recordOperationLog(
          id,
          'templeTodo',
          'update',
          `【差分復元】ToDo「${audited.title || id}」の［${restoredLabels.join(', ')}］を以前の値に復元`,
          audited.templeId,
          operator,
          deviceInfo
        );
        cleanWriteSpecificTablesToGoogleSheets(['寺院ToDo', '操作・削除履歴']).catch(() => {});
        return { success: true, message: `ToDoの［${restoredLabels.join(', ')}］を復元しました。` };
      }

      default:
        return { success: false, message: 'このデータ種別の復元には対応していません。' };
    }
  };

  // Handlers: Sort & Exclude
  const handleSortChange = (key: any, order: 'asc' | 'desc') => {
    recordHistory(`世帯の並び順を変更 (${order === 'asc' ? '昇順' : '降順'})`);
    setHouseholdSortKey(key);
    setHouseholdSortOrder(order);
    safeStorage.setItem('household_sort_key', key);
    safeStorage.setItem('household_sort_order', order);
  };

  const handleToggleExcludeHousehold = (id: string) => {
    const willExclude = !excludedHouseholdIds.includes(id);
    recordHistory(willExclude ? '世帯を抽出外に設定' : '世帯を抽出外から解除');
    setExcludedHouseholdIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSaveTempleInfo = (info: TempleInfo) => {
    const id = info.id || 'temple-main';
    const previous = syncStateRef.current.temples.find(t => (t.id || 'temple-main') === id)
      || ((syncStateRef.current.templeInfo?.id || 'temple-main') === id ? syncStateRef.current.templeInfo : undefined);
    const stampedInfo = stampTempleUpdate(info, previous);
    if (stampedInfo === previous) return;
    recordHistory('寺院情報を変更');
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      stampedInfo.id || 'temple-main',
      'temple',
      'update',
      `寺院設定「${stampedInfo.name || '寺院情報'}」`,
      stampedInfo.id || 'temple-main',
      operator,
      deviceInfo
    );
    refreshDeletedRecords();
    setTempleInfo(stampedInfo);
    saveJsonState('temple_info', stampedInfo);
    syncStateRef.current.templeInfo = stampedInfo;
    setTemples((prev) => {
      const idx = prev.findIndex((t) => t.id === (info.id || 'temple-main'));
      let next: TempleProfile[];
      if (idx >= 0) {
        next = [...prev];
        next[idx] = { ...next[idx], ...stampedInfo };
      } else {
        next = [...prev, stampedInfo];
      }
      saveJsonState('temple_profiles_list', next);
      saveJsonState('temple_profiles', next);
      syncStateRef.current.temples = next;
      return next;
    });
    // Googleシートの寺院情報・寺院一覧テーブルを初期化・端末側レコードで置き換え
    cleanWriteSpecificTablesToGoogleSheets(['寺院情報', '寺院一覧（本寺・兼務）']);

    // データ無し起動直後の初回保存時のみ、データ取り込みウィザード移行ダイアログを表示
    if (isFirstSetupAfterEmptyStartupRef.current) {
      isFirstSetupAfterEmptyStartupRef.current = false;
      setIsFirstSetupAfterEmptyStartup(false);
      setShowPostEmptyImportPrompt(true);
    }
  };

  const handleSaveTemples = (updatedTemples: TempleProfile[], activeId?: string, deferSync = false) => {
    const previousTemples = syncStateRef.current.temples;
    const now = new Date();
    const stampedTemples = updatedTemples.map(t => stampTempleUpdate(t, previousTemples.find(p => p.id === t.id), now));
    const changed = stampedTemples.some(t => templeContentChanged(t, previousTemples.find(p => p.id === t.id)))
      || previousTemples.some(p => !stampedTemples.some(t => t.id === p.id));
    if (changed) recordHistory('寺院情報・兼務寺院設定を変更');
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    stampedTemples.forEach((t) => {
      const prevT = previousTemples.find((pt) => pt.id === t.id);
      if (!prevT) {
        recordOperationLog(
          t.id,
          'temple',
          'create',
          `寺院「${t.name || t.id}」を追加`,
          t.id,
          operator,
          deviceInfo
        );
      } else if (templeContentChanged(t, prevT)) {
        recordOperationLog(
          t.id,
          'temple',
          'update',
          `寺院「${t.name || t.id}」の設定を変更`,
          t.id,
          operator,
          deviceInfo
        );
      }
    });
    refreshDeletedRecords();
    setTemples(stampedTemples);
    saveJsonState('temple_profiles_list', stampedTemples);
    saveJsonState('temple_profiles', stampedTemples);
    syncStateRef.current.temples = stampedTemples;
    const targetId = activeId || activeTempleId;
    setActiveTempleId(targetId);
    safeStorage.setItem('active_temple_id', targetId);
    const main = stampedTemples.find((t) => t.isMain) || stampedTemples[0];
    if (main) {
      setTempleInfo(main);
      saveJsonState('temple_info', main);
      syncStateRef.current.templeInfo = main;
    }
    // Googleシートの寺院一覧・寺院情報テーブルを初期化・端末側レコードで置き換え
    if (changed && !deferSync) cleanWriteSpecificTablesToGoogleSheets(['寺院一覧（本寺・兼務）', '寺院情報']);

    // データ無し起動直後の初回保存時のみ、データ取り込みウィザード移行ダイアログを表示
    if (isFirstSetupAfterEmptyStartupRef.current) {
      isFirstSetupAfterEmptyStartupRef.current = false;
      setIsFirstSetupAfterEmptyStartup(false);
      setShowPostEmptyImportPrompt(true);
    }
  };

  const handleDeleteSubTemple = async (deletedTempleId: string) => {
    if (isSyncInProgressRef.current || isImportingRef.current || isCleanWritingRef.current) throw new Error('保存中です。完了してから削除してください。');
    const token = await getAccessToken();
    const sheetId = JSON.parse(safeStorage.getItem('temple_google_sheet_info') || '{}').id;
    if (!token || !sheetId) throw new Error('Googleシートと連携してから実行してください。');
    if ((await currentPageAudit()).length) throw new Error('この端末の保存完了を待ってから実行してください。');
    isCleanWritingRef.current = true;
    setMergeSaving(true);
    let client: Awaited<ReturnType<typeof maintenanceClient>> | undefined;
    let submitted = false;
    try {
      recordSyncReason('兼務寺院の一括削除');
      setMergeProgress('兼務寺院の削除のため、他端末の操作を停止しています');
      client = await maintenanceClient(sheetId);
      await client.prepareMerge(token);
      const deadline = Date.now()+60000;
      while (!await client.confirmMergeStopped(token)) {
        if (Date.now()>deadline) throw new Error('他端末の停止を確認できませんでした。削除は行っていません。');
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
      setMergeProgress('最新データから削除対象を確認しています');
      const remote = await importFromSheets(token,sheetId,{requireCompleteSchema:true,readOnly:true});
      const {next,counts,removed,temple} = removeSubsidiary(getSheetsPayload(remote),deletedTempleId);
      const detail=`名簿${counts.households}件・家族${counts.familyMembers}件・過去帳${counts.pastRecords}件・会計${counts.transactions}件・法要予約${counts.memorialServices}件・ToDo${counts.templeTodos}件・僧侶${counts.priests}件`;
      if (!window.confirm(`兼務寺院「${temple.name}」と関連データを完全削除します（削除済みの行も含みます）。\n${detail}\n実行しますか？`)) return;
      setMergeProgress('寺院と関連データの行を完全削除しています');
      await client.markMergeSubmitted(token);submitted=true;
      await client.purgeSubsidiary(token,deletedTempleId);
      setHouseholdReviews([]);
      setMergeProgress('削除結果を確認しています');
      const actual=await importFromSheets(token,sheetId,{requireCompleteSchema:true,readOnly:true});
      const remaining=removeSubsidiary({...getSheetsPayload(actual),temples:[...(actual.temples||[]),temple]},deletedTempleId);
      if(actual.temples.some(t=>t.id===deletedTempleId) || remaining.removed.length) throw new Error('関連データの削除結果を確認できません。操作停止を維持しています。');
      applyRemoteSheetsDataRef.current(actual,true);
      const accepted=getSheetsPayload(syncStateRef.current);
      await acknowledgeSheets(sheetId,accepted,getSheetsPayload(actual));
      writeSafetyRef.current.accept(sheetId,JSON.stringify(accepted));
      lastSyncedSignatureRef.current=computePayloadSignature(accepted);
      await client.finishMerge(token,true);client=undefined;
      setSyncStatus('synced');setSyncErrorMessage(null);
      setIsTempleModalOpen(false);
    } catch(error:any) {
      setSyncStatus('error');setSyncErrorMessage(error.message);throw error;
    } finally {
      if(client && !submitted) await client.finishMerge(token,false);
      isCleanWritingRef.current=false;setMergeSaving(false);
    }
  };

  const handleResetDatabase = async () => {
    try {
      // 1. Clear IndexedDB
      await idbClear();

      // 2. Clear localStorage
      safeStorage.clear();

      // 3. Clear Undo/Redo history
      clearHistory();

      // 4. Clear deleted records log
      clearDeletedRecordsLog();
      setDeletedRecords([]);

      // 5. Clear batch accounting cache
      clearBatchAccountingData();
      clearBatchAccountingEntries();
      setBatchAccountingData(null);

      // 6. Reset states to empty/default
      const defaultTemple: TempleProfile = {
        ...EMPTY_TEMPLE_INFO,
        id: 'temple-main',
        isMain: true,
        masterOptions: EMPTY_MASTER_OPTIONS,
      };
      const defaultTemples = [defaultTemple];

      pendingCleanImportRef.current = true;

      // 即時 syncStateRef.current もクリアして古い残余データのマージを防止
      syncStateRef.current = {
        templeInfo: defaultTemple,
        temples: defaultTemples,
        households: [],
        pastRecords: [],
        memorialServices: [],
        transactions: [],
        familyMembers: [],
        masterOptions: EMPTY_MASTER_OPTIONS,
        noticeTemplates: { higan: '', niibon: '' },
        templeTodos: [],
        templeMasterOptionsMap: { 'temple-main': EMPTY_MASTER_OPTIONS },
        priests: [],
        batchAccountingData: null,
        deletedRecords: [],
        disasterEvents: [],
      };

      setTemples(defaultTemples);
      setTempleInfo(defaultTemple);
      setActiveTempleId('temple-main');

      setHouseholds([]);
      setPastRecords([]);
      setTransactions([]);
      setMemorialServices([]);
      setTempleTodos([]);
      setFamilyMembers([]);
      setDisasterEvents([]);
      saveDisasterMemorialEvents([], false);

      setMasterOptions(EMPTY_MASTER_OPTIONS);
      setTempleMasterOptionsMap({ 'temple-main': EMPTY_MASTER_OPTIONS });
      setExcludedHouseholdIds([]);
      setSelectedIdsForPrint([]);
      setEditingHousehold(null);
      setPriests([]);

      // 4. Save clean initial state to persistence
      saveJsonState('temple_info', defaultTemple);
      saveJsonState('temple_profiles_list', defaultTemples);
      saveJsonState('temple_households', []);
      saveJsonState('temple_past_records', []);
      saveJsonState('temple_transactions', []);
      saveJsonState('temple_memorial_services', []);
      saveJsonState('temple_todos', []);
      saveJsonState('temple_family_members', []);
      saveJsonState('temple_master_options', EMPTY_MASTER_OPTIONS);
      saveJsonState('temple_master_options_map', { 'temple-main': EMPTY_MASTER_OPTIONS });
      saveJsonState('temple_excluded_households', []);
      saveJsonState('temple_selected_print_ids', []);
      saveJsonState('temple_priests', []);
      await idbRemove('temple_safety_snapshot');
      await idbRemove('temple_backup_before_sync');
      safeStorage.removeItem('temple_safety_snapshot');
      safeStorage.removeItem('temple_backup_before_sync');

      recordHistory('データベース完全初期化（全データ消去・マスタ完全クリア）');
      setIsTempleModalOpen(false);
    } catch (err) {
      console.error('Failed to reset database:', err);
      alert('データベース初期化中にエラーが発生しました。');
    }
  };

  const handleSelectTemple = (templeId: string) => {
    setActiveTempleId(templeId);
    safeStorage.setItem('active_temple_id', templeId);
    // 寺院切り替えはUI上の表示フィルタ切替のみ。
    // データ連携（Google同期等）やデータベース更新（setTempleInfo）は一切実行しない。
  };

  const handleTabChange = (newTab: string) => {
    setActiveTab(newTab);
    // 合算表示は「過去帳」「法事予約カレンダー」のみ許可。檀家名簿・会計管理・印刷では合算不可のため本寺に切り替える
    const isAllowedMerged = 
      newTab === 'kakocho' || 
      newTab === 'daily_memorial' || 
      newTab === 'reservations' || 
      newTab === 'memorial';

    if (!isAllowedMerged && activeTempleId === 'ALL') {
      const defaultTempleId = temples[0]?.id || 'temple-main';
      setActiveTempleId(defaultTempleId);
      safeStorage.setItem('active_temple_id', defaultTempleId);
    }
  };

  const handleSaveMasterOptions = (
    options: MasterOptions,
    targetTempleId?: string,
    allMap?: Record<string, MasterOptions>,
    deferSync = false
  ) => {
    const current = syncStateRef.current;
    const unchanged = allMap && Object.keys(allMap).length > 0
      ? templeValueKey(allMap) === templeValueKey(current.templeMasterOptionsMap)
      : templeValueKey(options) === templeValueKey(targetTempleId
        ? current.templeMasterOptionsMap[targetTempleId] : current.masterOptions);
    if (unchanged) return;
    recordHistory('マスタ設定（区分・勘定科目）を変更');

    if (allMap && Object.keys(allMap).length > 0) {
      setTempleMasterOptionsMap(allMap);
      saveJsonState('temple_master_options_map', allMap);
      syncStateRef.current.templeMasterOptionsMap = allMap;
      const currentActive = targetTempleId || activeTempleId;
      const targetOpt = allMap[currentActive] || allMap['temple-main'] || allMap[temples[0]?.id || 'temple-main'] || options;
      setMasterOptions(targetOpt);
      saveJsonState('temple_master_options', targetOpt);
      syncStateRef.current.masterOptions = targetOpt;
    } else if (targetTempleId) {
      setTempleMasterOptionsMap((prev) => {
        const next = { ...prev, [targetTempleId]: options };
        saveJsonState('temple_master_options_map', next);
        syncStateRef.current.templeMasterOptionsMap = next;
        return next;
      });
      if (targetTempleId === activeTempleId || targetTempleId === 'temple-main' || targetTempleId === temples[0]?.id) {
        setMasterOptions(options);
        saveJsonState('temple_master_options', options);
        syncStateRef.current.masterOptions = options;
      }
    } else {
      setMasterOptions(options);
      saveJsonState('temple_master_options', options);
      syncStateRef.current.masterOptions = options;
    }

    const { operator, deviceInfo } = getCurrentOperatorInfo();
    recordOperationLog(
      targetTempleId || activeTempleId || 'master-main',
      'master',
      'update',
      'マスタ設定（区分・勘定科目）を変更',
      targetTempleId || activeTempleId || (temples[0]?.id || 'temple-main'),
      operator,
      deviceInfo
    );
    refreshDeletedRecords();

    // Googleシートのマスタテーブルおよび操作・削除履歴テーブルを初期化して端末側のレコードで置き換え
    if (!deferSync) cleanWriteSpecificTablesToGoogleSheets(['マスタ', '操作・削除履歴']);
  };

  const handleSaveTempleConfiguration = (profiles: TempleProfile[], activeId: string, options: MasterOptions, map: Record<string, MasterOptions>, nextPriests: Priest[]) => {
    // Publish one local configuration; the regular autosave owns serialization,
    // acknowledgement, and the next pass for edits made while a save is in flight.
    handleSaveTemples(profiles, activeId, true);
    handleSaveMasterOptions(options, activeId, map, true);
    handleSavePriests(nextPriests, true);
  };

  const handleSaveNoticeTemplates = (
    t?: NoticeTemplateItem[] | { higan: string; niibon: string },
    logDetail?: { action?: 'create' | 'update' | 'delete'; label?: string; id?: string }
  ) => {
    recordHistory('案内文テンプレートを変更');
    const { operator, deviceInfo } = getCurrentOperatorInfo();
    const action = logDetail?.action || 'update';
    const label = logDetail?.label || '案内文テンプレートの設定を保存・更新';
    const logId = logDetail?.id || 'notice-template';
    recordOperationLog(
      logId,
      'noticeTemplate',
      action,
      label,
      activeTempleId !== 'ALL' ? activeTempleId : (temples[0]?.id || 'temple-main'),
      operator,
      deviceInfo
    );
    refreshDeletedRecords();

    if (Array.isArray(t)) {
      saveNoticeTemplates(t);
      const updated = getSavedNoticeTemplates();
      setNoticeTemplates(updated);
      syncStateRef.current.noticeTemplates = updated;
    } else if (t) {
      setNoticeTemplates(t);
      saveNoticeTemplates(t);
      syncStateRef.current.noticeTemplates = t;
    } else {
      const updated = getSavedNoticeTemplates();
      setNoticeTemplates(updated);
      syncStateRef.current.noticeTemplates = updated;
    }
    // Googleシートの案内文テンプレートテーブルおよび操作・削除履歴テーブルを初期化して端末側のテンプレートで置き換え
    cleanWriteSpecificTablesToGoogleSheets(['案内文テンプレート', '操作・削除履歴']);
  };

  setMaintenanceLocalStatus(() => {
    if (!isInitialLoaded || isStartupLauncherOpenRef.current) return 'アプリの準備中';
    if (isSyncInProgressRef.current || isCleanWritingRef.current || isImportingRef.current) return '同期・読込中';
    if (mergeSaving || householdReviews.length || householdReviewBusy) return '競合・復帰の確認中';
    const payload = getSheetsPayload({ ...syncStateRef.current, deletedRecords: loadDeletedRecordsLog() });
    if (writeSafetyRef.current.hasPending(JSON.stringify(payload))) return '未保存の編集があります';
    if (syncStatus !== 'synced') return '正常な同期の確認待ち';
    return '';
  });
  const handleMaintenanceResume = async () => {
    const mergeInfo = JSON.parse(safeStorage.getItem('temple_google_sheet_info') || '{}');
    if (mergeInfo.id) {
      const client = await maintenanceClient(mergeInfo.id);
      if (client.ownsMerge) { const token = await getAccessToken(); if (!token) throw new Error('データ連携から再ログインしてください。'); await syncWithGoogleDriveRef.current(token, mergeInfo.id); await client.finishMerge(token, true); return; }
    }
    // The launcher contains initial/default data, never an editable merge source.
    // Its Google-link action performs the normal complete, read-only startup.
    if (isStartupLauncherOpenRef.current || !isInitialLoaded) return;
    const info = JSON.parse(safeStorage.getItem('temple_google_sheet_info') || '{}');
    const token = await getAccessToken();
    if (!token || !info.id) throw new Error('データ連携から再ログインしてください。');
    if (isSyncInProgressRef.current || isCleanWritingRef.current || isImportingRef.current) return;
    const pending = await pendingAudit();
    const uncertain = await idbGet('row-sync-pending-v1:' + info.id);
    const signature = JSON.stringify(getSheetsPayload({ ...syncStateRef.current, deletedRecords: loadDeletedRecordsLog() }));
    if (writeSafetyRef.current.baseline === null || writeSafetyRef.current.hasPending(signature) || pending.length || uncertain) {
      writeSafetyRef.current.block();
      setSyncStatus('error');
      const message = '整理後の自動読込を停止しました。端末に未送信または未確認の変更があるため、操作履歴の「今すぐ同期」から確認してください。';
      setSyncErrorMessage(message);
      throw new Error(message);
    }
    // All participating devices acknowledged an unchanged, saved snapshot.
    // Compaction changes remote history/row positions, not local business edits.
    // Never run a merge or write as a side effect of finishing maintenance.
    await syncWithGoogleDriveRef.current(token, info.id, true);
  };
  const maintenancePanel = <HistoryMaintenancePanel mergeActive={mergeSaving} open={isHistoryMaintenanceOpen} onClose={() => setIsHistoryMaintenanceOpen(false)} onCountChange={setSheetHistoryCount} enabled={!!safeStorage.getItem('temple_google_sheet_info')} onResume={handleMaintenanceResume} />;

  const reconnectRequired = /有効期限|再ログイン/.test(syncErrorMessage || '');
  const syncErrorBanner = syncStatus === 'error' || reconnectRequired ? (
    <div role="alert" className="bg-red-50 text-red-800 border-b border-red-200 p-3 font-sans text-sm shrink-0">
      <strong>{reconnectRequired ? '接続の有効期限が切れました：' : '同期エラー：'}</strong>{reconnectRequired ? '未保存の編集は保持しています。再接続すると比較・統合して同期を再開します。' : syncErrorMessage || '詳細を取得できませんでした。データ連携画面で接続状態を確認してください。'}
      {reconnectRequired && <button type="button" disabled={isManualSyncPending || syncStatus === 'syncing'} onClick={() => handleManualSync(true)} className="ml-3 mt-2 sm:mt-0 border border-[#8C2D19] bg-[#8C2D19] px-4 py-2 font-bold text-white disabled:opacity-50 disabled:cursor-not-allowed">{isManualSyncPending ? '再接続中…' : '再接続'}</button>}
    </div>
  ) : null;

  if (viewMode === 'mobile') {
    return (
      <>
        {syncErrorBanner}
        {maintenancePanel}
        <DeletedHouseholdReviewDialog review={mergeSaving ? undefined : householdReviews[0]} busy={householdReviewBusy} error={householdReviewError} onChoose={handleHouseholdReview} />
        {/* Startup Launcher Modal (Available on mobile launch / manual trigger) */}
      {mergeSaving && <MergeProgress stage={mergeProgress} reason={readSyncReason()} />}
        <StartupLauncher
          isOpen={isStartupLauncherOpen}
          onStartWithEmpty={handleStartWithEmpty}
          onStartWithTutorial={handleStartWithTutorial}
          onStartWithFile={handleStartWithFile}
          onStartWithGoogleSheets={handleStartWithGoogleSheets}
          onCancelLoading={() => setIsStartupLoading(false)}
          isLoading={isStartupLoading}
          loadingMessage={startupLoadingMsg}
          isSharedInvite={!!sharedInviteSheetId}
        />

        <MobileApp
          syncCompletionNotice={syncCompletionNotice}
          transactions={transactions}
          templeInfo={activeTempleInfo}
          temples={temples}
          activeTempleId={activeTempleId}
          onSelectTemple={handleSelectTemple}
          households={activeHouseholds}
          allHouseholds={households}
          pastRecords={activePastRecords}
          allPastRecords={pastRecords}
          memorialServices={activeMemorialServices}
          allMemorialServices={memorialServices}
          templeTodos={activeTempleTodos}
          priests={priests}
          masterOptions={activeMasterOptions}
          onSaveHousehold={handleSaveHousehold}
          onDeleteHousehold={handleDeleteHousehold}
          onSavePastRecord={(record) => {
            const exists = pastRecords.some((p) => p.id === record.id);
            if (exists) {
              handleUpdatePastRecord(record);
            } else {
              handleAddPastRecord(record);
            }
          }}
          onDeletePastRecord={handleDeletePastRecord}
          onBatchAddPastRecords={handleBatchAddPastRecords}
          onSaveService={(service) => {
            const exists = memorialServices.some((s) => s.id === service.id);
            if (exists) {
              handleUpdateService(service);
            } else {
              handleAddService(service);
            }
          }}
          onDeleteService={handleDeleteService}
          onSaveTodo={(todo) => {
            const exists = templeTodos.some((t) => t.id === todo.id);
            if (exists) {
              handleUpdateTodo(todo);
            } else {
              handleAddTodo(todo);
            }
          }}
          onDeleteTodo={handleDeleteTodo}
          onSwitchToDesktop={() => handleSetViewMode('desktop')}
          onOpenGoogleSheetsModal={() => setIsGoogleSheetsModalOpen(true)}
          onAddTransaction={handleAddTransaction}
          syncStatus={syncStatus}
          lastSyncTime={lastSyncTime}
          onTriggerManualSync={handleManualSync}
        />

        {/* Google Sheets Sync Modal available in mobile mode */}
        <GoogleSheetsModal
          isOpen={isGoogleSheetsModalOpen}
          onClose={() => setIsGoogleSheetsModalOpen(false)}
          syncStatus={syncStatus}
          lastSyncTime={lastSyncTime}
          syncErrorMessage={syncErrorMessage}
          isSharedMode={isSharedMode}
          sharedSheetId={sharedInviteSheetId}
          onResetToInitialStartup={handleResetToInitialStartup}
          onTriggerManualSync={handleManualSync}
          onPullFromSheets={handlePullFromSheets}
          onSyncWithGoogleDrive={syncWithGoogleDrive}
          onCleanWriteToSheets={cleanWriteToGoogleSheets}
          onResetAndCleanImport={handleResetAndCleanImportFromSheets}
          onDisconnect={handleDisconnectGoogle}
          onExportExcel={handleExportExcel}
          onImportExcel={handleImportExcel}
          onOpenImportModal={() => handleOpenImportModal('household')}
          onRestoreBackup={handleRestoreFromBackup}
          onResetDatabase={handleResetDatabase}
          temples={temples}
          templeInfo={templeInfo}
          households={households}
          activeTempleId={activeTempleId}
        />

        {/* Google Sheets Undo Interrupt Modal */}
        <GoogleSheetsUndoInterruptModal
          isOpen={isGoogleSheetsUndoInterruptOpen}
          onClose={() => setIsGoogleSheetsUndoInterruptOpen(false)}
          onConfirm={handleConfirmUndoInterrupt}
          actionType={undoInterruptAction}
        />

        {/* Operation History / Google Sheets Log Modal for Mobile */}
        <OperationHistoryModal
          onOpenMaintenance={() => setIsHistoryMaintenanceOpen(true)}
          isOpen={isOperationHistoryModalOpen}
          onClose={() => setIsOperationHistoryModalOpen(false)}
          deletedRecords={deletedRecords}
          onTriggerManualSync={handleManualSync}
          isSyncing={syncStatus === 'syncing' || isManualSyncPending}
          syncErrorMessage={syncErrorMessage}
          spreadsheetUrl={(() => {
            const info = safeStorage.getItem('temple_google_sheet_info');
            if (!info) return null;
            try {
              return JSON.parse(info).url;
            } catch {
              return null;
            }
          })()}
          isGoogleConnected={syncStatus !== 'disconnected'}
        />
      </>
    );
  }

  return (
    <div className={`bg-[#F9F7F2] text-[#2D2D2D] font-serif flex flex-col selection:bg-[#D4AF37] selection:text-[#1A1A1A] ${
      activeTab === 'households' ? 'h-screen overflow-hidden' : 'min-h-screen'
    }`}>
      {syncErrorBanner}
      {maintenancePanel}
      {/* Startup Launcher Modal (Available on desktop launch / manual trigger) */}
      <DeletedHouseholdReviewDialog review={mergeSaving ? undefined : householdReviews[0]} busy={householdReviewBusy} error={householdReviewError} onChoose={handleHouseholdReview} />
      {mergeSaving && <MergeProgress stage={mergeProgress} reason={readSyncReason()} />}
      <StartupLauncher
        isOpen={isStartupLauncherOpen}
        onStartWithEmpty={handleStartWithEmpty}
        onStartWithTutorial={handleStartWithTutorial}
        onStartWithFile={handleStartWithFile}
        onStartWithGoogleSheets={handleStartWithGoogleSheets}
        onCancelLoading={() => setIsStartupLoading(false)}
        isLoading={isStartupLoading}
        loadingMessage={startupLoadingMsg}
        isSharedInvite={!!sharedInviteSheetId}
      />

      {/* Header */}
      <Header
        syncCompletionNotice={syncCompletionNotice}
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        templeInfo={activeTempleInfo}
        temples={temples}
        activeTempleId={activeTempleId}
        onSelectTemple={handleSelectTemple}
        onOpenTempleModal={() => handleOpenTempleModal('basic')}
        onOpenMasterModal={() => handleOpenTempleModal('master')}
        onOpenAddHouseholdModal={() => {
          setEditingHousehold(null);
          setIsHouseholdModalOpen(true);
        }}
        onOpenGoogleSheetsModal={() => setIsGoogleSheetsModalOpen(true)}
        historyNeedsMaintenance={(sheetHistoryCount ?? 0) > 2000}
        onOpenOperationHistory={() => {
          setIsOperationHistoryModalOpen(true);
          if ((sheetHistoryCount ?? 0) > 2000) setIsHistoryMaintenanceOpen(true);
        }}
        onOpenImportModal={handleOpenImportModal}
        syncStatus={syncStatus}
        lastSyncTime={lastSyncTime}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={handleRequestUndo}
        onRedo={handleRequestRedo}
        undoDescription={undoDescription}
        redoDescription={redoDescription}
        onSwitchToMobile={() => handleSetViewMode('mobile')}
      />

      {/* Main Container */}
      <main className={`max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex-1 w-full ${
        activeTab === 'households'
          ? 'py-1.5 sm:py-2 flex flex-col min-h-0 overflow-hidden'
          : 'py-3.5 sm:py-4'
      }`}>
        {activeTab === 'households' && (
          <HouseholdList
            households={activeHouseholds}
            pastRecords={activePastRecords}
            transactions={activeTransactions}
            masterOptions={activeMasterOptions}
            templeName={activeTempleInfo.name}
            templeInfo={activeTempleInfo}
            temples={temples}
            activeTempleId={activeTempleId}
            priests={priests}
            onAddTransaction={handleAddTransaction}
            onUpdateTransaction={handleUpdateTransaction}
            onDeleteTransaction={handleDeleteTransaction}
            onOpenAddModal={() => {
              setEditingHousehold(null);
              setIsHouseholdModalOpen(true);
            }}
            onEditHousehold={handleSaveHousehold}
            onBatchUpdateHouseholds={handleBatchUpdateHouseholds}
            onDeleteHousehold={handleDeleteHousehold}
            onAddPastRecord={handleAddPastRecord}
            onBatchAddPastRecords={handleBatchAddPastRecords}
            onUpdatePastRecord={handleUpdatePastRecord}
            onDeletePastRecord={handleDeletePastRecord}
            onCreateMemorialService={handleCreateMemorialFromPastRecord}
            memorialServices={activeMemorialServices}
            familyMembers={activeFamilyMembers}
            onAddService={handleAddService}
            onAddTodo={handleAddTodo}
            selectedIdsForPrint={selectedIdsForPrint}
            setSelectedIdsForPrint={setSelectedIdsForPrint}
            onNavigateToPrint={() => setActiveTab('print')}
            onOpenImportModal={() => handleOpenImportModal('household')}
            externalSortKey={householdSortKey as any}
            externalSortOrder={householdSortOrder}
            onSortChange={handleSortChange}
            externalExcludedIds={excludedHouseholdIds}
            onToggleExcludeHousehold={handleToggleExcludeHousehold}
            onRecordHistory={recordHistory}
          />
        )}

        {activeTab === 'kakocho' && (
          <KakochoList
            key={kakochoNavKey}
            pastRecords={activePastRecords}
            allPastRecords={pastRecords}
            households={activeHouseholds}
            allHouseholds={households}
            templeInfo={activeTempleInfo}
            temples={temples}
            activeTempleId={activeTempleId}
            memorialServices={activeMemorialServices}
            initialTab={kakochoInitialTab}
            initialMilestoneSubMode={kakochoMilestoneSubMode}
            targetScrollDate={kakochoTargetDate}
            onAddPastRecord={handleAddPastRecord}
            onUpdatePastRecord={handleUpdatePastRecord}
            onDeletePastRecord={handleDeletePastRecord}
            onCreateMemorialService={handleCreateMemorialFromPastRecord}
            onAddService={handleAddService}
            onAddTodo={handleAddTodo}
            onSaveNoticeTemplates={handleSaveNoticeTemplates}
            onOpenImportModal={(target) => handleOpenImportModal(target || 'past_record')}
            setSelectedIdsForPrint={setSelectedIdsForPrint}
            onUpdateMilestoneTargets={handleUpdateMilestoneTargets}
            onNavigateToPrint={(selectedIds) => {
              if (selectedIds && selectedIds.length > 0) {
                setSelectedIdsForPrint(selectedIds);
              }
              setActiveTab('print');
            }}
          />
        )}

        {(activeTab === 'reservations' || activeTab === 'memorial') && (
          <ReservationCalendarManager
            memorialServices={memorialServices}
            households={households}
            pastRecords={pastRecords}
            templeInfo={activeTempleInfo}
            temples={temples}
            activeTempleId="ALL"
            transactions={transactions}
            templeTodos={templeTodos}
            priests={priests}
            masterOptions={activeMasterOptions}
            templeMasterOptionsMap={templeMasterOptionsMap}
            targetDate={calendarTargetDate}
            onAddService={handleAddService}
            onUpdateService={handleUpdateService}
            onDeleteService={handleDeleteService}
            onAddTransaction={handleAddTransaction}
            onAddBatchTransactions={handleAddBatchTransactions}
            onDeleteTransaction={handleDeleteTransaction}
            onAddTodo={handleAddTodo}
            onUpdateTodo={handleUpdateTodo}
            onDeleteTodo={handleDeleteTodo}
            onUpdateHousehold={handleSaveHousehold}
            onBatchUpdateHouseholds={handleBatchUpdateHouseholds}
            onNavigateToYearlyMilestones={handleNavigateToYearlyMilestones}
            onNavigateToPrintWithNotice={(householdId, noticeText) => {
              setSelectedIdsForPrint([householdId]);
              setCustomPrintMessage(noticeText);
              setActiveTab('print');
            }}
          />
        )}

        {activeTab === 'print' && (
          <PrintEngine
            households={sortedHouseholdsForPrint.length > 0 ? sortedHouseholdsForPrint : activeHouseholds}
            templeInfo={activeTempleInfo}
            temples={temples}
            activeTempleId={activeTempleId}
            initialSelectedHouseholdIds={selectedIdsForPrint}
            initialCustomMessage={customPrintMessage}
            onSaveNoticeTemplates={handleSaveNoticeTemplates}
            milestoneTargetsMap={milestoneTargetsMap}
            milestonePeriodLabel={milestonePeriodLabel}
          />
        )}

        {activeTab === 'accounting' && (
          <AccountingManager
            transactions={activeTransactions}
            households={accountingHouseholds}
            templeInfo={accountingTempleInfo}
            masterOptions={accountingMasterOptions}
            batchAccountingData={batchAccountingData}
            onSaveBatchAccountingData={handleSaveBatchAccountingData}
            onAddTransaction={handleAddTransaction}
            onAddBatchTransactions={handleAddBatchTransactions}
            onUpdateTransaction={handleUpdateTransaction}
            onDeleteTransaction={handleDeleteTransaction}
            onOpenImportModal={(target) => handleOpenImportModal(target || 'accounting')}
            onSyncTransactions={setTransactions}
          />
        )}

        {activeTab === 'daily_memorial' && (
          <KakochoList
            pastRecords={activePastRecords}
            allPastRecords={pastRecords}
            households={activeHouseholds}
            allHouseholds={households}
            templeInfo={activeTempleInfo}
            temples={temples}
            activeTempleId={activeTempleId}
            onAddPastRecord={handleAddPastRecord}
            onUpdatePastRecord={handleUpdatePastRecord}
            onDeletePastRecord={handleDeletePastRecord}
            onCreateMemorialService={handleCreateMemorialFromPastRecord}
            onSaveNoticeTemplates={handleSaveNoticeTemplates}
            onOpenImportModal={(target) => handleOpenImportModal(target || 'past_record')}
            initialTab="daily"
          />
        )}
      </main>

      {/* Footer */}
      <footer className="no-print h-9 sm:h-10 bg-[#EBE7DF] border-t border-[#D1CEC7] px-6 sm:px-8 flex items-center justify-between text-[10px] uppercase tracking-widest font-sans font-bold text-[#777777] shrink-0 mt-auto">
        <div>TLS 1.3 暗号化連動中</div>
        <div>{activeTempleInfo.mountainName} {activeTempleInfo.name} 檀家管理システム Renge v4.0.2</div>
        <div>システム状態: 正常稼働</div>
      </footer>

      {/* Household Modal */}
      <HouseholdModal
        isOpen={isHouseholdModalOpen}
        onClose={() => setIsHouseholdModalOpen(false)}
        onSave={handleSaveHousehold}
        onDeleteHousehold={handleDeleteHousehold}
        editingHousehold={editingHousehold}
        masterOptions={activeMasterOptions}
        templeMasterOptionsMap={templeMasterOptionsMap}
        temples={temples}
        activeTempleId={activeTempleId}
        existingHouseholds={households}
        existingPastRecords={[...pastRecords, ...transactions, ...memorialServices, ...familyMembers, ...templeTodos]}
        priests={priests}
      />

      {/* Temple Info & Multi-Temple Master Options Modal */}
      <TempleInfoModal
        isOpen={isTempleModalOpen}
        onClose={() => {
          setIsTempleModalOpen(false);
          isFirstSetupAfterEmptyStartupRef.current = false;
          setIsFirstSetupAfterEmptyStartup(false);
        }}
        templeInfo={templeInfo}
        temples={temples}
        activeTempleId={activeTempleId}
        masterOptions={activeMasterOptions}
        templeMasterOptionsMap={templeMasterOptionsMap}
        onSaveConfiguration={handleSaveTempleConfiguration}
        onSaveMasterOptions={handleSaveMasterOptions}
        initialTab={templeModalInitialTab}
        onSaveTemples={handleSaveTemples}
        onDeleteTemple={handleDeleteSubTemple}
        onResetDatabase={handleResetDatabase}
        households={households}
        pastRecords={pastRecords}
        transactions={transactions}
        memorialServices={memorialServices}
        templeTodos={templeTodos}
        priests={priests}
        onSavePriests={handleSavePriests}
        onSave={handleSaveTempleInfo}
      />

      {/* Google Sheets Sync & Excel Modal */}
      <GoogleSheetsModal
        isOpen={isGoogleSheetsModalOpen}
        onClose={() => setIsGoogleSheetsModalOpen(false)}
        syncStatus={syncStatus}
        lastSyncTime={lastSyncTime}
        syncErrorMessage={syncErrorMessage}
        isSharedMode={isSharedMode}
        sharedSheetId={sharedInviteSheetId}
        onResetToInitialStartup={handleResetToInitialStartup}
        onTriggerManualSync={handleManualSync}
        onPullFromSheets={handlePullFromSheets}
        onSyncWithGoogleDrive={syncWithGoogleDrive}
        onCleanWriteToSheets={cleanWriteToGoogleSheets}
        onResetAndCleanImport={handleResetAndCleanImportFromSheets}
        onDisconnect={handleDisconnectGoogle}
        onExportExcel={handleExportExcel}
        onImportExcel={handleImportExcel}
        onOpenImportModal={() => handleOpenImportModal('household')}
        onRestoreBackup={handleRestoreFromBackup}
        onResetDatabase={handleResetDatabase}
        temples={temples}
        templeInfo={templeInfo}
        households={households}
        activeTempleId={activeTempleId}
      />

      {/* External Database Import Wizard Modal */}
      <ExternalDataImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        initialTargetType={importModalTargetType}
        existingHouseholds={households}
        existingPastRecords={pastRecords}
        existingTransactions={transactions}
        masterOptions={activeMasterOptions}
        temples={temples}
        templeInfo={templeInfo}
        activeTempleId={activeTempleId}
        onImportSuccess={handleImportExternalSuccess}
      />

      {/* Google Sheets Undo Interrupt Modal */}
      <GoogleSheetsUndoInterruptModal
        isOpen={isGoogleSheetsUndoInterruptOpen}
        onClose={() => setIsGoogleSheetsUndoInterruptOpen(false)}
        onConfirm={handleConfirmUndoInterrupt}
        actionType={undoInterruptAction}
      />

      {/* Operation History / Google Sheets Log Modal */}
      <OperationHistoryModal
          onOpenMaintenance={() => setIsHistoryMaintenanceOpen(true)}
        isOpen={isOperationHistoryModalOpen}
        onClose={() => setIsOperationHistoryModalOpen(false)}
        deletedRecords={deletedRecords}
        onTriggerManualSync={handleManualSync}
        isSyncing={syncStatus === 'syncing' || isManualSyncPending}
          syncErrorMessage={syncErrorMessage}
        spreadsheetUrl={(() => {
          const info = safeStorage.getItem('temple_google_sheet_info');
          if (!info) return null;
          try {
            return JSON.parse(info).url;
          } catch {
            return null;
          }
        })()}
        isGoogleConnected={syncStatus !== 'disconnected'}
      />

      {/* Post Empty Startup Import Wizard Prompt Modal */}
      <PostEmptyStartupPromptModal
        isOpen={showPostEmptyImportPrompt}
        onSelectImport={handleSelectPostEmptyImport}
        onSelectManual={handleSelectPostEmptyManual}
      />

      {/* Startup Google Drive Empty Confirm Modal */}
      <GoogleDriveEmptyConfirmModal
        isOpen={showStartupDriveEmptyModal}
        onClose={handleCloseStartupDriveEmptyModal}
        onConfirm={handleConfirmStartupCreateEmpty}
        mode="startup"
        isLoading={isStartupDriveEmptyCreating}
      />
    </div>
  );
}
