export interface ProfileSelectionAnchor { id: string; scope: string }
export interface ProfileSelectionOptions { orderedIds: readonly string[]; shiftKey?: boolean; scopeKey: string }

/** Ranges follow the filtered, sorted list, including its other pages. */
export function changeProfileSelection(selectedIds: readonly string[], anchor: ProfileSelectionAnchor | null, id: string, options?: ProfileSelectionOptions) {
  const scope = options?.scopeKey ?? '';
  const allowed = options ? new Set(options.orderedIds) : undefined;
  if (allowed && !allowed.has(id)) return { selectedProfileIds: [...selectedIds], profileSelectionAnchor: anchor };
  const selected = new Set(selectedIds.filter(key => !allowed || allowed.has(key)));
  const start = options?.shiftKey && selected.size && anchor?.scope === scope ? options.orderedIds.indexOf(anchor.id) : -1;
  const end = options?.orderedIds.indexOf(id) ?? -1;
  const range = start >= 0 && end >= 0 ? options!.orderedIds.slice(Math.min(start, end), Math.max(start, end) + 1) : [id];
  const removing = selected.has(id);
  for (const key of range) {
    if (removing) selected.delete(key);
    else selected.add(key);
  }
  return {
    selectedProfileIds: [...selected],
    profileSelectionAnchor: start >= 0 ? anchor : { id, scope }
  };
}
