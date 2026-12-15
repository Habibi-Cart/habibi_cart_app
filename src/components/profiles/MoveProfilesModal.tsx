import React, { useMemo, useState } from 'react';
import { X, FolderInput, CopyPlus, AlertTriangle, WandSparkles, FolderPlus } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { autoRenames, firstLastName, moveNameConflicts, moveNameErrors } from '../../utils/profileMove';
import { PRESET_COLORS } from '../groups/groupActions';

const NEW_GROUP = '__new__';

/** Opens for `profileTransfer` in the store: move or copy profiles to another group. */
export const MoveProfilesModal: React.FC = () => {
  const transfer = useProfileStore(s => s.profileTransfer);
  return transfer ? <TransferForm key={`${transfer.mode}:${transfer.ids.join('|')}`} {...transfer} /> : null;
};

/** Move or copy profiles to another group, resolving profile names already used there. */
const TransferForm: React.FC<{ ids: string[]; mode: 'move' | 'copy'; sourceGroupId: string }> = ({ ids, mode: initialMode, sourceGroupId }) => {
  const { profiles, groups, moveProfilesToGroup, copyProfilesToGroup, addGroup, showToast, setProfileTransfer } = useProfileStore(useShallow(s => ({
    profiles: s.profiles,
    groups: s.groups,
    moveProfilesToGroup: s.moveProfilesToGroup,
    copyProfilesToGroup: s.copyProfilesToGroup,
    addGroup: s.addGroup,
    showToast: s.showToast,
    setProfileTransfer: s.setProfileTransfer
  })));
  const onClose = () => setProfileTransfer(null);
  const [mode, setMode] = useState(initialMode);
  const destinations = groups.filter(g => g.id !== sourceGroupId);
  const [groupId, setGroupId] = useState(destinations[0]?.id || NEW_GROUP);
  const [newName, setNewName] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});
  const creating = groupId === NEW_GROUP;
  const destination = groups.find(g => g.id === groupId);
  const profileMap = useMemo(() => new Map(profiles.map(p => [p.id, p])), [profiles]);
  // A brand-new group is empty, so nothing can clash there.
  const conflicts = useMemo(() => destination ? moveNameConflicts(profiles, ids, groupId) : [], [profiles, ids, groupId, destination]);
  const renames = Object.fromEntries(conflicts.map(id => [id, names[id] ?? profileMap.get(id)?.profileName ?? '']));
  const errors = destination ? moveNameErrors(profiles, ids, groupId, renames) : {};
  const blocked = creating ? !newName.trim() || groups.some(g => g.name.trim().toLowerCase() === newName.trim().toLowerCase()) : !destination || Object.keys(errors).length > 0;
  const verb = mode === 'move' ? 'Move' : 'Copy';
  const count = `${ids.length} ${ids.length === 1 ? 'Profile' : 'Profiles'}`;

  const run = (finalNames: Record<string, string>) => {
    let target = groupId;
    if (creating) target = addGroup(newName.trim(), PRESET_COLORS[groups.length % PRESET_COLORS.length]).id;
    const error = (mode === 'move' ? moveProfilesToGroup : copyProfilesToGroup)(ids, target, creating ? {} : finalNames);
    if (error) showToast(error);
    else onClose();
  };
  const field = 'rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-indigo-500';
  const secondary = 'inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors';
  const tab = (active: boolean) => `flex flex-1 items-center justify-center gap-1.5 py-1.5 font-medium rounded-lg transition-all ${active ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 font-semibold shadow-2xs' : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'}`;
  const Icon = mode === 'move' ? FolderInput : CopyPlus;

  return (
    <div role="dialog" aria-modal="true" aria-label={`${verb} Profiles`} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4" onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      <div className="flex max-h-[92vh] w-full max-w-xl flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 overflow-hidden animate-in">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-5 py-4 bg-slate-50/50 dark:bg-slate-800/50">
          <div className="flex items-center gap-2">
            <Icon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h3 className="font-semibold text-sm">{verb} {count}</h3>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 hover:text-slate-700 dark:hover:text-slate-300">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          <div className="flex rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-800/70 p-1">
            <button type="button" aria-pressed={mode === 'move'} className={tab(mode === 'move')} onClick={() => setMode('move')}><FolderInput className="h-3.5 w-3.5" />Move</button>
            <button type="button" aria-pressed={mode === 'copy'} className={tab(mode === 'copy')} onClick={() => setMode('copy')}><CopyPlus className="h-3.5 w-3.5" />Copy</button>
          </div>
          <p className="text-slate-500 dark:text-slate-400">{mode === 'move' ? 'The profiles leave this group and keep their cards, status and details.' : 'New copies are added to the destination; the originals stay where they are.'}</p>

          <label className="block space-y-1 font-medium">Destination group
            <select aria-label="Destination group" autoFocus value={groupId} onChange={e => { setGroupId(e.target.value); setNames({}); }} className={`${field} w-full py-2 font-normal`}>
              {destinations.map(g => <option key={g.id} value={g.id}>{g.name} ({profiles.filter(p => p.groupId === g.id).length})</option>)}
              <option value={NEW_GROUP}>+ New group…</option>
            </select>
          </label>

          {creating && (
            <label className="block space-y-1 font-medium">New group name
              <span className="relative block">
                <FolderPlus className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input aria-label="New group name" autoFocus value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Target Drop 2" className={`${field} w-full pl-8 font-normal`} />
              </span>
              {groups.some(g => g.name.trim().toLowerCase() === newName.trim().toLowerCase()) && <span className="block font-normal text-red-600 dark:text-red-400">A group with this name already exists.</span>}
            </label>
          )}

          {conflicts.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-2.5 text-amber-800 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-px" />
                <span>
                  {conflicts.length === 1 ? '1 profile name is' : `${conflicts.length} profile names are`} already used in {destination?.name}.
                  Fix {conflicts.length === 1 ? 'it' : 'them'} below, or auto-rename to First.Last.
                </span>
              </div>
              <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
                {conflicts.map(id => {
                  const p = profileMap.get(id);
                  if (!p) return null;
                  return (
                    <div key={id} className="space-y-1 border-b border-slate-100 dark:border-slate-800 px-3 py-2 last:border-b-0">
                      <div className="flex items-center gap-3">
                        <span className="w-32 shrink-0 truncate font-medium" title={p.profileName}>{p.profileName}</span>
                        <input aria-label={`New name for ${p.profileName}`} value={renames[id]} onChange={e => setNames(prev => ({ ...prev, [id]: e.target.value }))} placeholder={firstLastName(p)} className={`${field} min-w-0 flex-1 ${errors[id] ? 'border-red-300 dark:border-red-800' : ''}`} />
                      </div>
                      {errors[id] && <p className="pl-[8.75rem] text-[11px] text-red-600 dark:text-red-400">{errors[id]}</p>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 dark:border-slate-800 px-5 py-3.5 bg-slate-50/50 dark:bg-slate-800/50">
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 text-xs font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors">Cancel</button>
          {conflicts.length > 0 && (
            <button type="button" onClick={() => run(autoRenames(profiles, ids, groupId))} className={secondary}>
              <WandSparkles className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
              Auto-Rename &amp; {verb}
            </button>
          )}
          <button type="button" onClick={() => run(renames)} disabled={blocked} className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors disabled:opacity-40">
            <Icon className="h-3.5 w-3.5" />
            {conflicts.length ? `${verb} with These Names` : creating ? `${verb} to New Group` : `${verb} to ${destination?.name || 'Group'}`}
          </button>
        </div>
      </div>
    </div>
  );
};
