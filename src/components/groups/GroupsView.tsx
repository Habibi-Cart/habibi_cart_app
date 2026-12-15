import React, { useState } from 'react';
import {
  FolderPlus,
  Edit2,
  Trash2,
  Download,
  Users,
  Check,
  ArrowRight,
  Search
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useProfileStore } from '../../store/useProfileStore';
import { useContextMenu } from '../common/ContextMenu';
import { deleteGroupWithConfirm, exportGroupProfiles, groupMenuItems, newGroupMenuItems, openGroup } from './groupActions';

export const GroupsView: React.FC = () => {
  const {
    groups,
    setDupesGroupId,
    setIncompleteView,
    profiles,
    setFilterGroupId,
    setActiveTab,
    openGroupEditor,
    searchQuery: globalSearch
  } = useProfileStore(useShallow(s => ({
    groups: s.groups,
    setDupesGroupId: s.setDupesGroupId,
    setIncompleteView: s.setIncompleteView,
    profiles: s.profiles,
    setFilterGroupId: s.setFilterGroupId,
    setActiveTab: s.setActiveTab,
    openGroupEditor: s.openGroupEditor,
    searchQuery: s.searchQuery
  })));
  const contextMenu = useContextMenu();

  const [searchQuery, setSearchQuery] = useState('');
  const openAdd = () => openGroupEditor(null);
  const openEdit = (g: { id: string }) => openGroupEditor(g.id);
  const handleExportGroup = (groupId: string) => { void exportGroupProfiles(groupId); };
  const handleViewProfiles = openGroup;

  const filteredGroups = groups.filter(g => {
    const query = (searchQuery || globalSearch).trim().toLowerCase();
    if (!query) return true;
    return g.name.toLowerCase().includes(query) || (g.description || '').toLowerCase().includes(query) ||
      profiles.some(p => p.groupId === g.id && [p.profileName, p.shippingName, p.email, p.shippingCity, p.cardNickname].some(value => value?.toLowerCase().includes(query)));
  });

  return (
    <div className="flex-1 flex flex-col overflow-y-auto bg-slate-50/60 dark:bg-slate-800/60 p-6 space-y-6" onContextMenu={e => contextMenu.open(e, newGroupMenuItems())}>
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Groups</h1>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-400 border border-indigo-200/60 dark:border-indigo-800/60">
              {groups.length} {groups.length === 1 ? 'Group' : 'Groups'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Choose a group to manage its profiles, or create a new group.
          </p>
        </div>

        <button
          type="button"
          onClick={openAdd}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors self-start sm:self-auto"
        >
          <FolderPlus className="h-4 w-4" />
          <span>New Group</span>
        </button>
      </div>

      {/* Filter / Search Bar */}
      <div className="flex items-center justify-between gap-3 bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800/80 shadow-2xs">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search groups by name or notes..."
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>
        <div className="text-xs text-slate-400 dark:text-slate-500 pr-2">
          {groups.length} total {groups.length === 1 ? 'group' : 'groups'}
        </div>
      </div>

      {/* Groups Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredGroups.map(group => {
          const groupProfiles = profiles.filter(p => p.groupId === group.id);
          const readyCount = groupProfiles.filter(p => p.status !== 'incomplete').length;
          const incompleteCount = groupProfiles.length - readyCount;
          const isEmpty = groupProfiles.length === 0;
          const percentReady = isEmpty ? 0 : Math.round((readyCount / groupProfiles.length) * 100);

          return (
            <div
              key={group.id}
              role="group"
              aria-label={`Group ${group.name}`}
              onClick={() => handleViewProfiles(group.id)}
              onContextMenu={e => contextMenu.open(e, groupMenuItems(group))}
              className="cursor-pointer rounded-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between space-y-4 hover:border-slate-300 dark:hover:border-slate-700 hover:shadow-md transition-all shadow-2xs group"
            >
              <div className="space-y-3">
                {/* Header with Color Dot & Actions */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="h-3 w-3 rounded-full shrink-0 ring-2 ring-white shadow-2xs"
                      style={{ backgroundColor: group.color || '#6366f1' }}
                    />
                    <h3 className="font-semibold text-sm text-slate-900 dark:text-slate-100 truncate max-w-[170px]"><button type="button" aria-label={`Open group ${group.name}`} onClick={event => { event.stopPropagation(); handleViewProfiles(group.id); }}>{group.name}</button></h3>
                  </div>

                  <div className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
                    <button
                      type="button"
                      title="Edit group"
                      onClick={event => { event.stopPropagation(); openEdit(group); }}
                      className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                    {groups.length > 1 && (
                      <button
                        type="button"
                        title="Delete group and its profiles"
                        onClick={event => {
                          event.stopPropagation();
                          deleteGroupWithConfirm(group);
                        }}
                        className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 min-h-[32px] leading-relaxed">
                  {group.description || 'No notes added for this group.'}
                </p>

                {/* Progress bar of readiness */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span>{isEmpty ? 'No profiles yet' : `${readyCount} of ${groupProfiles.length} ${groupProfiles.length === 1 ? 'profile' : 'profiles'} ready`}</span>
                    <span className="font-semibold">{isEmpty ? '—' : `${percentReady}%`}</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-indigo-500 transition-all duration-300"
                      style={{ width: `${percentReady}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Duplicate check & Incomplete badges */}
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={event => { event.stopPropagation(); setDupesGroupId(group.id); }}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300 transition-colors"
                >
                  Find Duplicates
                </button>
                {isEmpty ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500 font-medium px-2 py-0.5">
                    Empty group
                  </span>
                ) : incompleteCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterGroupId(group.id);
                      setIncompleteView(true);
                      setActiveTab('profiles');
                    }}
                    className="px-2.5 py-1 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/40 text-[11px] font-medium text-amber-800 dark:text-amber-400 transition-colors"
                  >
                    {incompleteCount} Needs Fix
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium px-2 py-0.5">
                    <Check className="h-3 w-3" />
                    All Valid
                  </span>
                )}
              </div>

              {/* Bottom Actions Bar */}
              <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => handleViewProfiles(group.id)}
                  className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 font-medium transition-colors"
                >
                  <Users className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
                  <span>View Profiles</span>
                  <ArrowRight className="h-3 w-3" />
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={event => { event.stopPropagation(); handleExportGroup(group.id); }}
                    disabled={!readyCount}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-medium transition-colors disabled:opacity-40"
                  >
                    <Download className="h-3 w-3 text-slate-500 dark:text-slate-400" />
                    <span>Export</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {contextMenu.menu}
    </div>
  );
};
