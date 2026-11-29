import { Edit2, Sparkles, Copy, Shuffle, CreditCard, Edit3, CopyPlus, FolderInput, AlertTriangle, RotateCcw, Trash2, Mail, User, MapPin, EyeOff, CheckCircle2 } from 'lucide-react';
import { validateProfile } from '../../utils/validator';
import { useProfileStore } from '../../store/useProfileStore';
import type { Profile } from '../../types';
import type { ContextMenuItem } from '../common/ContextMenu';
import {billingNameCorrection} from '../../utils/profileQuickEdits';
import {ignoredWarningChanges} from '../../utils/profileWarnings';
import {fixProfileBillingName,reviewProfileWarnings} from './profileWarningActions';

const copyText = (value: string, label: string) => {
  navigator.clipboard?.writeText(value).then(
    () => useProfileStore.getState().showToast(`Copied ${label}.`),
    () => useProfileStore.getState().showToast(`Could not copy ${label}.`)
  );
};

/** Hide every current warning on these profiles; errors still show. */
export function ignoreWarnings(ids: readonly string[]) {
  const state = useProfileStore.getState();
  const selected = new Set(ids);
  let count = 0;
  const updates = new Map(state.profiles.filter(p => selected.has(p.id)).map(p => {
    const validation=validateProfile(p,[],state.cards);
    const warnings = [...validation.issues,...(validation.information??[])].filter(i => i.severity === 'warning');
    if (warnings.length) count++;
    return [p.id, ignoredWarningChanges(p,warnings)];
  }));
  if (!count) return;
  const failure=state.bulkUpdateProfiles([...updates.keys()], p => updates.get(p.id)!);
  if(failure){state.showToast(failure);return;}
  state.showToast(`Ignoring warnings on ${count} profile${count === 1 ? '' : 's'}. Open a profile's status to restore them.`);
}

/**
 * Right-click actions for a profile row or card. When the clicked profile is part of a
 * multi-selection, list actions apply to every selected profile in `visible`.
 */
export function profileMenuItems(profile: Profile, visible: readonly Profile[]): ContextMenuItem[] {
  const state = useProfileStore.getState();
  const selected = new Set(state.selectedProfileIds);
  const targets = selected.has(profile.id) ? visible.filter(p => selected.has(p.id)) : [profile];
  const many = targets.length > 1;
  const ids = targets.map(p => p.id);
  const n = ids.length;
  const plural = n === 1 ? 'profile' : `${n} profiles`;
  const withSelection = (action: () => void) => () => { useProfileStore.getState().selectAllProfiles(ids); action(); };
  const transfer = (mode: 'move' | 'copy') => () => useProfileStore.getState().setProfileTransfer({ ids, mode, sourceGroupId: profile.groupId });
  const incomplete = targets.every(p => p.status === 'incomplete');
  const address = [profile.shippingAddress1, profile.shippingAddress2, `${profile.shippingCity}, ${profile.shippingState} ${profile.shippingZip}`].filter(Boolean).join(', ');
  const name = profile.shippingName || `${profile.shippingFirstName} ${profile.shippingLastName}`.trim();

  const items: ContextMenuItem[] = [{ heading: many ? `${n} selected profiles` : profile.profileName }];
  if (targets.some(p => p.status === 'incomplete')) items.push({
    label: 'Move to Completed', icon: CheckCircle2, onSelect: () => {
      const failure = useProfileStore.getState().moveToCompleted(ids);
      if (failure) useProfileStore.getState().showToast(failure);
    }
  });
  if(!many){const validation=validateProfile(profile,[],state.cards);if(billingNameCorrection(profile,state.cards).changes)items.push({label:'Fix Warning',icon:Sparkles,onSelect:()=>fixProfileBillingName(profile.id)});if(validation.issues.length||validation.information?.length||validation.ignored?.length)items.push({label:'Review Warning',icon:AlertTriangle,onSelect:()=>reviewProfileWarnings(profile.id)});}
  if (!many) items.push(
    { label: 'Edit profile', icon: Edit2, onSelect: () => state.openEditProfile(profile.id) },
    { label: 'Clone & jig', icon: Sparkles, onSelect: () => state.cloneAndJigProfile(profile.id) },
    { label: 'Duplicate', icon: Copy, onSelect: () => state.duplicateProfile(profile.id) }
  );
  items.push(
    { label: `Rejig ${many ? 'addresses' : 'address'}`, icon: Shuffle, onSelect: () => state.bulkJigProfiles(ids) },
    { label: 'Assign card…', icon: CreditCard, onSelect: withSelection(() => useProfileStore.getState().setAssignCardModalOpen(true)) },
    { label: many ? `Bulk edit ${plural}…` : 'Bulk edit…', icon: Edit3, onSelect: withSelection(() => useProfileStore.getState().setBulkEditModalOpen(true)) },
    { divider: true },
    { label: 'Copy to group…', icon: CopyPlus, onSelect: transfer('copy') },
    { label: 'Move to group…', icon: FolderInput, onSelect: transfer('move') },
    incomplete
      ? { label: 'Retry incomplete', icon: RotateCcw, onSelect: () => state.retryIncomplete(ids, profile.groupId) }
      : { label: 'Mark incomplete', icon: AlertTriangle, onSelect: () => state.moveToIncomplete(ids, profile.groupId, 'Moved manually to Incomplete') },
    { label: 'Ignore warnings', icon: EyeOff, disabled: !targets.some(p => {const v=validateProfile(p,[],state.cards);return [...v.issues,...(v.information??[])].some(i=>i.severity==='warning');}), onSelect: () => ignoreWarnings(ids) }
  );
  if (!many) items.push(
    { divider: true },
    { label: 'Copy email', icon: Mail, disabled: !profile.email, onSelect: () => copyText(profile.email, 'email') },
    { label: 'Copy name', icon: User, disabled: !name, onSelect: () => copyText(name, 'name') },
    { label: 'Copy address', icon: MapPin, disabled: !profile.shippingAddress1, onSelect: () => copyText(address, 'address') }
  );
  items.push(
    { divider: true },
    {
      label: `Delete ${plural}`, icon: Trash2, danger: true, onSelect: () => {
        if (window.confirm(many ? `Delete ${n} selected profiles?` : `Delete profile "${profile.profileName}"?`)) useProfileStore.getState().deleteMultipleProfiles(ids);
      }
    }
  );
  return items;
}
