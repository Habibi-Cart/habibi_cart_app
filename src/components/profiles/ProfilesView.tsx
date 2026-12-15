import {useProfileMenu} from './useProfileMenu';
import {CompactProfilesView} from './CompactProfilesView';
import {ProfileWarningReview} from './ProfileWarningReview';
import {useProfileUi,allowProfileNavigation} from './profileUiPreferences';
import {ChevronDown} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import React, { useMemo, useState } from 'react';
import {
  Search,
  RotateCcw,
  Edit3,
  Trash2,
  Download,
  CreditCard,
  Plus,
  CheckCircle2,
  Zap,
  FolderInput,
  CopyPlus
} from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';

import { BulkEditModal } from '../bulk/BulkEditModal';
import { DEFAULT_TEMPLATE } from '../../utils/csvHandler';
import { exportProfilesWithCards, referenceOnlyCards, referenceOnlyWarning } from '../../utils/cardCsv';
import { linkedCardIssues } from '../../utils/cardConsistency';
import { exportExtension, exportMimeType, saveExportFile, summarizeExportIssues } from '../../utils/profileExport';
import { exportWarningsPrompt, reviewExport, verifyExport } from '../../utils/transferReview';
import { validateProfile } from '../../utils/validator';
import { isWaiting, recheckCardAssignment } from '../../utils/profileWorkflow';
import { bindPaymentCard } from '../../utils/profileIdentity';
import { FillWaitingModal } from './FillWaitingModal';
import { PROFILE_SEARCH_FIELDS, profileMatchesSearch, type ProfileSearchField } from '../../utils/profileSearch';
import { isIncompleteProfile } from '../../utils/profileReadiness';

export const ProfilesView: React.FC = () => {
  const {
    profiles,
    incompleteView,
    setIncompleteView,
    moveToIncomplete,
    retryIncomplete,
    setDupesGroupId,
    selectAllProfiles,
    groups,
    searchQuery: scopedSearchQuery,
    setSearchQuery,
    filterGroupId: scopedGroupId,
    setFilterGroupId,
    filterStatus: scopedStatus,
    setFilterStatus,
    selectedProfileIds,
    clearSelection,
    setSingleModalOpen,
    setBulkModalOpen,
    setBulkEditModalOpen,
    setAssignCardModalOpen,
    deleteMultipleProfiles,
    bulkJigProfiles,
    history,
    templates,
    activeTemplateId,
    setActiveTemplateId,
    undo,
    cards,
    showToast
  } = useProfileStore(useShallow(s => ({ profiles: s.profiles, incompleteView: s.incompleteView, setIncompleteView: s.setIncompleteView, moveToIncomplete: s.moveToIncomplete, retryIncomplete: s.retryIncomplete, setDupesGroupId: s.setDupesGroupId, selectAllProfiles: s.selectAllProfiles, groups: s.groups, searchQuery: s.searchQuery, setSearchQuery: s.setSearchQuery, filterGroupId: s.filterGroupId, setFilterGroupId: s.setFilterGroupId, filterStatus: s.filterStatus, setFilterStatus: s.setFilterStatus, selectedProfileIds: s.selectedProfileIds, clearSelection: s.clearSelection, setSingleModalOpen: s.setSingleModalOpen, setBulkModalOpen: s.setBulkModalOpen, setBulkEditModalOpen: s.setBulkEditModalOpen, setAssignCardModalOpen: s.setAssignCardModalOpen, deleteMultipleProfiles: s.deleteMultipleProfiles, bulkJigProfiles: s.bulkJigProfiles, history: s.history, templates: s.templates, activeTemplateId: s.activeTemplateId, setActiveTemplateId: s.setActiveTemplateId, undo: s.undo, cards: s.cards, showToast: s.showToast })));

  const globalProfileSearch = useProfileStore(s => s.globalProfileSearch.trim());
  const globalSearch = !!globalProfileSearch;
  const searchQuery = globalSearch ? globalProfileSearch : scopedSearchQuery;
  const filterGroupId = globalSearch ? 'all' : scopedGroupId;
  const filterStatus = globalSearch ? 'all' : scopedStatus;
  const [exportBusy, setExportBusy] = useState(false);
  const creationMenu=useProfileMenu(),exportMenu=useProfileMenu();
  const newOpen=creationMenu.open;
  const runCreation=(action:()=>void)=>{creationMenu.close();if(allowProfileNavigation())action();};
  const scopePreference=useProfileUi(s=>s.scope),saveUi=useProfileUi(s=>s.save),preferenceError=useProfileUi(s=>s.error);
  const searchField=useProfileUi(s=>s.searchField);
  const scope=globalSearch?'all':incompleteView?'incomplete':scopePreference==='incomplete'?'active':scopePreference;
  const pageKey = JSON.stringify([globalSearch, filterGroupId, searchQuery, searchField, filterStatus, scope]);
  const chooseScope=(next:'all'|'active'|'incomplete')=>{if(!allowProfileNavigation())return;if(saveUi({scope:next}))setIncompleteView(next==='incomplete');};
  const [fillOpen, setFillOpen] = useState(false);
  const waitingCount = useMemo(() => profiles.filter(p => p.groupId === filterGroupId && p.status === 'incomplete' && isWaiting(p)).length, [profiles, filterGroupId]);
  const setProfileTransfer = useProfileStore(s => s.setProfileTransfer);
  const transferSelected = (mode: 'move' | 'copy') => setProfileTransfer({ ids: selectedInScopeIds, mode, sourceGroupId: filterGroupId });
  const activeTemplate = templates.find(template => template.id === activeTemplateId) || DEFAULT_TEMPLATE;

  // Filter profiles based on search, group and status. The incomplete ones matching the same filters
  // can be added to an export, so both lists come from one pass.
  const [filteredProfiles, incompleteMatches] = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const matches = profiles.filter(p => {
      // Group filter
      if (filterGroupId !== 'all' && p.groupId !== filterGroupId) {
        return false;
      }

      // Search query
      if (!profileMatchesSearch(p, query, globalSearch ? 'all' : searchField)) return false;

      // Status filter
      if (filterStatus !== 'all') {
        const v = validateProfile(p, profiles, cards);
        if (v.status !== filterStatus) return false;
      }

      return true;
    });
    return [matches.filter(p => scope==='all'||isIncompleteProfile(p)===(scope==='incomplete')), matches.filter(isIncompleteProfile)];
  }, [profiles, cards, filterGroupId, searchQuery, searchField, globalSearch, filterStatus, scope]);
  const selectedSet = useMemo(() => new Set(selectedProfileIds), [selectedProfileIds]);
  const selectedInScope = useMemo(() => filteredProfiles.filter(p => selectedSet.has(p.id)), [filteredProfiles, selectedSet]);
  const selectedInScopeIds = useMemo(() => selectedInScope.map(p => p.id), [selectedInScope]);
  const openScopedModal = (open: () => void) => { selectAllProfiles(selectedInScopeIds); open(); };
  const [includeIncomplete, setIncludeIncomplete] = useState(false);

  // Overall statistics
  const stats = useMemo(() => {
    const scoped = profiles.filter(p => filterGroupId==='all'||p.groupId === filterGroupId);
    const total = scoped.length;
    const incomplete = scoped.filter(isIncompleteProfile).length;
    const ready = total - incomplete;
    const withCards = scoped.filter(p => p.cardId || p.cardNumberLast4).length;
    return { total, ready, incomplete, withCards };
  }, [profiles, filterGroupId]);

  // Active group info
  const currentGroup = groups.find(g => g.id === filterGroupId);

  // Export selected or all filtered profiles
  const handleExportCsv = async (mode:'selected'|'scope'='selected') => {
    exportMenu.close();
    if(!allowProfileNavigation())return;
    if (exportBusy) return;
    // Selected profiles win; otherwise the ones shown, plus the matching incomplete ones when included.
    const chosen = mode==='selected'?selectedInScope:[];
    let target = chosen.length ? chosen : includeIncomplete && scope==='active' ? [...filteredProfiles, ...incompleteMatches] : filteredProfiles;

    // Offer 1-click Card Vault refresh when linked cards still exist in Card Vault
    const canPromptConfirm = typeof window !== 'undefined' && typeof window.confirm === 'function';
    const refreshable = canPromptConfirm ? target.filter(p => linkedCardIssues(p, cards).length > 0 && !!p.cardId && cards.some(c => c.id === p.cardId)) : [];
    if (refreshable.length) {
      const ok = window.confirm(`${refreshable.length} profile${refreshable.length === 1 ? '' : 's'} link to a Card Vault card that was updated since they were saved.\n\nRefresh their card and billing details from Card Vault and export now?`);
      if (ok) {
        const store = useProfileStore.getState();
        const updatedMap = new Map(refreshable.map(p => {
          const vaultCard = cards.find(c => c.id === p.cardId)!;
          return [p.id, recheckCardAssignment(p, bindPaymentCard(p, vaultCard, true), cards, target)];
        }));
        store.bulkUpdateProfiles([...updatedMap.keys()], p => updatedMap.get(p.id) ?? p);
        target = target.map(p => updatedMap.get(p.id) ?? p);
      }
    }

    const cardProblems = target.flatMap(p => linkedCardIssues(p, cards).map(reason => ({ label: p.profileName, reason })));
    if (cardProblems.length) {
      showToast(`${summarizeExportIssues(cardProblems)} No profiles exported.`);
      return;
    }
    const review = reviewExport(target, includeIncomplete, cards);
    if (!review.profiles.length) {
      showToast(summarizeExportIssues(review.omitted.map(({ profile, reasons }) => ({ label: profile.profileName, reason: reasons[0] || 'Marked Incomplete.' }))));
      return;
    }
    // Cards saved only by their last 4 digits export as ****1234, after asking.
    const references = referenceOnlyCards(review.profiles, activeTemplate, cards);
    if (references.length && !window.confirm(referenceOnlyWarning(references))) return;
    if (review.warnings.length && !window.confirm(exportWarningsPrompt(review.warnings))) return;
    setExportBusy(true);
    try {
      const output = await exportProfilesWithCards(review.profiles, activeTemplate, cards, undefined, groups, { allowCardReferences: true, readVault: () => useProfileStore.getState().cards });
      verifyExport(output, review.profiles, activeTemplate);
      const defaultFilename = `HabibiCart_Export_${Date.now()}.${exportExtension(activeTemplate)}`;
      const saved = await saveExportFile(
        output,
        defaultFilename,
        exportMimeType(activeTemplate),
        `Export ${review.profiles.length} profile${review.profiles.length === 1 ? '' : 's'} (${activeTemplate.name})`
      );
      if (saved.canceled) return;
      const included = review.profiles.filter(p => p.status === 'incomplete').length, leftOut = target.length - review.profiles.length;
      showToast(`Exported ${review.profiles.length} profile${review.profiles.length === 1 ? '' : 's'} to ${saved.filename || defaultFilename}${included ? ` (${included} incomplete)` : ''}${leftOut ? `; ${leftOut} skipped as incomplete` : ''}.`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Export failed.';
      showToast(msg.length > 220 ? `${msg.slice(0, 220)}…` : msg);
    } finally {
      setExportBusy(false);
    }
  };

  const lastUndoDescription = history.length > 0 ? history[history.length - 1].description : null;

  return <div className="hc-profiles"><ProfileWarningReview/>
    <header className="hc-profiles-heading"><div><h1>{globalSearch?'Profile search':filterGroupId==='all'?'All Profiles':'Profiles'}</h1><span className="hc-count">{globalSearch ? filteredProfiles.length : stats.total}</span>{currentGroup&&<span className="hc-heading-group">{currentGroup.name}</span>}</div>
    <div className="hc-heading-actions">
    <div className="hc-export-menu" ref={exportMenu.ref}><button type="button" className="hc-button" aria-haspopup="dialog" aria-expanded={exportMenu.open} onClick={exportMenu.toggle}><Download size={17}/>Export<ChevronDown size={14}/></button>{exportMenu.open&&<div className="hc-export-panel hc-panel" role="dialog" aria-label="Export profiles"><strong>Export profiles</strong><label>Format<select aria-label="Export format" value={activeTemplate.id} onChange={e=>setActiveTemplateId(e.target.value)}>{templates.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label><label className="hc-include"><input type="checkbox" checked={includeIncomplete} onChange={e=>setIncludeIncomplete(e.target.checked)}/>Include incomplete, subject to validation</label><button className="hc-button" disabled={exportBusy||!selectedInScope.length} onClick={()=>void handleExportCsv('selected')}>Export selected profiles</button><button className="hc-button" disabled={exportBusy||!filteredProfiles.length} onClick={()=>void handleExportCsv('scope')}>Export current scope ({filteredProfiles.length})</button><p>Exports saved values. Existing billing, card and address checks still apply.</p></div>}</div>
    {globalSearch ? <button type="button" className="hc-button" onClick={() => {
      if (allowProfileNavigation()) useProfileStore.getState().setGlobalProfileSearch('');
    }}>Clear search</button> :
      <div className="hc-new-profile" ref={creationMenu.ref}><button className="hc-primary" onClick={()=>runCreation(()=>setBulkModalOpen(true))}><Plus size={21}/>New Profile</button><button className="hc-primary hc-new-chevron" aria-label="More profile creation options" aria-expanded={newOpen} onClick={creationMenu.toggle}><ChevronDown size={18}/></button>{newOpen&&<div className="hc-new-menu hc-panel"><button onClick={()=>runCreation(()=>setSingleModalOpen(true))}>Add one profile</button><button onClick={()=>runCreation(()=>setBulkModalOpen(true))}>Customized / Quick generation</button><button onClick={()=>runCreation(()=>useProfileStore.getState().openAddressJigWizard())}>Generate from saved addresses</button></div>}</div>}</div></header>
    <div className="hc-profiles-toolbar">
     {globalSearch ? <p className="text-xs font-medium">All groups and statuses</p> : <>
     <div className="hc-scope-tabs">{(['all','active','incomplete']as const).map(k=><button aria-pressed={scope===k} className={scope===k?'is-current':''} key={k} onClick={()=>chooseScope(k)}>{k==='all'?'All':k==='active'?'Active':'Incomplete'}<span>{k==='all'?stats.total:k==='active'?stats.ready:stats.incomplete}</span></button>)}</div>
     <select aria-label="Search profiles by" value={searchField} onChange={event=>{if(allowProfileNavigation())saveUi({searchField:event.target.value as ProfileSearchField});}}>{PROFILE_SEARCH_FIELDS.map(field=><option key={field.value} value={field.value}>{field.label}</option>)}</select>
     <label className="hc-search"><Search size={19}/><input aria-label="Filter profiles" placeholder={PROFILE_SEARCH_FIELDS.find(field=>field.value===searchField)?.placeholder} value={scopedSearchQuery} onChange={e=>{if(allowProfileNavigation())setSearchQuery(e.target.value);}}/></label>
     <select aria-label="Filter group" value={filterGroupId} onChange={e=>{if(allowProfileNavigation()){if(e.target.value==='all')saveUi({allProfilesOpen:true});setFilterGroupId(e.target.value);}}}><option value="all">All Groups</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select>

     <select aria-label="Filter validation status" value={filterStatus} onChange={e=>{if(allowProfileNavigation())setFilterStatus(e.target.value as typeof filterStatus);}}><option value="all">All Validation</option><option value="valid">Ready / Valid Only</option><option value="warning">Warnings Only</option><option value="error">Errors Only</option></select>
     </>}
    <div className="hc-workflow-tools"><button className="hc-button" onClick={()=>selectAllProfiles(filteredProfiles.map(p=>p.id))}>Select All Shown ({filteredProfiles.length})</button>{filterGroupId!=='all'&&<button className="hc-button" onClick={()=>{if(allowProfileNavigation())setDupesGroupId(filterGroupId);}}>Check Duplicates</button>}{history.length>0&&<button className="hc-button" onClick={()=>{if(allowProfileNavigation())undo();}} title={'Undo: '+lastUndoDescription}><RotateCcw size={14}/>Undo</button>}</div>
    </div>
    {preferenceError&&<p role="alert" className="hc-notice">{preferenceError}</p>}

    {!!waitingCount&&<div className="hc-notice">{waitingCount} profiles are waiting for email or card assignment.<button className="hc-button" onClick={()=>setFillOpen(true)}>Fill waiting profiles</button></div>}
    {fillOpen&&filterGroupId!=='all'&&<FillWaitingModal groupId={filterGroupId} onClose={()=>setFillOpen(false)}/>}
      {/* MULTI-SELECTION BULK ACTIONS BAR */}
      {selectedInScope.length > 0 && (
        <div onClickCapture={e=>{if(!allowProfileNavigation()){e.preventDefault();e.stopPropagation();}}} className="flex flex-wrap items-center justify-between gap-3 p-2.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/80 dark:bg-indigo-950/80 text-xs animate-in shadow-xs">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-indigo-900 dark:text-indigo-400 flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-indigo-600" />
              {selectedInScope.length} profile(s) selected
            </span>
            <button
              type="button"
              onClick={clearSelection}
              className="text-slate-500 dark:text-slate-400 hover:text-indigo-800 dark:hover:text-indigo-400 underline text-xs"
            >
              Clear selection
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {selectedInScope.some(p => p.status === 'incomplete') && <button
              type="button"
              onClick={() => {
                const failure = useProfileStore.getState().moveToCompleted(selectedInScopeIds);
                if (failure) showToast(failure);
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
            ><CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />Move to Completed</button>}
            {/* Quick Bulk Jig Selected */}
            <button
              type="button"
              onClick={() => bulkJigProfiles(selectedInScopeIds)}
              className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-semibold shadow-2xs transition-all"
            >
              <Zap className="h-3 w-3" />
              <span>⚡ Jig Selected ({selectedInScope.length})</span>
            </button>

            <button
              type="button"
              onClick={() => openScopedModal(() => setAssignCardModalOpen(true))}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
            >
              <CreditCard className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
              <span>Assign Card</span>
            </button>

            <button
              type="button"
              onClick={() => openScopedModal(() => setBulkEditModalOpen(true))}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
            >
              <Edit3 className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
              <span>Bulk Edit</span>
            </button>

            {filterGroupId !== 'all' && (
              <button
                type="button"
                onClick={() => transferSelected('copy')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
              >
                <CopyPlus className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                <span>Copy to Group</span>
              </button>
            )}

            {filterGroupId !== 'all' && (
              <button
                type="button"
                onClick={() => transferSelected('move')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
              >
                <FolderInput className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                <span>Move to Group</span>
              </button>
            )}

            <button
              type="button"
              onClick={()=>void handleExportCsv()}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
            >
              <Download className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
              <span>Export</span>
            </button>

            {filterGroupId !== 'all' && (
              <>
                {incompleteView ? (
                  <button
                    type="button"
                    onClick={() => retryIncomplete(selectedInScopeIds, filterGroupId)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
                  >
                    <span>Retry Selected</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => moveToIncomplete(selectedInScopeIds, filterGroupId, 'Moved manually to Incomplete')}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100"
                  >
                    <span>Mark Incomplete</span>
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => {
                const ids = selectedInScopeIds;
                if (window.confirm(`Delete ${ids.length} selected profile(s)?`)) {
                  deleteMultipleProfiles(ids);
                }
              }}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 hover:bg-red-100 dark:hover:bg-red-950/40 text-red-700 dark:text-red-400 transition-colors"
            >
              <Trash2 className="h-3 w-3" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

<div className="hc-profiles-content"><CompactProfilesView profiles={filteredProfiles} pageKey={pageKey} showGroup={globalSearch}/></div><BulkEditModal/></div>;
};
