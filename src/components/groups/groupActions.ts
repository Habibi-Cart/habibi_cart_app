import { FolderOpen, FolderPlus, Edit2, Trash2, Download, Zap, ScanSearch, ArrowUp, ArrowDown, ArrowUpToLine, ArrowDownToLine } from 'lucide-react';
import { useProfileStore } from '../../store/useProfileStore';
import type { Group } from '../../types';
import { exportProfilesWithCards, referenceOnlyCards, referenceOnlyWarning } from '../../utils/cardCsv';
import { downloadFile, exportExtension, exportMimeType } from '../../utils/profileExport';
import { reviewExport, verifyExport } from '../../utils/transferReview';
import { DEFAULT_TEMPLATE } from '../../utils/csvHandler';
import type { ContextMenuItem } from '../common/ContextMenu';
import { linkedCardIssues } from '../../utils/cardConsistency';

export const PRESET_COLORS = [
  '#6366f1', '#8b5cf6', '#ec4899', '#f43f5e',
  '#f97316', '#f59e0b', '#10b981', '#06b6d4',
  '#3b82f6', '#0ea5e9', '#64748b', '#475569'
];

export async function exportGroupProfiles(groupId: string) {
  const state = useProfileStore.getState();
  const group = state.groups.find(g => g.id === groupId);
  if (!group) return;
  const target = state.profiles.filter(p => p.groupId === groupId);
  const cardProblems = target.flatMap(p => linkedCardIssues(p, state.cards).map(reason => `${p.profileName}: ${reason}`));
  if (cardProblems.length) { state.showToast(`${cardProblems.join(' ')} No profiles exported. Review these profiles or explicitly select unaffected profiles.`); return; }
  const review = reviewExport(target, false, state.cards);
  if (!review.profiles.length) {
    state.showToast(review.omitted.map(({ profile, reasons }) => `${profile.profileName}: ${reasons.join(' ') || 'Marked Incomplete.'}`).join(' ') || 'No ready profiles in this group to export.');
    return;
  }
  const template = state.templates.find(template => template.id === state.activeTemplateId) || DEFAULT_TEMPLATE;
  try {
    // Cards saved only by their last 4 digits export as ****1234, after asking.
    const references = referenceOnlyCards(review.profiles, template, state.cards);
    if (references.length && !window.confirm(referenceOnlyWarning(references))) return;
    const output = await exportProfilesWithCards(review.profiles, template, state.cards, undefined, state.groups, { allowCardReferences: true, readVault: () => useProfileStore.getState().cards });
    verifyExport(output, review.profiles, template);
    downloadFile(output, `HabibiCart_${group.name.replace(/\s+/g, '_')}_${Date.now()}.${exportExtension(template)}`, exportMimeType(template));
    state.showToast(`Exported ${review.profiles.length} profiles from "${group.name}".`);
  } catch (error) {
    state.showToast(error instanceof Error ? error.message : 'Export failed.');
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
