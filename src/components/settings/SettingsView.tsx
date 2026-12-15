import { MailAutomationSettings } from './MailAutomationSettings';
import { AppSizeSettings } from './AppSizeSettings';
import { SmsSettings } from './SmsSettings';
import React, { useRef, useState } from 'react';
import {
  HardDrive,
  Download,
  Upload,
  Check,
  Monitor,
  CheckCircle2,
  Trash2,
  Sun,
  Moon,
  Palette,
  ScanSearch, Mail, Info, ChevronRight, Settings, Smartphone
} from 'lucide-react';
import { parseLibraryBackup, type LibrarySnapshot } from '../../utils/libraryBackup';
import { saveExportFile } from '../../utils/profileExport';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';

export const SettingsView: React.FC = () => {
  const {
    profiles,
    groups,
    cards,
    templates,
    theme,
    setTheme,
    exportAllDataJson,
    importAllDataJson,
    restoreRecovery,
    recoverBeforeRestore,
    undo,
    history,
    resetToEmptyLibrary,
    showToast
  } = useProfileStore(useShallow(s => ({
    profiles: s.profiles,
    groups: s.groups,
    cards: s.cards,
    templates: s.templates,
    theme: s.theme,
    setTheme: s.setTheme,
    exportAllDataJson: s.exportAllDataJson,
    importAllDataJson: s.importAllDataJson,
    restoreRecovery: s.restoreRecovery,
    recoverBeforeRestore: s.recoverBeforeRestore,
    undo: s.undo,
    history: s.history,
    resetToEmptyLibrary: s.resetToEmptyLibrary,
    showToast: s.showToast
  })));

  const [category, setCategory] = useState<'appearance' | 'orders' | 'connections' | 'sms' | 'backup' | 'about'>(()=>{try{const target=sessionStorage.getItem('habibi-settings-category');sessionStorage.removeItem('habibi-settings-category');if(target==='orders')return 'orders';if(target==='sms')return 'sms';}catch{}return 'appearance';});
  const sections = [
    { id: 'appearance', label: 'Appearance', Icon: Palette },
    { id: 'orders', label: 'Orders & tracking', Icon: ScanSearch },
    { id: 'connections', label: 'Email connections', Icon: Mail },
    { id: 'sms', label: 'SMS providers', Icon: Smartphone },
    { id: 'backup', label: 'Backup & data', Icon: HardDrive },
    { id: 'about', label: 'About Habibi Cart', Icon: Info },
  ] as const;
  const activeSection=sections.find(section=>section.id===category)!;
  const descriptions={appearance:'Choose your theme and app size.',orders:'Manage order sources and delivery updates.',connections:'Manage your existing inbox connections.',sms:'Connect SMS API providers, check balances, and set your default provider.',backup:'Keep a backup of your local library and understand what it contains.',about:'Application information and local storage.'};
  const [restoreSuccess, setRestoreSuccess] = useState<boolean | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{ json: string; data: LibrarySnapshot } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const restoreRead = useRef(0);

  const handleBackupDownload = async () => {
    try {
      const json = exportAllDataJson();
      const defaultName = `HabibiCart_Backup_${Date.now()}.json`;
      const saved = await saveExportFile(json, defaultName, 'application/json', 'Save profile library backup');
      if (saved.canceled) return;
      setRestoreError('');
      showToast(`Saved profile library backup to ${saved.filename || defaultName}.`);
    } catch {
      setRestoreError('Unable to prepare the backup. Your saved library was not changed. Resolve the storage error above or retry.');
    }
  };

  const handleRestoreFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    if (!file) return;

    const read = ++restoreRead.current;
    setPendingRestore(null);
    setRestoreError('');
    setRestoreSuccess(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (read !== restoreRead.current) return;
      try {
        const content = reader.result;
        if (typeof content !== 'string' || !content.trim()) throw new Error('The backup file is empty.');
        setPendingRestore({ json: content, data: parseLibraryBackup(content) });
      } catch (error) {
        setRestoreError(error instanceof Error ? error.message : 'Invalid backup file.');
      }
    };
    reader.onerror = () => {
      if (read === restoreRead.current) setRestoreError('Could not read the backup file.');
    };
    reader.readAsText(file);
    e.currentTarget.value = '';
  };

  const handleResetConfirm = () => {
    try {
      resetToEmptyLibrary();
      setConfirmReset(false);
      setRestoreError('');
      showToast('Library reset to clean state.');
    } catch {
      setRestoreError('Unable to save the reset. Your existing library was preserved. Restore storage access or free space, then retry.');
    }
  };

  return (
    <div className="hc-settings-workspace flex-1 min-h-0 flex flex-col overflow-y-auto p-5 gap-4">
      {/* Header */}
      <div className="hc-settings-heading"><span className="hc-settings-heading-icon"><Settings size={22}/></span><div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Settings & Backup</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          Manage your preferences, connections, and local library.
        </p>
      </div></div>

      <div className="hc-settings-layout">
        <nav aria-label="Settings categories" className="hc-settings-nav">
          {sections.map(({ id, label, Icon }) => <button type="button" key={id} aria-current={category === id ? 'page' : undefined} onClick={() => setCategory(id)}><Icon size={17}/><span>{label}</span><ChevronRight size={15}/></button>)}
        </nav>
        <section className="hc-settings-section hc-settings-category min-w-0" aria-label={activeSection.label}><header className="hc-settings-category-title"><div><h2>{activeSection.label}</h2><p>{descriptions[category]}</p></div><span className="hc-settings-heading-icon"><activeSection.Icon size={19}/></span></header><div className="hc-settings-category-content">
      {/* Appearance & Theme Section */}
      {category === 'appearance' &&
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-5 space-y-4 shadow-2xs">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-900/60 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <Palette className="h-4 w-4" />
          </div>
          <div>
            <h3 className="font-semibold text-sm text-slate-900 dark:text-white">Theme & Appearance</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Switch between Light Mode and Dark Mode for comfortable everyday use.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={() => setTheme('light')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition-all ${
              theme === 'light'
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700 shadow-2xs ring-2 ring-indigo-500/20'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <Sun className="h-4 w-4 text-amber-500 dark:text-amber-400" />
            <span>Light Mode</span>
            {theme === 'light' && <Check className="h-3 w-3 ml-1 text-indigo-600 dark:text-indigo-400" />}
          </button>

          <button
            type="button"
            onClick={() => setTheme('dark')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition-all ${
              theme === 'dark'
                ? 'border-indigo-500 bg-indigo-950/60 text-indigo-300 shadow-2xs ring-2 ring-indigo-500/30'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <Moon className="h-4 w-4 text-indigo-400" />
            <span>Dark Mode</span>
            {theme === 'dark' && <Check className="h-3 w-3 ml-1 text-indigo-400" />}
          </button>
        </div>
        <AppSizeSettings />
      </div>}

      {category === 'connections' && <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap justify-between items-center gap-3"><div><h3 className="font-semibold text-sm">Connected email accounts</h3><p className="text-xs text-slate-500 dark:text-slate-400">View and manage your existing mailboxes.</p></div><button type="button" className="hc-button" onClick={()=>useProfileStore.getState().setActiveTab('email-connected')}>Open accounts <ChevronRight size={15}/></button></div>}
      {(category === 'orders' || category === 'connections') && <MailAutomationSettings section={category}/>}
      {category === 'sms' && <SmsSettings />}

      {/* Storage & Backup Card */}
      {category === 'backup' && <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-5 space-y-4 shadow-2xs">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-900/60 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <HardDrive className="h-4 w-4" />
          </div>
          <div>
            <h3 className="font-semibold text-sm text-slate-900 dark:text-white">Profile Library Backup</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              The JSON backup includes profiles, groups, saved addresses and lists, card records, and bot templates.
            </p>
          </div>
        </div>

        {/* Library Inventory Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-1">
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50">
            <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Profiles</span>
            <strong className="text-base text-slate-900 dark:text-white font-mono tabular-nums">{profiles.length}</strong>
          </div>
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50">
            <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Saved Cards</span>
            <strong className="text-base text-slate-900 dark:text-white font-mono tabular-nums">{cards.length}</strong>
          </div>
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50">
            <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Groups</span>
            <strong className="text-base text-slate-900 dark:text-white font-mono tabular-nums">{groups.length}</strong>
          </div>
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50">
            <span className="text-slate-500 dark:text-slate-400 block text-[11px]">Bot Templates</span>
            <strong className="text-base text-slate-900 dark:text-white font-mono tabular-nums">{templates.length}</strong>
          </div>
        </div>

        <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleBackupDownload}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white shadow-xs transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download backup (JSON)</span>
            </button>

            <label className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 text-slate-700 dark:text-slate-200 cursor-pointer shadow-2xs transition-colors">
              <Upload className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Restore backup (JSON)</span>
              <input type="file" accept=".json" onChange={handleRestoreFile} className="hidden" />
            </label>
          </div>

          <div className="hc-settings-backup-note rounded-xl border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/25 px-3.5 py-2.5 text-xs text-slate-700 dark:text-slate-300 space-y-1">
            <p className="font-semibold text-amber-900 dark:text-amber-300">What is not in this backup</p>
            <p>
              Email connections, proxies, order history, and appearance settings are outside this backup.
              Creator queues and SMS provider keys are also stored separately on this computer.
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              You may need to re-enter encrypted card details after restoring on another device or system account.
            </p>
          </div>
        </div>

        <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2">
          <h3 className="text-sm font-semibold">Reset library</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">Remove the local profile library. This is separate from ordinary backup and restore.</p>
          {!confirmReset ? (
            <button type="button" onClick={() => setConfirmReset(true)} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg"><Trash2 size={14}/>Reset Library</button>
          ) : (
            <div role="alertdialog" aria-label="Confirm library reset" className="space-y-3 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/60 dark:bg-rose-950/35 p-4 text-xs text-slate-800 dark:text-slate-200">
              <p className="font-semibold text-rose-900 dark:text-rose-300">Reset local profile library?</p>
              <p className="text-slate-700 dark:text-slate-300">
                This will clear {profiles.length} {profiles.length === 1 ? 'profile' : 'profiles'}, {cards.length} saved {cards.length === 1 ? 'card' : 'cards'}, saved lists, and custom bot templates, and reset groups back to Personal. Email connections, proxies, and order history will not be deleted.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleResetConfirm}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs"
                >
                  <Trash2 size={13} />
                  <span>Confirm Reset</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Pending Restore Review */}
        {pendingRestore && (
          <div role="dialog" aria-label="Review backup restore" className="space-y-3 rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/40 p-4 text-xs text-slate-800 dark:text-slate-200 animate-in">
            <p className="font-semibold text-indigo-900 dark:text-indigo-300">Review Profile Library Backup</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-slate-700 dark:text-slate-300">
              <div>Profiles: {profiles.length} → {pendingRestore.data.profiles.length}</div>
              <div>Cards: {cards.length} → {pendingRestore.data.cards.length}</div>
              <div>Groups: {groups.length} → {pendingRestore.data.groups.length}</div>
              <div>Templates: {templates.length} → {pendingRestore.data.templates.length}</div>
            </div>
            <p className="text-slate-500 dark:text-slate-400 text-[11px]">
              Restore replaces your profile library and keeps a snapshot so you can undo it.
              You may need to re-enter encrypted card details after restoring on another device or system account.
            </p>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 shadow-xs"
                onClick={() => {
                  const restored = importAllDataJson(pendingRestore.json);
                  setRestoreSuccess(restored);
                  if (restored) {
                    setPendingRestore(null);
                    setRestoreError('');
                    showToast('Backup restored successfully!');
                  } else {
                    setRestoreError('Backup restoration failed. Your existing library was preserved. Check storage access or free space, then retry this reviewed backup.');
                  }
                }}
              >
                Confirm Restore
              </button>
              <button
                type="button"
                className="px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white"
                onClick={() => setPendingRestore(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {restoreError && (
          <p role="alert" className="text-xs text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 p-2.5 rounded-lg border border-rose-200 dark:border-rose-900">
            {restoreError}
          </p>
        )}

        {restoreRecovery && (
          <button
            type="button"
            className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 px-3 py-1.5 text-xs font-medium text-indigo-800 dark:text-indigo-300 transition-colors"
            onClick={() => {
              try {
                recoverBeforeRestore();
                setRestoreSuccess(null);
                setRestoreError('');
                showToast('Recovered the profile library from the previous restore snapshot.');
              } catch {
                setRestoreSuccess(false);
                setRestoreError('Recovery could not be saved. Your current library and previous restore snapshot were preserved. Restore storage access or free space, then retry.');
              }
            }}
          >
            Recover profile library from before last restore
          </button>
        )}

        {history.at(-1)?.snapshot && (
          <button
            type="button"
            className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 ml-2"
            onClick={undo}
          >
            Undo full restore
          </button>
        )}

        {restoreSuccess === true && (
          <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            <span>Profile library backup restored successfully!</span>
          </div>
        )}
      </div>}

      {/* Cross-Platform & Security Information */}
      {category === 'about' && <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-5 space-y-3 shadow-2xs">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300">
            <Monitor className="h-4 w-4" />
          </div>
          <div>
            <h3 className="font-semibold text-sm text-slate-900 dark:text-white">Habibi Cart for Windows & macOS</h3><p className="text-xs font-medium">{__APP_DISPLAY_VERSION__}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Desktop application information and local storage.
            </p>
          </div>
        </div>

        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Habibi Cart encrypts card details locally on your machine. Sensitive payment secrets are never uploaded to any remote server or third party. You can export clean profiles anytime.
        </p>
      </div>}
        </div></section>
      </div>
    </div>
  );
};
