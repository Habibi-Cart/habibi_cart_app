import { FolderOpen, FolderPlus, Edit2, Trash2, Download, Zap, ScanSearch, ArrowUp, ArrowDown, ArrowUpToLine, ArrowDownToLine } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import type { Group } from '../../types';
import { exportProfilesWithCards, referenceOnlyCards, referenceOnlyWarning } from '../../utils/cardCsv';
import { exportExtension, exportMimeType, saveExportFile, summarizeExportIssues } from '../../utils/profileExport';
import { exportWarningsPrompt, reviewExport, verifyExport } from '../../utils/transferReview';
import { DEFAULT_TEMPLATE } from '../../utils/csvHandler';
import type { ContextMenuItem } from '../common/ContextMenu';
import { linkedCardIssues } from '../../utils/cardConsistency';
import { recheckCardAssignment } from '../../utils/profileWorkflow';
import { bindPaymentCard } from '../../utils/profileIdentity';

export const PRESET_COLORS = [
  '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e',
  '#f97316', '#f59e0b', '#10b981', '#06b6d4',
  '#3b82f6', '#0ea5e9', '#64748b', '#475569'
];

export async function exportGroupProfiles(groupId: string) {
  const state = useProfileStore.getState();
  const group = state.groups.find(g => g.id === groupId);
  if (!group) return;
  let target = state.profiles.filter(p => p.groupId === groupId);

  const canPromptConfirm = typeof window !== 'undefined' && typeof window.confirm === 'function';
  const refreshable = canPromptConfirm ? target.filter(p => linkedCardIssues(p, state.cards).length > 0 && !!p.cardId && state.cards.some(c => c.id === p.cardId)) : [];
  if (refreshable.length) {
    const ok = window.confirm(`${refreshable.length} profile${refreshable.length === 1 ? '' : 's'} in "${group.name}" link to a Card Vault card that was updated since they were saved.\n\nRefresh their card and billing details from Card Vault and export now?`);
    if (ok) {
      const updatedMap = new Map(refreshable.map(p => {
        const vaultCard = state.cards.find(c => c.id === p.cardId)!;
        return [p.id, recheckCardAssignment(p, bindPaymentCard(p, vaultCard, true), state.cards, target)];
      }));
      state.bulkUpdateProfiles([...updatedMap.keys()], p => updatedMap.get(p.id) ?? p);
      target = target.map(p => updatedMap.get(p.id) ?? p);
    }
  }

  const cardProblems = target.flatMap(p => linkedCardIssues(p, state.cards).map(reason => ({ label: p.profileName, reason })));
  if (cardProblems.length) {
    state.showToast(`${summarizeExportIssues(cardProblems)} No profiles exported.`);
    return;
  }
  const review = reviewExport(target, false, state.cards);
  if (!review.profiles.length) {
    state.showToast(summarizeExportIssues(review.omitted.map(({ profile, reasons }) => ({ label: profile.profileName, reason: reasons[0] || 'Marked Incomplete.' }))));
    return;
  }
  const template = state.templates.find(template => template.id === state.activeTemplateId) || DEFAULT_TEMPLATE;
  try {
    // Cards saved only by their last 4 digits export as ****1234, after asking.
    const references = referenceOnlyCards(review.profiles, template, state.cards);
    if (references.length && !window.confirm(referenceOnlyWarning(references))) return;
    if (review.warnings.length && !window.confirm(exportWarningsPrompt(review.warnings))) return;
    const output = await exportProfilesWithCards(review.profiles, template, state.cards, undefined, state.groups, { allowCardReferences: true, readVault: () => useProfileStore.getState().cards });
    verifyExport(output, review.profiles, template);
    const defaultFilename = `HabibiCart_${group.name.replace(/\s+/g, '_')}_${Date.now()}.${exportExtension(template)}`;
    const saved = await saveExportFile(output, defaultFilename, exportMimeType(template), `Export "${group.name}" (${template.name})`);
    if (saved.canceled) return;
    state.showToast(`Exported ${review.profiles.length} profile${review.profiles.length === 1 ? '' : 's'} from "${group.name}" to ${saved.filename || defaultFilename}.`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Export failed.';
    state.showToast(msg.length > 220 ? `${msg.slice(0, 220)}…` : msg);
  }
}

export function openGroup(groupId: string) {
  const state = useProfileStore.getState();
  state.setIncompleteView(false);
  state.setFilterGroupId(groupId);
  state.setActiveTab('profiles');
}

export function deleteGroupWithConfirm(group: Group) {
  const state = useProfileStore.getState();
  if (state.groups.length <= 1) { state.showToast('Keep at least one group. You can rename this group.'); return; }
  const count = state.profiles.filter(p => p.groupId === group.id).length;
  const message = count
    ? `Delete group "${group.name}" and all ${count} profile${count === 1 ? '' : 's'} in it?\n\nThe profiles are permanently deleted, not moved. This cannot be undone.`
    : `Delete group "${group.name}"? It has no profiles.`;
  if (window.confirm(message)) state.deleteGroup(group.id);
}

/** Right-click actions for a group, shared by the sidebar and the Groups page. */
export function groupMenuItems(group: Group): ContextMenuItem[] {
  const state = useProfileStore.getState();
  const count = state.profiles.filter(p => p.groupId === group.id).length;
  const index = state.groups.findIndex(g => g.id === group.id);
  const move = (targetId: string, position: 'before' | 'after') => useProfileStore.getState().moveGroup(group.id, targetId, position);
  return [
    { heading: `${group.name} · ${count} profile${count === 1 ? '' : 's'}` },
    { label: 'Open group', icon: FolderOpen, onSelect: () => openGroup(group.id) },
    { label: 'New profiles in group', icon: Zap, onSelect: () => { openGroup(group.id); useProfileStore.getState().setBulkModalOpen(true); } },
    { label: 'Find duplicates', icon: ScanSearch, onSelect: () => useProfileStore.getState().setDupesGroupId(group.id), disabled: !count },
    { label: 'Export ready profiles', icon: Download, onSelect: () => { void exportGroupProfiles(group.id); }, disabled: !count },
    { divider: true },
    { label: 'Rename / edit group', icon: Edit2, onSelect: () => useProfileStore.getState().openGroupEditor(group.id) },
    { label: 'New group', icon: FolderPlus, onSelect: () => useProfileStore.getState().openGroupEditor(null) },
    { divider: true },
    { label: 'Move to top', icon: ArrowUpToLine, disabled: index <= 0, onSelect: () => move(state.groups[0].id, 'before') },
    { label: 'Move up', icon: ArrowUp, disabled: index <= 0, onSelect: () => move(state.groups[index - 1].id, 'before') },
    { label: 'Move down', icon: ArrowDown, disabled: index < 0 || index === state.groups.length - 1, onSelect: () => move(state.groups[index + 1].id, 'after') },
    { label: 'Move to bottom', icon: ArrowDownToLine, disabled: index < 0 || index === state.groups.length - 1, onSelect: () => move(state.groups[state.groups.length - 1].id, 'after') },
    { divider: true },
    { label: 'Delete group', icon: Trash2, danger: true, disabled: state.groups.length <= 1, onSelect: () => deleteGroupWithConfirm(group) }
  ];
}

/** Right-click on empty space where groups are listed. */
export function newGroupMenuItems(): ContextMenuItem[] {
  return [{ label: 'New group', icon: FolderPlus, onSelect: () => useProfileStore.getState().openGroupEditor(null) }];
}
