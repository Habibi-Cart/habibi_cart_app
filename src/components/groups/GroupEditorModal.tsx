import React, { useState } from 'react';
import { Check, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { PRESET_COLORS } from './groupActions';

/** Create or edit a group. Opened through the store so any view (or a right-click) can use it. */
export const GroupEditorModal: React.FC = () => {
  const editor = useProfileStore(s => s.groupEditor);
  return editor ? <GroupEditorForm key={editor.groupId || 'new'} groupId={editor.groupId} /> : null;
};

const GroupEditorForm: React.FC<{ groupId: string | null }> = ({ groupId }) => {
  const { groups, addGroup, updateGroup, closeGroupEditor, showToast } = useProfileStore(useShallow(s => ({
    groups: s.groups,
    addGroup: s.addGroup,
    updateGroup: s.updateGroup,
    closeGroupEditor: s.closeGroupEditor,
    showToast: s.showToast
  })));
  const editing = groups.find(g => g.id === groupId);
  const [name, setName] = useState(editing?.name || '');
  const [color, setColor] = useState(editing?.color || PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)]);
  const [description, setDescription] = useState(editing?.description || '');
  const field = 'w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500';

  const save = () => {
    if (!name.trim()) return;
    if (editing) {
      updateGroup(editing.id, { name: name.trim(), color, description: description.trim() });
      showToast(`Updated group "${name.trim()}".`);
    } else {
      addGroup(name.trim(), color, description.trim());
      showToast(`Created group "${name.trim()}".`);
    }
    closeGroupEditor();
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={editing ? 'Edit Group' : 'Create Group'} onKeyDown={e => { if (e.key === 'Escape') closeGroupEditor(); }} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-900 dark:text-slate-100 overflow-hidden animate-in">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-5 py-4 bg-slate-50/50 dark:bg-slate-800/50">
          <h3 className="font-semibold text-sm">{editing ? 'Edit Group' : 'Create New Group'}</h3>
          <button type="button" aria-label="Close" onClick={closeGroupEditor} className="rounded-lg p-1 text-slate-400 dark:text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 hover:text-slate-700 dark:hover:text-slate-300">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form className="p-5 space-y-4 text-xs" onSubmit={e => { e.preventDefault(); save(); }}>
          <label className="block space-y-1 font-medium text-slate-700 dark:text-slate-300">Group Name *
            <input type="text" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Nike SNKRS, Shopify EU, Target Drop 1" className={`${field} font-normal`} />
          </label>
          <div className="space-y-1.5">
            <span className="font-medium text-slate-700 dark:text-slate-300">Group Color Tag</span>
            <div className="flex flex-wrap gap-2">
              {PRESET_COLORS.map(c => (
                <button key={c} type="button" aria-label={`Color ${c}`} aria-pressed={color === c} onClick={() => setColor(c)} style={{ backgroundColor: c }}
                  className={`h-6 w-6 rounded-full border-2 transition-transform ${color === c ? 'border-slate-900 dark:border-white scale-110 shadow-xs' : 'border-transparent hover:scale-105'}`} />
              ))}
            </div>
          </div>
          <label className="block space-y-1 font-medium text-slate-700 dark:text-slate-300">Notes & Retailer Rules (Optional)
            <textarea rows={3} value={description} onChange={e => setDescription(e.target.value)} placeholder="Add useful notes for this group..." className={`${field} font-normal`} />
          </label>
          <button type="submit" hidden />
        </form>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 dark:border-slate-800 px-5 py-3.5 bg-slate-50/50 dark:bg-slate-800/50">
          <button type="button" onClick={closeGroupEditor} className="px-3.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-700/60 rounded-lg transition-colors">Cancel</button>
          <button type="button" onClick={save} disabled={!name.trim()} className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white shadow-xs transition-colors disabled:opacity-40">
            <Check className="h-3.5 w-3.5" />
            <span>Save Group</span>
          </button>
        </div>
      </div>
    </div>
  );
};
