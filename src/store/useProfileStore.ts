import { preserveAddressReview } from '../utils/manualAddressCorrection';
import { BILLING_ADDRESS_FIELDS } from '../utils/addressReviewState';
import { create } from 'zustand';
import { durablePersist } from './durablePersist';
import { Profile, Group, CardReference, SavedAddress, SavedList, Template } from '../types';
import { DEFAULT_TEMPLATE } from '../utils/csvHandler';
import { isStandardTemplate, reconcileTemplates } from '../data/templates';
import { generateBulkProfiles } from '../utils/jigEngine';
import { billingIdentityIssues, bindPaymentCard, paymentFields } from '../utils/profileIdentity';
import { createPersonalGroup } from '../data/defaults';
import { createGenerationPreferences, type GenerationPreferences } from '../data/generationDefaults';
import { mergeProfileUpdates } from '../utils/profileUpdates';
import { confirmedCorrectionBilling } from '../utils/manualAddressCorrection';
import { captureCardReview, cardPaymentMatches, linkedCardIssues, reviewLinkedCard } from '../utils/cardConsistency';
import { parseLibraryBackup, snapshotLibrary, type LibrarySnapshot } from '../utils/libraryBackup';
import { fillWaitingProfiles, prepareGeneration, recheckCardAssignment, type FillWaitingResult } from '../utils/profileWorkflow';
import { readTheme, saveTheme } from '../utils/theme';
import { compactLibraryForStorage, migrateProfileLibrary, withoutSecurityCodes } from './libraryMigration';
import { draftCommitErrors, prepareProfileSave } from '../utils/profileWorkflow';
import { createProfileConfiguration, generateConfiguredProfiles, jigProfileAddress, type ProfileNaming } from '../utils/profileCreation';
import { moveNameErrors } from '../utils/profileMove';
import type { EmailAccount } from '../utils/quickGeneration';
import { MAX_ADDRESS_JIG_PROFILES } from '../utils/generationLimits';
import { changeProfileSelection, type ProfileSelectionAnchor, type ProfileSelectionOptions } from '../utils/profileSelection';

export interface ProfileCompletionReport {
  completed: number;
  blocked: Array<{ id: string; name: string; group: string; reasons: string[] }>;
}

/** createdGroupId: a group made for this preview, removed again if the preview is cancelled before anything is saved to it. */
export interface GenerationPreview { profiles: Profile[]; groupId: string; sourceVersions: Record<string, string>; savedAddressVersions?: Record<string, string>; shortageChoice: boolean; kind: 'new' | 'retry' | 'edit'; requestedQuantity?: number; createdGroupId?: string; }

/** Card Vault synchronization is known; unrelated source edits must still require restarting Preview. */
function cardSyncedPreview(preview: GenerationPreview | null, before: Profile[], after: Profile[]): GenerationPreview | null {
  if (!preview) return preview;
  const sourceVersions = { ...preview.sourceVersions };
  const updatedById = new Map(after.map(p => [p.id, p]));
  for (const p of before) {
    const updated = updatedById.get(p.id);
    if (updated !== p && updated && sourceVersions[p.id] === JSON.stringify(p)) sourceVersions[p.id] = JSON.stringify(updated);
  }
  return { ...preview, sourceVersions };
}

export interface ProfileStore {
  persistenceError: string | null;
  storageNeedsReload: boolean;
  clearPersistenceError: () => void;
  retryStorage: () => void;
  /** Group synchronous UI-side mutations into one accepted persistence commit. */
  withPersistenceTransaction: (operation: () => void) => void;
  // Navigation / UI
  activeTab: 'profiles' | 'groups' | 'vault' | 'templates' | 'import-export' | 'library' | 'settings' |
    'email-accounts' | 'email-connected' | 'email-account-manager' | 'orders' | 'proxies' | 'dashboard' | 'finance' | 'checkout-analyzer';
  setActiveTab: (tab: ProfileStore['activeTab']) => void;
  viewMode: 'table' | 'card';
  setViewMode: (mode: 'table' | 'card') => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  globalProfileSearch: string;
  setGlobalProfileSearch: (query: string) => void;
  filterGroupId: string; // 'all' or specific group id
  setFilterGroupId: (groupId: string) => void;
  filterStatus: 'all' | 'valid' | 'warning' | 'error';
  setFilterStatus: (status: 'all' | 'valid' | 'warning' | 'error') => void;
  selectedProfileIds: string[];
  profileSelectionAnchor: ProfileSelectionAnchor | null;
  toggleSelectProfile: (id: string, options?: ProfileSelectionOptions) => void;
  selectAllProfiles: (ids: string[]) => void;
  clearSelection: () => void;

  // Theme
  theme: 'light' | 'dark';
  setTheme: (theme: 'light' | 'dark') => void;
  toggleTheme: () => void;

  // Toast feedback
  toastMessage: string | null;
  showToast: (message: string) => void;

  // Modals
  singleModalOpen: boolean;
  setSingleModalOpen: (open: boolean) => void;
  editingProfileId: string | null;
  openAddOneProfile: () => void;
  openEditProfile: (id: string) => void;

  bulkModalOpen: boolean;
  setBulkModalOpen: (open: boolean) => void;
  /** 'addresses' opens the new-profile wizard on choosing saved addresses to jig. */
  wizardMode: 'standard' | 'addresses';
  openAddressJigWizard: () => void;
  generationPreferences: GenerationPreferences;
  setGenerationPreference: <K extends keyof GenerationPreferences>(key: K, value: GenerationPreferences[K] | ((previous: GenerationPreferences[K]) => GenerationPreferences[K])) => void;

  bulkEditModalOpen: boolean;
  setBulkEditModalOpen: (open: boolean) => void;

  assignCardModalOpen: boolean;
  /** Card preselected when the assign dialog opens from a specific card. */
  assignCardPresetId: string | null;
  setAssignCardModalOpen: (open: boolean, cardId?: string) => void;

  preview: GenerationPreview | null;
  stagePreview: (profiles: Profile[], groupId: string, kind?: 'new' | 'retry' | 'edit', autoFix?: boolean, requestedQuantity?: number, createdGroupId?: string) => void;
  setPreview: (preview: GenerationPreview | null) => void;
  commitPreview: (profiles: Profile[], groupId: string) => string | undefined;
  createRandomProfiles: (quantity: number, groupId: string, naming?: ProfileNaming) => Profile[];
  moveToIncomplete: (ids: string[], groupId: string, reason: string) => void;
  moveToCompleted: (ids: string[]) => string | undefined;
  profileCompletionReport: ProfileCompletionReport | null;
  setProfileCompletionReport: (report: ProfileCompletionReport | null) => void;
  /** Give a group's profiles that are waiting for an email or card the supplied ones. */
  fillWaitingProfiles: (groupId: string, emails: EmailAccount[], cardIds: string[], options?: { shippingBilling?: boolean }) => FillWaitingResult;
  /** Moves profiles to another group, applying renames for names already used there. Returns an error message on failure. */
  moveProfilesToGroup: (ids: string[], groupId: string, renames?: Record<string, string>) => string | undefined;
  /** Copies profiles into another group as new profiles, with the same rename rules as moving. */
  copyProfilesToGroup: (ids: string[], groupId: string, renames?: Record<string, string>) => string | undefined;
  retryIncomplete: (ids: string[], groupId: string) => void;
  incompleteView: boolean;
  setIncompleteView: (value: boolean) => void;
  dupesGroupId: string | null;
  setDupesGroupId: (groupId: string | null) => void;
  /** Open group create (groupId null) or edit dialog; available from any view. */
  groupEditor: { groupId: string | null } | null;
  openGroupEditor: (groupId?: string | null) => void;
  closeGroupEditor: () => void;
  /** Profiles waiting for a destination in the Move / Copy to Group dialog. */
  profileTransfer: { ids: string[]; mode: 'move' | 'copy'; sourceGroupId: string } | null;
  setProfileTransfer: (transfer: ProfileStore['profileTransfer']) => void;

  // Data
  profiles: Profile[];
  groups: Group[];
  cards: CardReference[];
  savedAddresses: SavedAddress[];
  savedLists: SavedList[];
  templates: Template[];
  activeTemplateId: string;

  // Profile actions
  addProfile: (profile: Omit<Profile, 'id' | 'createdAt' | 'updatedAt'>) => Profile;
  updateProfile: (id: string, updates: Partial<Profile>) => string | undefined;
  deleteProfile: (id: string) => void;
  deleteMultipleProfiles: (ids: string[]) => void;
  duplicateProfile: (id: string) => void;
  cloneAndJigProfile: (id: string) => Profile | undefined;
  bulkJigProfiles: (ids: string[]) => void;
  bulkAddProfiles: (profiles: Array<Omit<Profile, 'id' | 'createdAt' | 'updatedAt'>>) => string | undefined;
  bulkUpdateProfiles: (ids: string[], updates: Partial<Profile> | ((profile: Profile, index: number) => Partial<Profile>)) => string | undefined;

  // Undo support
  history: Array<{ profiles: Profile[]; description: string; snapshot?: LibrarySnapshot }>;
  pushHistory: (description: string, includeSnapshot?: boolean) => void;
  undo: () => void;

  // Group actions
  addGroup: (name: string, color: string, description?: string) => Group;
  updateGroup: (id: string, updates: Partial<Group>) => void;
  moveGroup: (id: string, targetId: string, position?: 'before' | 'after') => void;
  deleteGroup: (id: string) => void;

  // Card Vault actions
  addCard: (card: Omit<CardReference, 'id' | 'createdAt'>) => CardReference;
  updateCard: (id: string, updates: Partial<CardReference>) => void;
  deleteCard: (id: string) => void;
  assignCardToProfiles: (cardId: string, profileIds: string[]) => void;
  assignCardsSequentially: (cardIds: string[], profileIds: string[]) => void;

  // Saved Data actions
  addSavedAddress: (address: Omit<SavedAddress, 'id'>) => void;
  addSavedAddresses: (addresses: Omit<SavedAddress, 'id'>[]) => void;
  updateSavedAddress: (id: string, address: Omit<SavedAddress,'id'>) => void;
  deleteSavedAddress: (id: string) => void;
  addSavedList: (list: Omit<SavedList, 'id' | 'createdAt'>) => void;
  deleteSavedList: (id: string) => void;
  updateSavedList: (id: string, changes: Partial<Pick<SavedList, 'name' | 'items'>>) => void;

  // Templates
  addTemplate: (template: Omit<Template, 'id'>) => void;
  updateTemplate: (id: string, updates: Partial<Template>) => void;
  deleteTemplate: (id: string) => void;
  setActiveTemplateId: (id: string) => void;

  // Database / Backup
  restoreRecovery: LibrarySnapshot | null;
  recoverBeforeRestore: () => void;
  exportAllDataJson: () => string;
  importAllDataJson: (json: string) => boolean;
  resetToEmptyLibrary: () => void;
}

const INITIAL_GROUPS: Group[] = [createPersonalGroup()];
let toastSequence = 0;

export const useProfileStore = create<ProfileStore>()(
  durablePersist(
    (set, get, api) => ({
      persistenceError: null,
      storageNeedsReload: false,
      clearPersistenceError: () => set({ persistenceError: null }),
      retryStorage: () => { void api.persist.rehydrate(); },
      withPersistenceTransaction: operation => operation(),
      activeTab: 'dashboard',
      setActiveTab: tab => set(state => ({
        activeTab: tab,
        globalProfileSearch: '',
        ...(state.globalProfileSearch.trim() ? { selectedProfileIds: [] } : {})
      })),
      viewMode: 'table',
      setViewMode: mode => set({ viewMode: mode }),
      searchQuery: '',
      setSearchQuery: query => set({ searchQuery: query }),
      globalProfileSearch: '',
      setGlobalProfileSearch: query => set(state => {
        if (state.globalProfileSearch === query) return state;
        const searching = !!query.trim();
        return {
          globalProfileSearch: query,
          ...(searching ? { activeTab: 'profiles' as const } : {}),
          ...(searching || state.globalProfileSearch.trim() ? { selectedProfileIds: [] } : {})
        };
      }),
      filterGroupId: 'all',
      setFilterGroupId: groupId => set({ filterGroupId: groupId, selectedProfileIds: [] }),
      filterStatus: 'all',
      setFilterStatus: status => set({ filterStatus: status }),
      selectedProfileIds: [],
      profileSelectionAnchor: null,
      toggleSelectProfile: (id, options) => set(state => changeProfileSelection(state.selectedProfileIds, state.profileSelectionAnchor, id, options)),
      selectAllProfiles: ids => set({ selectedProfileIds: [...new Set(ids)], profileSelectionAnchor: null }),
      clearSelection: () => set({ selectedProfileIds: [], profileSelectionAnchor: null }),

      theme: readTheme(),
      setTheme: theme => {
        set({ theme });
        if (typeof window !== 'undefined') {
          saveTheme(theme);
        }
      },
      toggleTheme: () => {
        const next = get().theme === 'dark' ? 'light' : 'dark';
        get().setTheme(next);
      },

      toastMessage: null,
      showToast: (message: string) => {
        const sequence = ++toastSequence;
        set({ toastMessage: message });
        setTimeout(() => {
          if (sequence === toastSequence && get().toastMessage === message) {
            set({ toastMessage: null });
          }
        }, 2800);
      },

      singleModalOpen: false,
      setSingleModalOpen: open => set({ singleModalOpen: open, editingProfileId: open ? get().editingProfileId : null }),
      editingProfileId: null,
      openAddOneProfile: () => set({ bulkModalOpen: true, wizardMode: 'standard', singleModalOpen: false, editingProfileId: null }),
      openEditProfile: id => set({ singleModalOpen: true, editingProfileId: id }),

      bulkModalOpen: false,
      setBulkModalOpen: open => set({ bulkModalOpen: open, ...(open ? {} : { wizardMode: 'standard' as const }) }),
      wizardMode: 'standard',
      openAddressJigWizard: () => set({ bulkModalOpen: true, wizardMode: 'addresses' }),
      generationPreferences: createGenerationPreferences(),
      setGenerationPreference: (key, value) => set(state => ({
        generationPreferences: {
          ...state.generationPreferences,
          [key]: typeof value === 'function' ? value(state.generationPreferences[key]) : value
        }
      })),

      bulkEditModalOpen: false,
      setBulkEditModalOpen: open => set({ bulkEditModalOpen: open }),

      assignCardModalOpen: false,
      assignCardPresetId: null,
      setAssignCardModalOpen: (open, cardId) => set({ assignCardModalOpen: open, assignCardPresetId: open ? cardId ?? null : null }),

      preview: null,
      setPreview: preview => set(state => {
        // A group made just for this preview is removed again when the preview is cancelled with nothing saved to it.
        const created = !preview ? state.preview?.createdGroupId : undefined;
        const drop = !!created && state.groups.length > 1 && !state.profiles.some(p => p.groupId === created);
        return { preview, ...(drop ? { groups: state.groups.filter(g => g.id !== created), filterGroupId: state.filterGroupId === created ? 'all' : state.filterGroupId } : {}) };
      }),
      createRandomProfiles: (quantity, groupId, naming) => {
        const current = get();
        // Random creation always starts from synthetic defaults, never saved wizard or payment settings.
        const config = { ...createProfileConfiguration(groupId), quantity, ...(naming ? { naming } : {}) };
        const generated = generateConfiguredProfiles(config, current.groups, [], current.profiles);
        const live = get();
        if (!live.groups.some(group => group.id === groupId)) throw new Error('The destination group no longer exists.');
        const failures = draftCommitErrors(generated, live.profiles, groupId, live.cards);
        if (generated.some(p => live.profiles.some(saved => saved.id === p.id))) failures.push('A generated profile identifier is already saved. Try again.');
        if (failures.length) throw new Error(failures.join(' '));
        const saved = withoutSecurityCodes(generated);
        get().pushHistory('Create random profiles');
        set(state => ({ profiles: [...saved, ...state.profiles], bulkModalOpen: false, wizardMode: 'standard', filterGroupId: groupId, activeTab: 'profiles', incompleteView: false, searchQuery: '', filterStatus: 'all', selectedProfileIds: [] }));
        get().showToast(`Created ${saved.length} random ${saved.length === 1 ? 'profile' : 'profiles'}.`);
        return saved;
      },
      incompleteView: false,
      setIncompleteView: incompleteView => set({ incompleteView, selectedProfileIds: [] }),
      dupesGroupId: null,
      setDupesGroupId: dupesGroupId => set({ dupesGroupId }),
      groupEditor: null,
      openGroupEditor: (groupId = null) => set({ groupEditor: { groupId } }),
      closeGroupEditor: () => set({ groupEditor: null }),
      profileTransfer: null,
      setProfileTransfer: profileTransfer => set({ profileTransfer }),
      stagePreview: (drafts, groupId, kind = 'new', autoFix = true, requestedQuantity, createdGroupId) => {
        // Jigging several saved addresses at once can make more than the usual 50.
        if (kind === 'new' && drafts.length > MAX_ADDRESS_JIG_PROFILES) { get().showToast(`Generate no more than ${MAX_ADDRESS_JIG_PROFILES} profiles at a time.`); return; }
        if (!get().groups.some(g => g.id === groupId)) { get().showToast('Choose a destination group first.'); return; }
        const originals = new Map(get().profiles.map(p => [p.id, p]));
        const sourceVersions: Record<string, string> = {};
        const entries = drafts.map(p => {
          if (kind !== 'new' && originals.has(p.id)) sourceVersions[p.id] = JSON.stringify(originals.get(p.id));
          return { ...withoutSecurityCodes(p), id: kind === 'new' ? `prof-${crypto.randomUUID()}` : p.id, groupId };
        });
        const prepared = (autoFix ? prepareGeneration(entries, get().profiles, groupId) : entries).map(p => reviewLinkedCard(p, get().cards));
        const savedAddressVersions: Record<string,string> = {};
        for(const p of prepared) if(p.sourceAddressId) savedAddressVersions[p.sourceAddressId]=JSON.stringify(get().savedAddresses.find(a=>a.id===p.sourceAddressId) ?? null);
        set({ preview: { profiles: prepared, groupId, sourceVersions, savedAddressVersions, shortageChoice: kind === 'new' && prepared.some(p => p.status === 'incomplete'), kind, ...(requestedQuantity === undefined ? {} : {requestedQuantity}), ...(createdGroupId ? { createdGroupId } : {}) } });
      },
      fillWaitingProfiles: (groupId, emails, cardIds, options) => {
        const cards = cardIds.map(id => get().cards.find(c => c.id === id)).filter((c): c is CardReference => !!c);
        const result = fillWaitingProfiles(get().profiles, groupId, emails, cards, options);
        if (!result.profiles.length) return result;
        get().pushHistory('Fill waiting profiles');
        const filled = new Map(result.profiles.map(p => [p.id, withoutSecurityCodes(p)]));
        set(state => ({ profiles: state.profiles.map(p => filled.get(p.id) ?? p) }));
        return result;
      },
      commitPreview: (drafts, groupId) => {
        const preview = get().preview;
        if (!preview || !get().groups.some(g => g.id === groupId)) return 'The destination group no longer exists.';
        const current = new Map(get().profiles.map(p => [p.id, p]));
        const stagedById = new Map<string, Profile>();
        for (const row of preview.profiles) if (!stagedById.has(row.id)) stagedById.set(row.id, row);
        const allowed = new Set(stagedById.keys());
        const draftIds = new Set(drafts.map(p => p.id));
        if (!drafts.length) return 'Select at least one draft to save.';
        if (drafts.some(p => !allowed.has(p.id)) || draftIds.size !== drafts.length) return 'Preview contains unexpected or duplicate IDs.';
        // Older callers may omit review metadata; the staged review still governs an unchanged link.
        drafts = drafts.map(p => {
          const staged = stagedById.get(p.id);
          if (!p.cardReview && staged?.cardReview && ((p.cardId && p.cardId === staged.cardId) || (!p.cardId && staged.cardId && !Object.hasOwn(p, 'cardReview')))) return { ...p, cardReview: staged.cardReview };
          return p;
        });
        const failures = draftCommitErrors(drafts, get().profiles, groupId, get().cards, preview.profiles);
        if (failures.length) return failures.join(' ');
        for (const p of drafts) {
          if(p.sourceAddressId && preview.savedAddressVersions && Object.hasOwn(preview.savedAddressVersions,p.sourceAddressId)
            && preview.savedAddressVersions[p.sourceAddressId]!==JSON.stringify(get().savedAddresses.find(a=>a.id===p.sourceAddressId) ?? null)) return 'A Saved Library source address changed or was deleted after Preview opened. Cancel and refresh the affected profiles before saving.';
          if (p.generationTier === 'fallback_overflow' && !stagedById.get(p.id)?.fallbackPermitted) return 'Fallback overflow was not permitted for this preview. Enable it in generation settings first.';
          if (p.status !== 'incomplete' && (p.generationError || billingIdentityIssues(p).some(issue => issue.severity === 'error'))) return 'A profile has malformed billing identity or unresolved generation overflow. Fix it or keep it Incomplete.';
          const original = current.get(p.id);
          if (Object.hasOwn(preview.sourceVersions, p.id)) {
            if (!original || JSON.stringify(original) !== preview.sourceVersions[p.id]) return 'A source profile changed after Preview opened. Cancel and retry to preserve the latest data.';
          } else if (original) return 'A preview ID is already saved. Cancel and try again.';
        }
        get().pushHistory('Generate from Preview');
        const now = new Date().toISOString();
        const peers = [...get().profiles.filter(old => !draftIds.has(old.id)), ...drafts];
        const saved = drafts.map(p => withoutSecurityCodes({ ...prepareProfileSave(p, get().cards, current.get(p.id), peers).profile, groupId, createdAt: current.get(p.id)?.createdAt || now, updatedAt: now }));
        const ids = new Set(saved.map(p => p.id));
        const created = preview.createdGroupId;
        set(state => {
          const profiles = [...saved, ...state.profiles.filter(p => !ids.has(p.id))];
          // A group made for this batch is removed if everything was saved to another group.
          const dropCreated = !!created && created !== groupId && !profiles.some(p => p.groupId === created);
          return { profiles, preview: null, filterGroupId: groupId, activeTab: 'profiles', selectedProfileIds: [], ...(dropCreated ? { groups: state.groups.filter(g => g.id !== created) } : {}) };
        });
        return undefined;
      },
      moveToIncomplete: (ids, groupId, reason) => {
        const selected = new Set(ids);
        const scoped = get().profiles.filter(p => p.groupId === groupId && selected.has(p.id)).map(p => p.id);
        get().bulkUpdateProfiles(scoped, { status: 'incomplete', incompleteReasons: [reason] });
        set({ selectedProfileIds: [] });
      },
      profileCompletionReport: null,
      setProfileCompletionReport: profileCompletionReport => set({ profileCompletionReport }),
      moveToCompleted: ids => {
        const state = get(), selected = new Set(ids);
        const targets = state.profiles.filter(p => selected.has(p.id) && p.status === 'incomplete');
        if (!targets.length) return 'Select at least one incomplete profile.';
        const ready: string[] = [], blocked: ProfileCompletionReport['blocked'] = [];
        for (const p of targets) {
          const group = state.groups.find(g => g.id === p.groupId);
          const reasons = [...new Set([
            ...prepareProfileSave({ ...p, status: 'complete' }, state.cards, p, state.profiles).errors,
            ...(!group ? ['The profile’s group no longer exists. Assign it to an existing group.'] : [])
          ])];
          if (reasons.length) blocked.push({ id: p.id, name: p.profileName, group: group?.name ?? 'Missing group', reasons });
          else ready.push(p.id);
        }
        if (ready.length) {
          const failure = get().bulkUpdateProfiles(ready, { status: 'complete' });
          if (failure) return failure;
          const completed = new Set(ready);
          set(current => ({
            selectedProfileIds: current.selectedProfileIds.filter(id => !completed.has(id)),
            profileSelectionAnchor: null,
            history: current.history.map((entry, index) => index === current.history.length - 1 ? { ...entry, description: `Move ${ready.length} profiles to Completed` } : entry)
          }));
        }
        set({ profileCompletionReport: blocked.length ? { completed: ready.length, blocked } : null });
        get().showToast(`${ready.length} profile${ready.length === 1 ? '' : 's'} moved to Completed.${blocked.length ? ` ${blocked.length} still need attention.` : ''}`);
        return undefined;
      },
      moveProfilesToGroup: (ids, groupId, renames = {}) => {
        const group = get().groups.find(g => g.id === groupId);
        if (!group) return 'The destination group no longer exists.';
        const selected = new Set(ids);
        const moving = get().profiles.filter(p => selected.has(p.id));
        if (!moving.length) return 'Select at least one profile to move.';
        const names = Object.fromEntries(Object.entries(renames).map(([id, name]) => [id, name.trim()]));
        const errors = Object.values(moveNameErrors(get().profiles, ids, groupId, names));
        if (errors.length) return errors[0];
        get().pushHistory(`Move ${moving.length} profiles`);
        const now = new Date().toISOString();
        set(state => ({
          profiles: state.profiles.map(p => {
            if (!selected.has(p.id)) return p;
            // A renamed profile keeps its new name instead of being re-synced to its email.
            const renamed = names[p.id] !== undefined && names[p.id] !== p.profileName;
            return { ...p, groupId, ...(renamed ? { profileName: names[p.id], matchProfileNameToEmail: false } : {}), updatedAt: now };
          }),
          selectedProfileIds: []
        }));
        const renamedCount = moving.filter(p => names[p.id] !== undefined && names[p.id] !== p.profileName).length;
        get().showToast(`Moved ${moving.length} ${moving.length === 1 ? 'profile' : 'profiles'} to ${group.name}${renamedCount ? ` (${renamedCount} renamed)` : ''}.`);
        return undefined;
      },
      copyProfilesToGroup: (ids, groupId, renames = {}) => {
        const group = get().groups.find(g => g.id === groupId);
        if (!group) return 'The destination group no longer exists.';
        const selected = new Set(ids);
        const copying = get().profiles.filter(p => selected.has(p.id));
        if (!copying.length) return 'Select at least one profile to copy.';
        const names = Object.fromEntries(Object.entries(renames).map(([id, name]) => [id, name.trim()]));
        const errors = Object.values(moveNameErrors(get().profiles, ids, groupId, names));
        if (errors.length) return errors[0];
        get().pushHistory(`Copy ${copying.length} profiles`);
        const now = new Date().toISOString();
        const copies = copying.map(p => {
          const renamed = names[p.id] !== undefined && names[p.id] !== p.profileName;
          return withoutSecurityCodes({ ...p, id: `prof-${crypto.randomUUID()}`, groupId, ...(renamed ? { profileName: names[p.id], matchProfileNameToEmail: false } : {}), createdAt: now, updatedAt: now });
        });
        set(state => ({ profiles: [...copies, ...state.profiles], selectedProfileIds: [] }));
        const renamedCount = copying.filter(p => names[p.id] !== undefined && names[p.id] !== p.profileName).length;
        get().showToast(`Copied ${copies.length} ${copies.length === 1 ? 'profile' : 'profiles'} to ${group.name}${renamedCount ? ` (${renamedCount} renamed)` : ''}.`);
        return undefined;
      },
      retryIncomplete: (ids, groupId) => {
        const selected = new Set(ids);
        const entries = get().profiles.filter(p => p.groupId === groupId && p.status === 'incomplete' && selected.has(p.id));
        if (entries.length) get().stagePreview(entries, groupId, 'retry');
      },
      profiles: [],
      groups: INITIAL_GROUPS,
      cards: [],
      savedAddresses: [],
      savedLists: [],
      ...reconcileTemplates(),
      history: [],

      pushHistory: (description, includeSnapshot = false) => {
        const currentProfiles = JSON.parse(JSON.stringify(get().profiles));
        set(state => ({
          history: [...state.history.slice(-15), { profiles: currentProfiles, description, ...(includeSnapshot || description === 'Full data restore' ? {snapshot:snapshotLibrary(get())} : {}) }]
        }));
      },

      undo: () => {
        const history = get().history;
        if (history.length === 0) return;
        const last = history[history.length - 1];
        set({
          ...migrateProfileLibrary(last.snapshot ?? { ...snapshotLibrary(get()), profiles: last.profiles }),
          preview:null, selectedProfileIds:[], profileSelectionAnchor:null, profileCompletionReport:null,
          history: history.slice(0, -1)
        });
      },

      addProfile: profileData => {
        const now = new Date().toISOString();
        const newProfile: Profile = {
          ...withoutSecurityCodes(profileData),
          groupId: get().groups.some(g => g.id === profileData.groupId) ? profileData.groupId : get().groups[0].id,
          id: `prof-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          createdAt: now,
          updatedAt: now
        };
        const checked = prepareProfileSave(newProfile, get().cards, undefined, get().profiles);
        if (checked.errors.length) throw new Error(checked.errors.join(' '));
        get().pushHistory('Add profile');
        set(state => ({
          profiles: [checked.profile, ...state.profiles]
        }));
        return checked.profile;
      },

      updateProfile: (id, updates) => {
        return get().bulkUpdateProfiles([id], updates);
      },

      deleteProfile: id => {
        get().pushHistory(`Delete profile`);
        set(state => ({
          profiles: state.profiles.filter(p => p.id !== id),
          selectedProfileIds: state.selectedProfileIds.filter(x => x !== id)
        }));
      },

      deleteMultipleProfiles: ids => {
        get().pushHistory(`Delete ${ids.length} profiles`);
        const idSet = new Set(ids);
        set(state => ({
          profiles: state.profiles.filter(p => !idSet.has(p.id)),
          selectedProfileIds: []
        }));
      },

      duplicateProfile: id => {
        const source = get().profiles.find(p => p.id === id);
        if (!source) return;
        get().stagePreview([{ ...source, profileName: `${source.profileName}-COPY` }], source.groupId);
      },

      cloneAndJigProfile: id => {
        const source = get().profiles.find(p => p.id === id);
        if (!source) return undefined;
        const now = new Date().toISOString();
        const generated = generateBulkProfiles(source, 1, { mode: source.fallbackPermitted ? 'overflow' : 'disabled', existingProfiles: get().profiles })[0];
        const clone = { ...generated, profileName: `${source.profileName}-JIG`, createdAt: now, updatedAt: now };

        get().stagePreview([clone], source.groupId);
        get().showToast(`Cloned & Jigged: ${source.profileName}`);
        return clone;
      },

      bulkJigProfiles: ids => {
        const selected = new Set(ids);
        const entries = get().profiles.filter(p => selected.has(p.id));
        if (!entries.length) return;
        if (new Set(entries.map(p => p.groupId)).size !== 1) { get().showToast('Select one group before jigging profiles.'); return; }
        const reserved = get().profiles.filter(p => !selected.has(p.id));
        const jigged = entries.map(p => { const next = jigProfileAddress(p, reserved); reserved.push(next); return next; });
        const unchanged = jigged.filter((p, i) => p === entries[i]).length;
        if (unchanged === entries.length) { get().showToast('No unused address variations are left for the selected profiles.'); return; }
        get().stagePreview(jigged, entries[0].groupId, 'edit');
        if (unchanged) get().showToast(`${unchanged} of ${entries.length} addresses had no unused variation and were left as they are.`);
      },

      bulkAddProfiles: newProfiles => {
        const now = new Date().toISOString();
        const created: Profile[] = newProfiles.map((p, idx) => ({
          ...withoutSecurityCodes(p),
          groupId: get().groups.some(g => g.id === p.groupId) ? p.groupId : get().groups[0].id,
          id: `prof-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 7)}`,
          createdAt: now,
          updatedAt: now
        }));
        const checked = created.map(p => {
          const validation = prepareProfileSave(p, get().cards, undefined, [...get().profiles, ...created]);
          return p.status === undefined && validation.errors.length ? prepareProfileSave({ ...p, status: 'incomplete', incompleteReasons: validation.errors }, get().cards, undefined, [...get().profiles, ...created]) : validation;
        });
        const errors = checked.flatMap(result => result.errors);
        if (errors.length) return [...new Set(errors)].join(' ');
        get().pushHistory(`Bulk add ${newProfiles.length} profiles`);
        set(state => ({
          profiles: [...checked.map(result => result.profile), ...state.profiles]
        }));
        return undefined;
      },

      bulkUpdateProfiles: (ids, updates) => {
        const idSet = new Set(ids);
        const now = new Date().toISOString();
        let index = 0;
        const state = get();
        if (state.profiles.filter(p => idSet.has(p.id)).length !== idSet.size) return 'A selected profile no longer exists. Review the selection and retry.';
        let candidates: Profile[];
        try { candidates = state.profiles.filter(p => idSet.has(p.id)).map(profile => {
          const change = typeof updates === 'function' ? updates(structuredClone(profile), index++) : updates;
          const merged = preserveAddressReview(profile, mergeProfileUpdates(profile, { ...change, groupId: change.groupId && state.groups.some(g => g.id === change.groupId) ? change.groupId : profile.groupId }));
          if(merged.addressReview?.state==='pending' && !BILLING_ADDRESS_FIELDS.some(k=>Object.hasOwn(change,k) && change[k]!==profile[k]))for(const k of BILLING_ADDRESS_FIELDS)merged[k]=profile[k];
          // Validate the actual payment values, including pre-existing inconsistencies; never repair them on an unrelated edit.
          const payment = Object.fromEntries(paymentFields.map(key => [key, Object.hasOwn(change, key) ? change[key] : profile[key]]));
          if (!profile.coreIdentity && !change.coreIdentity && merged.coreIdentity) merged.coreIdentity.payment = Object.fromEntries(paymentFields.map(key => [key, profile[key]]));
          return { ...merged, ...payment, ...confirmedCorrectionBilling(change), id: profile.id, createdAt: profile.createdAt, updatedAt: now };
        }); } catch (error) { return error instanceof Error ? error.message : 'Could not prepare the profile edits.'; }
        const candidateMap = new Map(candidates.map(p => [p.id, p]));
        const prospective = state.profiles.map(p => candidateMap.get(p.id) ?? p);
        const errors = [...new Set(candidates.map(p => p.groupId))].flatMap(groupId => draftCommitErrors(candidates.filter(p => p.groupId === groupId), prospective, groupId, state.cards, state.profiles));
        if (errors.length) return [...new Set(errors)].join(' ');
        const saved = new Map(candidates.map(p => [p.id, withoutSecurityCodes(prepareProfileSave(p, state.cards, state.profiles.find(original => original.id === p.id), prospective).profile)]));
        if (!saved.size) return 'Select at least one existing profile to edit.';
        get().pushHistory('Bulk update ' + candidates.length + ' profiles');
        set({ profiles: state.profiles.map(p => saved.get(p.id) ?? p) });
        return undefined;
      },

      addGroup: (name, color, description) => {
        const newGroup: Group = {
          id: `group-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          name: name.trim(),
          color,
          description,
          createdAt: new Date().toISOString()
        };
        set(state => ({
          groups: [newGroup, ...state.groups]
        }));
        return newGroup;
      },

      updateGroup: (id, updates) => {
        set(state => ({
          groups: state.groups.map(g => (g.id === id ? { ...g, ...updates, id: g.id, name: updates.name?.trim() || g.name } : g))
        }));
      },

      moveGroup: (id, targetId, position = 'before') => {
        set(state => {
          if (id === targetId) return state;
          const group = state.groups.find(g => g.id === id);
          if (!group || !state.groups.some(g => g.id === targetId)) return state;
          const groups = state.groups.filter(g => g.id !== id);
          const index = groups.findIndex(g => g.id === targetId);
          groups.splice(index + (position === 'after' ? 1 : 0), 0, group);
          return { groups };
        });
      },

      deleteGroup: id => {
        const group = get().groups.find(g => g.id === id);
        if (!group) return;
        if (get().groups.length <= 1) { get().showToast('Keep at least one group. You can rename this group.'); return; }
        // Deleting a group permanently deletes its profiles. They are also dropped from Undo
        // history, so undoing an earlier action cannot bring them back into another group.
        const inGroup = (p: Profile) => p.groupId === id;
        set(state => {
          const removed = new Set(state.profiles.filter(inGroup).map(p => p.id));
          return {
            groups: state.groups.filter(g => g.id !== id),
            profiles: state.profiles.filter(p => !removed.has(p.id)),
            selectedProfileIds: state.selectedProfileIds.filter(x => !removed.has(x)),
            filterGroupId: state.filterGroupId === id ? 'all' : state.filterGroupId,
            history: state.history.map(entry => ({
              ...entry,
              profiles: entry.profiles.filter(p => !inGroup(p) && !removed.has(p.id)),
              ...(entry.snapshot ? { snapshot: { ...entry.snapshot, groups: entry.snapshot.groups.filter(g => g.id !== id), profiles: entry.snapshot.profiles.filter(p => !inGroup(p) && !removed.has(p.id)) } } : {})
            }))
          };
        });
      },

      addCard: cardData => {
        const newCard: CardReference = {
          ...withoutSecurityCodes(cardData),
          id: `card-${crypto.randomUUID()}`,
          createdAt: new Date().toISOString()
        };
        set(state => ({
          cards: [newCard, ...state.cards]
        }));
        return newCard;
      },

      updateCard: (id, updates) => {
        set(state => {
          const updatedCards = state.cards.map(c => (c.id === id ? withoutSecurityCodes({ ...c, ...updates, id: c.id }) : c));
          const updatedCard = updatedCards.find(c => c.id === id);
          const previousCard = state.cards.find(c => c.id === id);
          // Changed card billing replaces linked profiles' billing; otherwise their billing stays as edited.
          const billingChanged = JSON.stringify(state.cards.find(c => c.id === id)?.billing) !== JSON.stringify(updatedCard?.billing);
          // Sync any profiles referencing this card
          const updatedProfiles = state.profiles.map(p => {
            if (p.cardId === id && updatedCard) {
              const updated = { ...bindPaymentCard(p, updatedCard, billingChanged), addressCardAssignment: p.addressCardAssignment, cardReview: p.cardReview ?? captureCardReview(id, previousCard && cardPaymentMatches(p, previousCard) ? previousCard : undefined) };
              const reasons = [...billingIdentityIssues(updated).filter(i => i.severity === 'error').map(i => i.message), ...linkedCardIssues(updated, updatedCards)];
              return reasons.length ? { ...updated, status: 'incomplete' as const, incompleteReasons: [...new Set([...(p.incompleteReasons ?? []), ...reasons])] } : updated;
            }
            return p;
          });
          return {
            cards: updatedCards,
            profiles: updatedProfiles,
            preview: cardSyncedPreview(state.preview, state.profiles, updatedProfiles)
          };
        });
      },

      deleteCard: id => {
        const oldCard = get().cards.find(c => c.id === id);
        if (!oldCard) return;
        get().pushHistory(`Delete card "${oldCard.nickname}"`, true);
        set(state => {
          const cards = state.cards.filter(c => c.id !== id);
          const profiles = state.profiles.map(p => {
            if (p.cardId !== id) return p;
            const unbound = { ...bindPaymentCard(p), addressCardAssignment: p.addressCardAssignment, cardReview: p.cardReview ?? captureCardReview(id, oldCard) };
            return { ...unbound, status: 'incomplete' as const, incompleteReasons: [...new Set([...(p.incompleteReasons ?? []), ...linkedCardIssues(unbound, cards)])] };
          });
          return { cards, profiles, preview: cardSyncedPreview(state.preview, state.profiles, profiles) };
        });
      },

      assignCardToProfiles: (cardId, profileIds) => {
        get().pushHistory(`Assign card to ${profileIds.length} profiles`);
        const card = get().cards.find(c => c.id === cardId);
        if (!card) return;
        const idSet = new Set(profileIds);
        const now = new Date().toISOString();
        set(state => ({
          profiles: state.profiles.map(p => {
            if (idSet.has(p.id)) {
              const assigned = bindPaymentCard(p, card);
              return recheckCardAssignment(p, { ...assigned, updatedAt: now }, state.cards, state.profiles);
            }
            return p;
          })
        }));
      },

      assignCardsSequentially: (cardIds, profileIds) => {
        if (cardIds.length === 0 || profileIds.length === 0) return;
        get().pushHistory(`Rotate ${cardIds.length} cards across ${profileIds.length} profiles`);
        const cardMap = new Map(get().cards.map(c => [c.id, c]));
        const positions = new Map<string, number>();
        profileIds.forEach((id, index) => { if (!positions.has(id)) positions.set(id, index); });
        const now = new Date().toISOString();
        set(state => ({
          profiles: state.profiles.map(p => {
            const idx = positions.get(p.id);
            if (idx !== undefined) {
              const assignedCardId = cardIds[idx % cardIds.length];
              const card = cardMap.get(assignedCardId);
              if (card) {
                const assigned = bindPaymentCard(p, card);
                return recheckCardAssignment(p, { ...assigned, updatedAt: now }, state.cards, state.profiles);
              }
            }
            return p;
          })
        }));
      },

      addSavedAddress: address => get().addSavedAddresses([address]),

      // IDs must stay unique when many addresses are pasted at once.
      addSavedAddresses: addresses => {
        const added: SavedAddress[] = addresses.map(address => ({ ...address, id: `addr-${crypto.randomUUID()}` }));
        set(state => ({
          savedAddresses: [...state.savedAddresses, ...added]
        }));
      },

      deleteSavedAddress: id => {
        set(state => ({
          savedAddresses: state.savedAddresses.filter(a => a.id !== id)
        }));
      },

      updateSavedAddress: (id,address) => {
        set(state=>({savedAddresses:state.savedAddresses.map(value=>value.id===id?{...address,id}:value)}));
      },

      addSavedList: list => {
        const newList: SavedList = {
          ...list,
          id: `list-${crypto.randomUUID()}`,
          createdAt: new Date().toISOString()
        };
        set(state => ({
          savedLists: [...state.savedLists, newList]
        }));
      },

      updateSavedList: (id, changes) => {
        set(state => ({ savedLists: state.savedLists.map(list => list.id === id ? { ...list, ...changes } : list) }));
      },

      deleteSavedList: id => {
        set(state => ({
          savedLists: state.savedLists.filter(l => l.id !== id)
        }));
      },

      addTemplate: template => {
        const newT: Template = {
          ...template,
          isDefault: false,
          id: `template-${Date.now()}`
        };
        set(state => ({
          templates: [...state.templates, newT]
        }));
      },

      updateTemplate: (id, updates) => {
        if (isStandardTemplate(id)) return;
        set(state => ({
          templates: state.templates.map(t => (t.id === id ? { ...t, ...updates, id, isDefault: false } : t))
        }));
      },

      deleteTemplate: id => {
        if (isStandardTemplate(id)) return;
        set(state => ({
          templates: state.templates.filter(t => t.id !== id),
          activeTemplateId: state.activeTemplateId === id ? DEFAULT_TEMPLATE.id : state.activeTemplateId
        }));
      },

      setActiveTemplateId: id => {
        if (get().templates.some(template => template.id === id)) set({ activeTemplateId: id });
      },

      exportAllDataJson: () => {
        const state = get();
        const exportObj = {
          version: '1.0.0',
          appName: 'Habibi Cart',
          exportedAt: new Date().toISOString(),
          activeTemplateId: state.activeTemplateId,
          profiles: state.profiles,
          groups: state.groups,
          cards: state.cards,
          savedAddresses: state.savedAddresses,
          savedLists: state.savedLists,
          templates: state.templates
        };
        return JSON.stringify(withoutSecurityCodes(exportObj), null, 2);
      },

      restoreRecovery: null,
      recoverBeforeRestore: () => {
        const recovery=get().restoreRecovery;
        if(!recovery) return;
        get().pushHistory('Full data restore');
        set({...snapshotLibrary(recovery),restoreRecovery:null,preview:null,selectedProfileIds:[]});
      },
      importAllDataJson: json => {
        try {
          const restored=parseLibraryBackup(json);
          const recovery=snapshotLibrary(get());
          get().pushHistory('Full data restore');
          set({...restored,restoreRecovery:recovery,preview:null,selectedProfileIds:[]});
          return true;
        } catch { return false; }
      },

      resetToEmptyLibrary: () => {
        set({ restoreRecovery:null,
          profiles: [],
          groups: [createPersonalGroup()],
          cards: [],
          savedAddresses: [],
          savedLists: [],
          ...reconcileTemplates(),
          filterGroupId: 'all',
          selectedProfileIds: [],
          history: []
        });
      }
    }),
    {
      name: 'profileforge_storage',
      version: 2,
      migrate: persisted => migrateProfileLibrary((persisted ?? {}) as ProfileStore),
      merge: (persisted, current) => {
        const saved = persisted ? migrateProfileLibrary(persisted as Partial<ProfileStore>) : undefined;
        return {
          ...current, ...saved, activeTab: current.activeTab,
          filterGroupId: 'all',
          ...reconcileTemplates(saved?.templates, saved?.activeTemplateId),
          generationPreferences: createGenerationPreferences(saved?.generationPreferences)
        };
      },
      partialize: state => ({
        generationPreferences: state.generationPreferences,
        profiles: state.profiles,
        groups: state.groups,
        cards: state.cards,
        savedAddresses: state.savedAddresses,
        savedLists: state.savedLists,
        templates: state.templates,
        activeTemplateId: state.activeTemplateId,
        restoreRecovery: state.restoreRecovery
      })
    },
    value => compactLibraryForStorage(withoutSecurityCodes(value))
  )
);
