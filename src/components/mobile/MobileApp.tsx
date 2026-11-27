import React, { useState, useMemo } from 'react';
import { 
  Household, 
  PastRecord, 
  MemorialService, 
  TempleInfo, 
  TempleProfile, 
  MasterOptions, 
  TempleTodo,
  Transaction,
  Priest 
} from '../../types';
import { Calendar, ListTodo, Navigation, MapPin } from 'lucide-react';
import { MobileHeader } from './MobileHeader';
import { MobileBottomNav, MobileTab } from './MobileBottomNav';
import { MobileHouseholdView } from './MobileHouseholdView';
import { MobileKakochoView } from './MobileKakochoView';
import { MobileCalendarView } from './MobileCalendarView';
import { MobileTodoView } from './MobileTodoView';
import { MobileTanagyoView } from './MobileTanagyoView';
import { MobileNenshiView } from './MobileNenshiView';
import { MobileReceptionView } from './MobileReceptionView';
import { MobileServiceModal } from './MobileServiceModal';
import { MobileKakochoModal } from './MobileKakochoModal';
import { getTodayDateString } from '../../utils/calendarUtils';

interface MobileAppProps {
  templeInfo: TempleInfo;
  temples?: TempleProfile[];
  activeTempleId?: string;
  onSelectTemple?: (templeId: string) => void;
  households: Household[];
  allHouseholds?: Household[];
  transactions?: Transaction[];
  pastRecords: PastRecord[];
  allPastRecords?: PastRecord[];
  memorialServices: MemorialService[];
  allMemorialServices?: MemorialService[];
  templeTodos?: TempleTodo[];
  priests?: Priest[];
  masterOptions?: MasterOptions;
  onSaveHousehold: (household: Household, creating?: boolean) => void | boolean;
  onDeleteHousehold: (id: string) => void;
  onSavePastRecord: (record: PastRecord) => void;
  onDeletePastRecord: (id: string) => void;
  onBatchAddPastRecords?: (records: PastRecord[], description?: string) => void;
  onSaveService: (service: MemorialService) => void;
  onDeleteService: (id: string) => void;
  onSaveTodo?: (todo: TempleTodo) => void;
  onDeleteTodo?: (id: string) => void;
  onAddTransaction?: (transaction: Transaction) => void;
  onSwitchToDesktop: () => void;
  onOpenGoogleSheetsModal?: () => void;
  syncStatus?: 'synced' | 'syncing' | 'error' | 'disconnected';
  lastSyncTime?: string | null;
  syncCompletionNotice?: React.ReactNode;
  onTriggerManualSync?: () => void;
}

export const MobileApp: React.FC<MobileAppProps> = ({
  templeInfo,
  temples = [],
  activeTempleId = 'temple-main',
  onSelectTemple,
  households = [],
  allHouseholds,
  transactions = [],
  pastRecords = [],
  allPastRecords,
  memorialServices = [],
  allMemorialServices,
  templeTodos = [],
  priests = [],
  masterOptions,
  onSaveHousehold,
  onDeleteHousehold,
  onSavePastRecord,
  onDeletePastRecord,
  onBatchAddPastRecords,
  onSaveService,
  onDeleteService,
  onSaveTodo = () => {},
  onDeleteTodo = () => {},
  onAddTransaction = () => {},
  onSwitchToDesktop,
  onOpenGoogleSheetsModal,
  syncStatus = 'disconnected',
  lastSyncTime,
  syncCompletionNotice,
  onTriggerManualSync,
}) => {
  const [activeTab, setActiveTab] = useState<MobileTab>('households');
  const [scheduleSubTab, setScheduleSubTab] = useState<'calendar' | 'todos' | 'tanagyo' | 'nenshi'>('calendar');
  const todayStr = getTodayDateString();

  // Resolved list of all households and past records for lookups / modals
  const effectiveAllHouseholds = allHouseholds && allHouseholds.length > 0 ? allHouseholds : households;
  const effectiveAllPastRecords = allPastRecords && allPastRecords.length > 0 ? allPastRecords : pastRecords;

  // Tab change handler enforcing temple merge rules (exact PC parity)
  const handleTabChange = (newTab: MobileTab) => {
    setActiveTab(newTab);
    // 住所録では合算表示は不可（PC版と同じく個別寺院のみ）
    if (newTab === 'households' && activeTempleId === 'ALL') {
      const defaultTempleId = temples.find((t) => t.isMain)?.id || temples[0]?.id || 'temple-main';
      onSelectTemple?.(defaultTempleId);
    }
  };

  // Cross-tab direct modal triggers
  const [quickServiceModalOpen, setQuickServiceModalOpen] = useState(false);
  const [quickServiceTargetHhId, setQuickServiceTargetHhId] = useState<string | undefined>(undefined);
  const [quickServiceTargetPastId, setQuickServiceTargetPastId] = useState<string | undefined>(undefined);

  const [quickKakochoModalOpen, setQuickKakochoModalOpen] = useState(false);
  const [quickKakochoTargetHhId, setQuickKakochoTargetHhId] = useState<string | undefined>(undefined);

  // Today's service count
  const todayServices = useMemo(() => {
    return memorialServices.filter((s) => s.scheduledDate === todayStr);
  }, [memorialServices, todayStr]);

  // Upcoming service count (future + today)
  const upcomingServices = useMemo(() => {
    return memorialServices.filter((s) => (s.scheduledDate || '') >= todayStr);
  }, [memorialServices, todayStr]);

  // Pending todo count
  const pendingTodos = useMemo(() => {
    return templeTodos.filter((t) => !t.completed);
  }, [templeTodos]);

  // Assigned tanagyo count
  const tanagyoAssignedCount = useMemo(() => {
    return effectiveAllHouseholds.filter((h) => !!h.tanagyoMonthlyVisit && !!h.tanagyoDate).length;
  }, [effectiveAllHouseholds]);

  // Assigned nenshi count
  const nenshiAssignedCount = useMemo(() => {
    return effectiveAllHouseholds.filter((h) => !!h.nenshiMonthlyVisit && !!h.nenshiMapNumber).length;
  }, [effectiveAllHouseholds]);

  // Trigger service booking from Household
  const handleOpenAddServiceFromHousehold = (householdId: string) => {
    setQuickServiceTargetHhId(householdId);
    setQuickServiceTargetPastId(undefined);
    setQuickServiceModalOpen(true);
  };

  // Trigger past record creation from Household
  const handleOpenAddPastRecordFromHousehold = (householdId: string) => {
    setQuickKakochoTargetHhId(householdId);
    setQuickKakochoModalOpen(true);
  };

  // Trigger service booking from Kakocho spirit
  const handleOpenAddServiceFromSpirit = (record: PastRecord) => {
    setQuickServiceTargetHhId(record.householdId || undefined);
    setQuickServiceTargetPastId(record.id);
    setQuickServiceModalOpen(true);
  };

  const isScheduleSection = activeTab === 'schedule' || activeTab === 'calendar' || activeTab === 'todos';

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-[#1A1A1A] flex flex-col font-sans select-none antialiased">
      {/* Mobile Top Header */}
      <MobileHeader
        syncCompletionNotice={syncCompletionNotice}
        templeInfo={templeInfo}
        temples={temples}
        activeTempleId={activeTempleId}
        onSelectTemple={onSelectTemple}
        onSwitchToDesktop={onSwitchToDesktop}
        todayServiceCount={todayServices.length}
        onOpenGoogleSheetsModal={onOpenGoogleSheetsModal}
        syncStatus={syncStatus}
        lastSyncTime={lastSyncTime}
        onTriggerManualSync={onTriggerManualSync}
        activeTab={activeTab}
      />

      {/* Main View Container */}
      <main className="flex-1 w-full max-w-lg mx-auto overflow-x-hidden">
        {activeTab === 'households' && (
          <MobileHouseholdView
            transactions={transactions}
            households={households}
            pastRecords={effectiveAllPastRecords}
            memorialServices={memorialServices}
            masterOptions={masterOptions}
            templeInfo={templeInfo}
            temples={temples}
            activeTempleId={activeTempleId}
            onSelectTemple={onSelectTemple}
            onSaveHousehold={onSaveHousehold}
            onDeleteHousehold={onDeleteHousehold}
            onOpenAddPastRecord={handleOpenAddPastRecordFromHousehold}
            onOpenAddService={handleOpenAddServiceFromHousehold}
            onBatchAddPastRecords={onBatchAddPastRecords}
          />
        )}

        {activeTab === 'kakocho' && (
          <MobileKakochoView
            pastRecords={pastRecords}
            households={effectiveAllHouseholds}
            temples={temples}
            activeTempleId={activeTempleId}
            onSelectTemple={onSelectTemple}
            onSavePastRecord={onSavePastRecord}
            onDeletePastRecord={onDeletePastRecord}
            onOpenAddServiceFromSpirit={handleOpenAddServiceFromSpirit}
          />
        )}

        {/* Combined Schedule Tab (予定帳 & ToDo) */}
        {isScheduleSection && (
          <div className="flex flex-col min-h-[calc(100vh-8rem)]">
            {/* Top Sub-tab Switcher directly under Header */}
            <div className="px-3 py-2 bg-[#F5F2EB] border-b border-[#D1CEC7] shadow-2xs">
              <div className="grid grid-cols-4 p-1 bg-[#E5E0D5] rounded-xs font-bold text-xs gap-1">
                <button
                  type="button"
                  onClick={() => setScheduleSubTab('calendar')}
                  className={`py-2 sm:py-2.5 rounded-xs flex items-center justify-center space-x-1 transition-all cursor-pointer ${
                    scheduleSubTab === 'calendar'
                      ? 'bg-white text-[#8C2D19] shadow-xs font-bold'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <Calendar className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-[11px] sm:text-xs font-bold">予定</span>
                  {upcomingServices.length > 0 && (
                    <span className="px-1 py-0.2 bg-[#8C2D19] text-white text-[9px] font-bold rounded-full">
                      {upcomingServices.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setScheduleSubTab('todos')}
                  className={`py-2 sm:py-2.5 rounded-xs flex items-center justify-center space-x-1 transition-all cursor-pointer ${
                    scheduleSubTab === 'todos'
                      ? 'bg-white text-[#8C2D19] shadow-xs font-bold'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <ListTodo className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-[11px] sm:text-xs font-bold">ToDo</span>
                  {pendingTodos.length > 0 && (
                    <span className="px-1 py-0.2 bg-[#D4AF37] text-[#1A1A1A] text-[9px] font-bold rounded-full">
                      {pendingTodos.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setScheduleSubTab('tanagyo')}
                  className={`py-2 sm:py-2.5 rounded-xs flex items-center justify-center space-x-1 transition-all cursor-pointer ${
                    scheduleSubTab === 'tanagyo'
                      ? 'bg-white text-[#8C2D19] shadow-xs font-bold'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <Navigation className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-[11px] sm:text-xs font-bold">棚経</span>
                  {tanagyoAssignedCount > 0 && (
                    <span className="px-1 py-0.2 bg-[#2563EB] text-white text-[9px] font-bold rounded-full">
                      {tanagyoAssignedCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setScheduleSubTab('nenshi')}
                  className={`py-2 sm:py-2.5 rounded-xs flex items-center justify-center space-x-1 transition-all cursor-pointer ${
                    scheduleSubTab === 'nenshi'
                      ? 'bg-white text-indigo-900 shadow-xs font-bold'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  <MapPin className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-[11px] sm:text-xs font-bold whitespace-nowrap">年始月参</span>
                  {nenshiAssignedCount > 0 && (
                    <span className="px-1 py-0.2 bg-indigo-700 text-white text-[9px] font-bold rounded-full">
                      {nenshiAssignedCount}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {/* Subtab Content */}
            {scheduleSubTab === 'calendar' && (
              <MobileCalendarView
                priests={priests}
                memorialServices={memorialServices}
                households={effectiveAllHouseholds}
                pastRecords={effectiveAllPastRecords}
                temples={temples}
                activeTempleId={activeTempleId}
                onSelectTemple={onSelectTemple}
                templeTodos={templeTodos}
                onSaveService={onSaveService}
                onSaveTodo={onSaveTodo}
                onDeleteService={onDeleteService}
              />
            )}
            {scheduleSubTab === 'todos' && (
              <MobileTodoView
                templeTodos={templeTodos}
                households={effectiveAllHouseholds}
                pastRecords={effectiveAllPastRecords}
                memorialServices={memorialServices}
                temples={temples}
                activeTempleId={activeTempleId}
                onSaveTodo={onSaveTodo}
                onDeleteTodo={onDeleteTodo}
              />
            )}
            {scheduleSubTab === 'tanagyo' && (
              <MobileTanagyoView
                households={effectiveAllHouseholds}
                temples={temples}
                templeInfo={templeInfo}
                priests={priests}
                pastRecords={effectiveAllPastRecords}
              />
            )}
            {scheduleSubTab === 'nenshi' && (
              <MobileNenshiView
                households={effectiveAllHouseholds}
                temples={temples}
                templeInfo={templeInfo}
              />
            )}
          </div>
        )}

        {/* Reception Tab (簡易受付・QRモード) */}
        {activeTab === 'reception' && (
          <MobileReceptionView
            households={households}
            allHouseholds={effectiveAllHouseholds}
            pastRecords={effectiveAllPastRecords}
            templeInfo={templeInfo}
            temples={temples}
            activeTempleId={activeTempleId}
            masterOptions={masterOptions}
            onSelectTemple={onSelectTemple}
            onAddTransaction={onAddTransaction}
          />
        )}
      </main>

      {/* Bottom Fixed Navigation Bar */}
      <MobileBottomNav
        activeTab={activeTab}
        onChangeTab={handleTabChange}
        householdCount={households.length}
        kakochoCount={pastRecords.length}
        upcomingServiceCount={upcomingServices.length}
        pendingTodoCount={pendingTodos.length}
      />

      {/* Cross-feature Quick Service Modal */}
      <MobileServiceModal
        priests={priests}
        isOpen={quickServiceModalOpen}
        onClose={() => {
          setQuickServiceModalOpen(false);
          setQuickServiceTargetHhId(undefined);
          setQuickServiceTargetPastId(undefined);
        }}
        service={null}
        households={effectiveAllHouseholds}
        pastRecords={effectiveAllPastRecords}
        temples={temples}
        activeTempleId={activeTempleId}
        onSave={(service) => {
          onSaveService(service);
          setActiveTab('schedule');
          setScheduleSubTab('calendar');
        }}
        onSaveTodo={(todo) => {
          if (onSaveTodo) {
            onSaveTodo(todo);
          }
          setActiveTab('schedule');
          setScheduleSubTab('todos');
        }}
        initialHouseholdId={quickServiceTargetHhId}
        initialPastRecordId={quickServiceTargetPastId}
      />

      {/* Cross-feature Quick Kakocho Modal */}
      <MobileKakochoModal
        isOpen={quickKakochoModalOpen}
        onClose={() => {
          setQuickKakochoModalOpen(false);
          setQuickKakochoTargetHhId(undefined);
        }}
        record={null}
        households={effectiveAllHouseholds}
        temples={temples}
        activeTempleId={activeTempleId}
        onSave={(record) => {
          onSavePastRecord(record);
          setActiveTab('kakocho');
        }}
        onDelete={onDeletePastRecord}
        initialHouseholdId={quickKakochoTargetHhId}
      />
    </div>
  );
};
