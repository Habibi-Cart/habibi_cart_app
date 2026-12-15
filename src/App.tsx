import {useProfileUi} from './components/profiles/profileUiPreferences';
import { useShallow } from 'zustand/react/shallow';
import { Suspense, lazy, useEffect, useLayoutEffect, useState } from 'react';
import { TitleBar } from './components/desktop/TitleBar';
import { Sidebar } from './components/desktop/Sidebar';
import { WhatsNew } from './components/desktop/WhatsNew';
import { ProfilesView } from './components/profiles/ProfilesView';
import { GroupsView } from './components/groups/GroupsView';
import { useProfileStore } from './store/useProfileStore';
import { GenerationPreviewModal } from './components/profiles/GenerationPreviewModal';
import { GroupDuplicatesModal } from './components/profiles/GroupDuplicatesModal';
import { SingleProfileModal } from './components/profiles/SingleProfileModal';
import { ToastFeedback } from './components/desktop/ToastFeedback';
import { applyTheme, readTheme } from './utils/theme';
import { ProfileCreationWizard } from './components/profiles/ProfileCreationWizard';
import { AssignCardModal } from './components/cards/AssignCardModal';
import { ProfileCompletionDialog } from './components/profiles/ProfileCompletionDialog';
import { MoveProfilesModal } from './components/profiles/MoveProfilesModal';
import { GroupEditorModal } from './components/groups/GroupEditorModal';
import { orderEmailVisit, type OrderEmailVisit } from './utils/order-email';
import { currentReportRange, readSavedReportRange, saveReportRange } from './utils/order-reporting';
import type { OrderRecord, RaffleRecord } from './types/orders';
import { installAppLayoutBasis } from './utils/appLayout';
import { logCreatorEvent, syncTestLoggerStatus } from './utils/creatorTestLogger';

const CardVaultView = lazy(() => import('./components/cards/CardVaultView').then(module => ({ default: module.CardVaultView })));
const TemplatesView = lazy(() => import('./components/templates/TemplatesView').then(module => ({ default: module.TemplatesView })));
const ImportExportView = lazy(() => import('./components/importExport/ImportExportView').then(module => ({ default: module.ImportExportView })));
const SavedDataView = lazy(() => import('./components/library/SavedDataView').then(module => ({ default: module.SavedDataView })));
const SettingsView = lazy(() => import('./components/settings/SettingsView').then(module => ({ default: module.SettingsView })));
const EmailAccountsView = lazy(() => import('./components/emails/EmailAccountsView').then(module => ({ default: module.EmailAccountsView })));
const ProxiesView = lazy(() => import('./components/proxies/ProxiesView').then(module => ({ default: module.ProxiesView })));
const OrdersView = lazy(() => import('./components/orders/OrdersView').then(module => ({ default: module.OrdersView })));
const OrderReports = lazy(() => import('./components/orders/OrderReports').then(module => ({ default: module.OrderReports })));

export default function App() {
  useLayoutEffect(installAppLayoutBasis, []);
  const allProfilesOpen=useProfileUi(s=>s.allProfilesOpen);
  const searchingProfiles=useProfileStore(s=>!!s.globalProfileSearch.trim());
  const { activeTab, dupesGroupId, theme, filterGroupId, groups, persistenceError, storageNeedsReload, clearPersistenceError, retryStorage } = useProfileStore(useShallow(s => ({ activeTab: s.activeTab, dupesGroupId: s.dupesGroupId, theme: s.theme, filterGroupId: s.filterGroupId, groups: s.groups, persistenceError: s.persistenceError, storageNeedsReload: s.storageNeedsReload, clearPersistenceError: s.clearPersistenceError, retryStorage: s.retryStorage })));
  const emailWorkspaceActive = activeTab === 'email-accounts' || activeTab === 'email-connected' || activeTab === 'email-account-manager';
  const [emailAccountsOpened, setEmailAccountsOpened] = useState(emailWorkspaceActive);
  const [emailVisit, setEmailVisit] = useState<OrderEmailVisit>();
  const [orderRange, setOrderRange] = useState(() => readSavedReportRange('habibi-dashboard-report-range', 'last30'));
  useEffect(() => {
    saveReportRange('habibi-dashboard-report-range', orderRange);
  }, [orderRange]);
  const [orderVisit, setOrderVisit] = useState<{ id?: string; scope?: { ids: string[]; label: string; initialFilter?: 'confirmed' }; section?: 'shipping'; tracker?: boolean; includeAllDates?: boolean; returnTo?: 'dashboard' | 'finance' | 'checkout-analyzer' }>();
  const reportReturn = activeTab === 'orders' ? orderVisit?.returnTo : undefined;
  useEffect(() => {
    void syncTestLoggerStatus();
  }, []);

  useEffect(() => {
    logCreatorEvent('ui.tab_change', { activeTab });
  }, [activeTab]);

  useEffect(() => { if (activeTab !== 'orders') setOrderVisit(undefined); }, [activeTab]);
  useEffect(() => { if (emailWorkspaceActive) setEmailAccountsOpened(true); }, [emailWorkspaceActive]);
  useEffect(() => {
    if (activeTab !== 'dashboard' && activeTab !== 'orders') return;
    const refresh = () => setOrderRange(currentReportRange);
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return () => window.clearInterval(timer);
  }, [activeTab]);

  // Sync dark class on document root whenever theme changes
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === 'habibi-theme') useProfileStore.setState({ theme: readTheme() });
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function openReportedOrders(visit: NonNullable<typeof orderVisit>) {
    setOrderVisit(visit);
    useProfileStore.getState().setActiveTab('orders');
  }

  function openRecipientEmail(order: OrderRecord) {
    setEmailVisit(orderEmailVisit(order, crypto.randomUUID()));
    setEmailAccountsOpened(true);
    useProfileStore.getState().setActiveTab('email-accounts');
  }

  function openRaffleInbox(raffle: RaffleRecord) {
    setEmailVisit({
      requestId: crypto.randomUUID(),
      recipient: raffle.originalRecipient || raffle.accountEmail,
      sourceAccountIds: raffle.accountId ? [raffle.accountId] : [],
      sourceAccountEmails: raffle.accountEmail ? [raffle.accountEmail] : []
    });
    setEmailAccountsOpened(true);
    useProfileStore.getState().setActiveTab('email-accounts');
  }

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-50 dark:bg-[#090d16] text-slate-900 dark:text-slate-100 font-sans antialiased overflow-hidden select-text relative transition-colors duration-150">
      {/* Window title bar */}
      <TitleBar />
      <WhatsNew />

      {/* Main workspace */}
      <div className="flex flex-1 overflow-hidden">
        {/* Navigation */}
        <Sidebar />

        {/* View routing */}
        <main className="min-w-0 flex-1 flex flex-col bg-slate-50 dark:bg-[#090d16] overflow-hidden">
          <Suspense fallback={<p role="status" className="p-6 text-xs text-slate-500 dark:text-slate-400">Loading view…</p>}>
          {activeTab === 'profiles' && ((searchingProfiles || allProfilesOpen || groups.some(g => g.id === filterGroupId)) ? <ProfilesView /> : <GroupsView />)}
          {activeTab === 'groups' && <GroupsView />}
          {activeTab === 'vault' && <CardVaultView />}
          {activeTab === 'templates' && <TemplatesView />}
          {activeTab === 'import-export' && <ImportExportView />}
          {activeTab === 'library' && <SavedDataView />}
          {activeTab === 'settings' && <SettingsView />}
          {activeTab === 'proxies' && <ProxiesView />}
          {(emailAccountsOpened || emailWorkspaceActive) && (
            <div className={emailWorkspaceActive ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}><EmailAccountsView orderVisit={emailVisit} onOpenLinkedOrder={id=>openReportedOrders({id,scope:{ids:[id],label:"Linked email order"},includeAllDates:true})}/></div>
          )}
          {activeTab === 'orders' && <OrdersView sharedRange={orderRange} onRangeChange={setOrderRange} includeAllDates={orderVisit?.includeAllDates}
            initialOrderId={orderVisit?.id} initialScope={orderVisit?.scope} initialSection={orderVisit?.section} initialTracker={orderVisit?.tracker} onOpenRecipientEmail={openRecipientEmail}
            reportReturn={reportReturn ? {
              label: reportReturn === 'finance' ? 'Finance' : reportReturn === 'dashboard' ? 'Dashboard' : 'Checkout Analyzer',
              onBack: () => useProfileStore.getState().setActiveTab(reportReturn),
            } : undefined}/>}
          {(activeTab === 'finance' || reportReturn === 'finance') && <div className={activeTab === 'finance' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
            <OrderReports page="finance" visible={activeTab === 'finance'} onOpenOrder={id => openReportedOrders({ id, includeAllDates: true, returnTo: 'finance' })}
              onOpenOrders={(ids, label) => openReportedOrders({ scope: { ids, label }, includeAllDates: true, returnTo: 'finance' })}/>
          </div>}
          {activeTab === 'dashboard' && <OrderReports page="dashboard" range={orderRange} onRangeChange={setOrderRange}
            onOpenOrder={id => openReportedOrders({ id, scope: { ids: [id], label: 'Delivery tracker' }, section: 'shipping', includeAllDates: true, returnTo: 'dashboard' })}
            onOpenOrders={(ids, label) => openReportedOrders({ scope: { ids, label, initialFilter: 'confirmed' }, returnTo: 'dashboard' })}
            onOpenTracker={() => openReportedOrders({ tracker: true, returnTo: 'dashboard' })}
            onOpenRaffleInbox={openRaffleInbox}/>}
          {(activeTab === 'checkout-analyzer' || reportReturn === 'checkout-analyzer') && <div className={activeTab === 'checkout-analyzer' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
            <OrderReports page="checkout-analyzer" visible={activeTab === 'checkout-analyzer'}
              onOpenOrder={id => openReportedOrders({ id, includeAllDates: true, returnTo: 'checkout-analyzer' })}/>
          </div>}
          </Suspense>
        </main>
      </div>

      <SingleProfileModal />
      <ProfileCreationWizard />
      <AssignCardModal />
      <ProfileCompletionDialog />
      <MoveProfilesModal />
      <GroupEditorModal />
      <GenerationPreviewModal />
      <GroupDuplicatesModal key={dupesGroupId || 'closed'} />

      {persistenceError && <div role="alert" className="hc-storage-feedback fixed bottom-5 left-1/2 z-[90] flex w-[min(92vw,700px)] -translate-x-1/2 items-center gap-3 rounded-xl border border-red-300 bg-red-50 p-4 text-xs text-red-900 shadow-lg dark:border-red-800 dark:bg-red-950 dark:text-red-100">
        <p className="flex-1">{persistenceError}</p>
        <button type="button" className="shrink-0 rounded-lg border border-current px-2 py-1" onClick={storageNeedsReload ? retryStorage : clearPersistenceError}>{storageNeedsReload ? 'Reload saved data' : 'Dismiss'}</button>
      </div>}

      <ToastFeedback />
    </div>
  );
}
