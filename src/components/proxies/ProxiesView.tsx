import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Copy, Download, Ellipsis, Folder, FolderInput, Layers, Lock, Network, Pencil, Plus, RefreshCw, Search, Trash2, Upload, Wrench, X } from 'lucide-react';
import type { EmailResult, ProxyGroup, ProxySettings } from '../../types/desktop';
import { EmailDialog } from '../emails/EmailAccountEditor';
import type { EmailApi } from '../emails/EmailAccountImport';
import { useContextMenu, type ContextMenuItem } from '../common/ContextMenu';
import './proxies.css';

type Proxy = ProxySettings['proxies'][number];
type Dialog =
  | { kind: 'create' }
  | { kind: 'import' }
  | { kind: 'rename'; id: string }
  | { kind: 'delete-group'; id: string }
  | { kind: 'remove'; ids: string[] }
  | { kind: 'move'; ids: string[] }
  | { kind: 'edit'; id: string; line: string; groupId: string }
  | { kind: 'bulk-edit'; ids: string[] }
  | { kind: 'repair-broken' };
type Feedback = { message: string; issues?: { line: number; message: string }[] };

const batchLimit = 1000;
const quantity = (count: number, singular: string, plural = singular + 's') =>
  count.toLocaleString() + ' ' + (count === 1 ? singular : plural);

export function ProxiesView() {
  const api = window.desktopApp?.outlook;
  return api?.listProxies && window.desktopApp?.platform !== 'web' ? <ProxyGroups api={api}/>
    : <section className="proxy-workspace"><header className="proxy-header"><div><h1><Network size={23}/>Proxies</h1>
      <p>Open the Habibi Cart desktop app to manage proxies.</p></div></header></section>;
}

function ProxyGroups({ api }: { api: EmailApi }) {
  const [settings, setSettings] = useState<ProxySettings>();
  const [groupId, setGroupId] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadKey, setLoadKey] = useState(0);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState<Feedback>();
  const pending = useRef(false);
  const selectAll = useRef<HTMLInputElement>(null);
  const tableScroll = useRef<HTMLDivElement>(null);
  const context = useContextMenu('proxies-context-menu');

  const applySettings = useCallback((value: ProxySettings) => {
    setSettings(value);
    setGroupId(current => value.groups.some(group => group.id === current) ? current : '');
  }, []);

  useEffect(() => {
    let active = true;
    api.listProxies().then(result => {
      if (!active) return;
      if (result.error !== undefined) setError(result.error);
      else applySettings(result.value);
    }).catch(() => { if (active) setError('Could not load saved proxies.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, applySettings, loadKey]);

  const groups = settings?.groups ?? [];
  const proxies = settings?.proxies ?? [];
  const brokenAccounts = settings?.brokenAccounts ?? [];
  const groupNames = new Map(groups.map(group => [group.id, group.name]));
  const current = groups.find(group => group.id === groupId);
  const scoped = current ? proxies.filter(proxy => proxy.groupId === current.id) : proxies;
  const query = filter.trim().toLowerCase();
  const visible = query ? scoped.filter(proxy => proxy.server.toLowerCase().includes(query)
    || groupNames.get(proxy.groupId)?.toLowerCase().includes(query)) : scoped;
  const selectedIds = new Set(selected);
  const checked = visible.filter(proxy => selectedIds.has(proxy.id));
  const allChecked = visible.length > 0 && checked.length === visible.length;
  const partlyChecked = checked.length > 0 && !allChecked;
  const locked = checked.some(proxy => proxy.running);
  const controlsDisabled = busy || loading;
  const overBatchLimit = checked.length > batchLimit;
  const bulkDisabled = controlsDisabled || locked || overBatchLimit;

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = partlyChecked;
  }, [partlyChecked, visible.length]);

  function clearSelection() {
    setSelected([]);
  }
  function chooseGroup(id: string) {
    setGroupId(id);
    setFilter('');
    clearSelection();
    if (tableScroll.current) tableScroll.current.scrollTop = 0;
  }
  function changeFilter(value: string) {
    setFilter(value);
    clearSelection();
    if (tableScroll.current) tableScroll.current.scrollTop = 0;
  }
  function refresh() {
    clearSelection();
    setFeedback(undefined);
    setError('');
    setLoading(true);
    setLoadKey(key => key + 1);
  }
  function open(next: Dialog) {
    setError('');
    setDialog(next);
  }
  function close() {
    if (!pending.current) {
      setError('');
      setDialog(undefined);
    }
  }

  async function run<T extends ProxySettings>(operation: () => Promise<EmailResult<T>>, saved: (value: T) => Feedback) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setFeedback(undefined);
    try {
      const result = await operation();
      if (result.error !== undefined) {
        setError(result.error);
        const latest = await api.listProxies().catch(() => undefined);
        if (latest?.value) applySettings(latest.value);
        return;
      }
      applySettings(result.value);
      clearSelection();
      setFeedback(saved(result.value));
      setDialog(undefined);
    } catch {
      setError('Could not complete the proxy request.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function handleCopy(ids?: string[]) {
    if (!api.copyProxies || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const payload = ids?.length ? { ids } : current ? { groupId: current.id } : {};
      const result = await api.copyProxies(payload);
      if (result.error !== undefined) setError(result.error);
      else setFeedback({ message: `Copied ${quantity(result.value.count, 'proxy', 'proxies')} to clipboard.` });
    } catch {
      setError('Could not copy proxies to clipboard.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function handleExport(ids?: string[]) {
    if (!api.exportProxies || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const payload = ids?.length ? { ids } : current ? { groupId: current.id } : {};
      const result = await api.exportProxies(payload);
      if (result.error !== undefined) setError(result.error);
      else if (!result.value.cancelled) {
        setFeedback({ message: `Exported ${quantity(result.value.count, 'proxy', 'proxies')}.` });
      }
    } catch {
      setError('Could not export proxies.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function handleOpenEdit(proxy: Proxy) {
    if (!api.getProxyForEdit || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api.getProxyForEdit({ id: proxy.id });
      if (result.error !== undefined) setError(result.error);
      else setDialog({ kind: 'edit', id: result.value.id, line: result.value.line, groupId: result.value.groupId });
    } catch {
      setError('Could not load proxy details for editing.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function buildRowMenuItems(targets: Proxy[]): ContextMenuItem[] {
    const single = targets.length === 1 ? targets[0] : undefined;
    const ids = targets.map(p => p.id);
    const anyRunning = targets.some(p => p.running);
    const canMove = groups.some(g => targets.some(p => p.groupId !== g.id));
    const items: ContextMenuItem[] = [
      { heading: single ? single.server : `${targets.length} selected proxies` },
      ...(api.copyProxies ? [{
        label: single ? 'Copy proxy' : `Copy ${targets.length} proxies`,
        icon: Copy,
        disabled: controlsDisabled,
        onSelect: () => void handleCopy(ids)
      }] : []),
      ...(single && api.getProxyForEdit ? [{
        label: 'Edit proxy',
        icon: Pencil,
        disabled: controlsDisabled || anyRunning,
        onSelect: () => void handleOpenEdit(single)
      }] : []),
      ...(!single && api.bulkUpdateProxies ? [{
        label: `Bulk edit ${targets.length} proxies…`,
        icon: Pencil,
        disabled: controlsDisabled || anyRunning || ids.length > batchLimit,
        onSelect: () => open({ kind: 'bulk-edit', ids })
      }] : []),
      {
        label: single ? 'Move to group…' : `Move ${targets.length} proxies…`,
        icon: FolderInput,
        disabled: controlsDisabled || anyRunning || !canMove || ids.length > batchLimit,
        onSelect: () => open({ kind: 'move', ids })
      },
      ...(api.exportProxies ? [{
        label: single ? 'Export proxy' : `Export ${targets.length} proxies`,
        icon: Download,
        disabled: controlsDisabled,
        onSelect: () => void handleExport(ids)
      }] : []),
      { divider: true },
      {
        label: single ? 'Remove proxy' : `Remove ${targets.length} proxies`,
        icon: Trash2,
        danger: true,
        disabled: controlsDisabled || anyRunning || ids.length > batchLimit,
        onSelect: () => open({ kind: 'remove', ids })
      }
    ];
    return items;
  }

  const selectedGroup = dialog?.kind === 'rename' || dialog?.kind === 'delete-group'
    ? groups.find(group => group.id === dialog.id) : undefined;
  const rowsForReview = dialog?.kind === 'remove' ? proxies.filter(proxy => dialog.ids.includes(proxy.id))
    : dialog?.kind === 'delete-group' && selectedGroup ? proxies.filter(proxy => proxy.groupId === selectedGroup.id) : [];
  const accountsForReview = dialog?.kind === 'delete-group' && selectedGroup ? settings?.groupAccounts[selectedGroup.id] ?? []
    : rowsForReview.flatMap(proxy => proxy.accounts);

  return <section className="proxy-workspace" aria-label="Proxies workspace">
    <header className="proxy-header">
      <div><h1><Network size={23} aria-hidden="true"/>Proxies</h1><p>Manage saved proxy groups.</p></div>
      <div className="proxy-actions">
        <button type="button" className="proxy-button" disabled={controlsDisabled} onClick={() => open({ kind: 'create' })}><Plus size={15}/>Add group</button>
        {api.copyProxies && <button type="button" className="proxy-button" disabled={controlsDisabled || !scoped.length}
          title={current ? `Copy all proxies in ${current.name}` : 'Copy all saved proxies'}
          onClick={() => void handleCopy()}><Copy size={14} aria-hidden="true"/>Copy all</button>}
        {api.exportProxies && <button type="button" className="proxy-button" disabled={controlsDisabled || !scoped.length}
          title={current ? `Export all proxies in ${current.name}` : 'Export all saved proxies'}
          onClick={() => void handleExport()}><Download size={14} aria-hidden="true"/>Export</button>}
        <button type="button" className="proxy-button" title="Reload saved proxies and sign-in status" disabled={controlsDisabled}
          onClick={refresh}><RefreshCw size={15} aria-hidden="true"/>Refresh</button>
        <button type="button" className="proxy-button proxy-primary" disabled={controlsDisabled || !groups.length}
          title={groups.length ? undefined : 'Create a proxy group first'} onClick={() => open({ kind: 'import' })}><Upload size={15} aria-hidden="true"/>Add proxies</button>
      </div>
    </header>
    {error && !dialog && <p role="alert" className="proxy-banner proxy-error">{error}</p>}
    {brokenAccounts.length > 0 && <div className="proxy-banner proxy-warning-banner" role="region" aria-label="Broken proxy group references">
      <div className="proxy-banner-head">
        <p className="flex items-center gap-2">
          <AlertTriangle size={15} aria-hidden="true"/>
          <span>{quantity(brokenAccounts.length, 'saved Outlook connection')} {brokenAccounts.length === 1 ? 'points' : 'point'} to a deleted proxy group ({brokenAccounts.slice(0, 3).map(a => a.email).join(', ')}{brokenAccounts.length > 3 ? ` +${brokenAccounts.length - 3} more` : ''}).</span>
        </p>
        <button type="button" className="proxy-button" disabled={controlsDisabled} onClick={() => open({ kind: 'repair-broken' })}>
          <Wrench size={14} aria-hidden="true"/>Repair connections
        </button>
      </div>
    </div>}
    {feedback && <div className="proxy-banner">
      <div className="proxy-banner-head"><p role="status">{feedback.message}</p>
        <button type="button" className="proxy-icon-button" aria-label="Dismiss result" onClick={() => setFeedback(undefined)}><X size={15}/></button>
      </div>
      {!!feedback.issues?.length && <ul className="proxy-review-list" aria-label="Proxy import issues">
        {feedback.issues.map(issue => <li key={issue.line}><strong>Line {issue.line}</strong> · {issue.message}</li>)}
      </ul>}
    </div>}
    <div className="proxy-layout">
      <nav aria-label="Proxy groups" className="proxy-panel proxy-groups">
        <div className="proxy-group-heading"><h2>Proxy groups</h2><span>{groups.length.toLocaleString()}</span></div>
        <div className="proxy-group-list">
          {[{ id: '', name: 'All Proxies', count: proxies.length }, ...groups].map(group => {
            const Icon = group.id ? Folder : Layers;
            return <button type="button" key={group.id} className="proxy-group" aria-pressed={groupId === group.id}
              disabled={controlsDisabled} onClick={() => chooseGroup(group.id)}>
              <Icon size={16} aria-hidden="true"/><span title={group.name}>{group.name}</span><small>{group.count.toLocaleString()}</small>
            </button>;
          })}
        </div>
      </nav>
      <div className="proxy-panel proxy-list-panel">
        <div className="proxy-list-heading">
          <div><h2 title={current?.name}>{current?.name ?? 'All Proxies'}</h2>
            <p>{quantity(scoped.length, 'proxy', 'proxies')}</p></div>
          {current && <div className="proxy-actions">
            <button type="button" className="proxy-button" disabled={controlsDisabled} onClick={() => open({ kind: 'rename', id: current.id })}><Pencil size={14} aria-hidden="true"/>Rename group</button>
            <button type="button" className="proxy-button proxy-danger" disabled={controlsDisabled} onClick={() => open({ kind: 'delete-group', id: current.id })}><Trash2 size={14} aria-hidden="true"/>Delete group</button>
          </div>}
        </div>
        <div className="proxy-toolbar">
          <label className="proxy-search"><Search size={16} aria-hidden="true"/>
            <input aria-label="Filter proxies" className="proxy-field" type="search" placeholder="Search servers or groups" value={filter} onChange={event => changeFilter(event.target.value)}/>
          </label>
          {query && <span className="proxy-muted">{visible.length.toLocaleString()} of {scoped.length.toLocaleString()} shown</span>}
        </div>
        {checked.length > 0 && <div className="proxy-selection">
          <strong>{checked.length.toLocaleString()} selected</strong>
          <button type="button" className="proxy-button" disabled={bulkDisabled || !groups.some(g => checked.some(p => p.groupId !== g.id))}
            onClick={() => open({ kind: 'move', ids: checked.map(proxy => proxy.id) })}><FolderInput size={14} aria-hidden="true"/>Move selected</button>
          {api.copyProxies && <button type="button" className="proxy-button" disabled={controlsDisabled}
            onClick={() => void handleCopy(checked.map(proxy => proxy.id))}><Copy size={14} aria-hidden="true"/>Copy selected</button>}
          {api.bulkUpdateProxies && <button type="button" className="proxy-button" disabled={bulkDisabled}
            onClick={() => open({ kind: 'bulk-edit', ids: checked.map(proxy => proxy.id) })}><Pencil size={14} aria-hidden="true"/>Bulk edit</button>}
          {api.exportProxies && <button type="button" className="proxy-button" disabled={controlsDisabled}
            onClick={() => void handleExport(checked.map(proxy => proxy.id))}><Download size={14} aria-hidden="true"/>Export selected</button>}
          <button type="button" className="proxy-button proxy-danger" disabled={bulkDisabled}
            onClick={() => open({ kind: 'remove', ids: checked.map(proxy => proxy.id) })}><Trash2 size={14} aria-hidden="true"/>Remove selected</button>
          {locked && <p className="proxy-selection-note">Stop the active sign-in or Creator task before editing, moving, or removing its proxy.</p>}
          {overBatchLimit && <p className="proxy-selection-note">Narrow the search or select up to {batchLimit.toLocaleString()} proxies per action.</p>}
        </div>}
        <div className="proxy-table-scroll" ref={tableScroll}>
          {visible.length ? <table className="proxy-table" aria-label="Saved proxies">
            <thead><tr>
              <th scope="col" className="proxy-col-select"><input ref={selectAll} type="checkbox" aria-label="Select visible proxies" checked={allChecked}
                disabled={controlsDisabled} onChange={event => { setSelected(event.target.checked ? visible.map(proxy => proxy.id) : []); }}/></th>
              <th scope="col">Server</th>
              <th scope="col" className="proxy-col-auth">Auth</th>
              <th scope="col" className="proxy-col-group">Group</th>
              <th scope="col" className="proxy-col-action"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>{visible.map(proxy => {
              const [protocol, endpoint] = proxy.server.split('://');
              const hasGroup = groupNames.has(proxy.groupId);
              const name = groupNames.get(proxy.groupId) ?? 'Unavailable group';
              return <tr key={proxy.id} data-selected={selectedIds.has(proxy.id)}
                onContextMenu={event => {
                  const targets = selectedIds.has(proxy.id) && checked.length > 1 ? checked : [proxy];
                  context.open(event, buildRowMenuItems(targets));
                }}>
                <td><input type="checkbox" aria-label={'Select proxy ' + proxy.server} checked={selectedIds.has(proxy.id)}
                  disabled={controlsDisabled} onChange={event => {
                    const isChecked = event.target.checked;
                    setSelected(current => isChecked ? [...current, proxy.id] : current.filter(id => id !== proxy.id));
                  }}/></td>
                <td><code className="proxy-endpoint" title={proxy.server}>{endpoint ?? protocol}</code>
                  <div className="proxy-server-meta">{endpoint && <small>{protocol.toUpperCase()}</small>}
                    {proxy.running && <span className="proxy-badge proxy-running">In use</span>}
                    {proxy.accounts.length > 0 && <small title={proxy.accounts.map(a => a.email).join(', ')}>{quantity(proxy.accounts.length, 'account')}</small>}
                  </div></td>
                <td>{proxy.authenticated
                  ? <span className="proxy-badge proxy-auth-badge" title="Saved username and password (encrypted)"><Lock size={10} aria-hidden="true"/>user:pass</span>
                  : <span className="proxy-muted">None</span>}</td>
                <td><span className={'proxy-group-name' + (hasGroup ? '' : ' proxy-warning-text')} title={name}>{name}</span></td>
                <td><button type="button" className="proxy-icon-button" aria-haspopup="menu" aria-label={'Actions for ' + proxy.server}
                  title="Proxy actions" disabled={controlsDisabled}
                  onClick={event => context.open(event, buildRowMenuItems([proxy]))}><Ellipsis size={16}/></button></td>
              </tr>;
            })}</tbody>
          </table> : <div className="proxy-empty">
            <Network size={25} aria-hidden="true"/>
            <h3>{loading ? 'Loading proxies…' : query ? 'No matching proxies' : 'No saved proxies'}</h3>
            <p>{loading ? 'Reading your saved groups.' : query ? 'Try a different server or group name.'
              : error && !settings ? 'Use Refresh to try again.' : groups.length ? 'Import proxies into a group to get started.' : 'Create a group, then import your proxies.'}</p>
            {query && <button type="button" className="proxy-button" onClick={() => changeFilter('')}>Clear search</button>}
          </div>}
        </div>
      </div>
    </div>
    {context.menu}
    {dialog?.kind === 'import' && <EmailDialog title="Import proxies" onClose={close}>
      <form className="proxy-form" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const text = String(form.get('proxies'));
        const group = String(form.get('group'));
        if (!text.trim()) { setError('Enter at least one proxy.'); return; }
        void run(() => api.importProxies({ text, groupId: group }), result => {
          if (result.added > 0) chooseGroup(group);
          const name = result.groups.find(option => option.id === group)?.name ?? 'the selected group';
          return { message: quantity(result.added, 'proxy', 'proxies') + ' added to ' + name
            + (result.issues.length ? ' · ' + quantity(result.issues.length, 'line') + ' skipped.' : '.'), issues: result.issues };
        });
      }}>
        <label className="proxy-label">Import into group
          <select className="proxy-field" name="group" defaultValue={current?.id ?? groups[0]?.id ?? ''} disabled={busy} required>
            <option value="" disabled>Choose a proxy group</option>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
        </label>
        <label className="proxy-label">Add proxies, one per line
          <textarea className="proxy-field proxy-import-text" name="proxies" rows={7} maxLength={256000} required disabled={busy}
            autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="host:port:username:password" aria-describedby="proxy-import-format"/>
        </label>
        <p id="proxy-import-format" className="proxy-muted">Use host:port, host:port:username:password, or an HTTP, HTTPS or unauthenticated SOCKS5 URL. Rotating residential proxies with distinct passwords are supported. Saved credentials are encrypted.</p>
        {error && <p role="alert" className="proxy-error">{error}</p>}
        <div className="proxy-form-actions"><button type="button" className="proxy-button" disabled={busy} onClick={close}>Cancel</button>
          <button className="proxy-button proxy-primary" disabled={busy || !groups.length}><Upload size={15} aria-hidden="true"/>Add proxies</button></div>
      </form>
    </EmailDialog>}
    {(dialog?.kind === 'create' || dialog?.kind === 'rename') && <EmailDialog title={dialog.kind === 'create' ? 'New proxy group' : 'Rename proxy group'} onClose={close}>
      <form className="proxy-form" onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get('name'));
        if (!name.trim()) { setError('Enter a group name.'); return; }
        const creating = dialog.kind === 'create';
        if (!creating && !selectedGroup) return;
        void run(() => dialog.kind === 'create' ? api.createProxyGroup(name) : api.renameProxyGroup({ id: dialog.id, name }), result => {
          const created = creating && result.groups.find(group => !groupNames.has(group.id));
          if (created) chooseGroup(created.id);
          return { message: creating ? 'Proxy group created.' : 'Proxy group renamed.' };
        });
      }}>
        <label className="proxy-label">Group name
          <input className="proxy-field" name="name" maxLength={80} required autoFocus disabled={busy} defaultValue={selectedGroup?.name ?? ''}/>
        </label>
        {error && <p role="alert" className="proxy-error">{error}</p>}
        <div className="proxy-form-actions"><button type="button" className="proxy-button" disabled={busy} onClick={close}>Cancel</button>
          <button className="proxy-button proxy-primary" disabled={busy || (dialog.kind === 'rename' && !selectedGroup)}>Save group</button></div>
      </form>
    </EmailDialog>}
    {dialog?.kind === 'move' && <MoveProxiesDialog
      ids={dialog.ids}
      proxies={proxies}
      groups={groups}
      busy={busy}
      error={error}
      onClose={close}
      onMove={destId => void run(() => api.moveProxies({ ids: dialog.ids, groupId: destId }), () => ({
        message: `${quantity(dialog.ids.length, 'proxy', 'proxies')} moved to ${groupNames.get(destId)}. Their Outlook assignments moved with them.`
      }))}
    />}
    {dialog?.kind === 'edit' && <EditProxyDialog
      line={dialog.line}
      groupId={dialog.groupId}
      groups={groups}
      busy={busy}
      error={error}
      onClose={close}
      onSave={(line, nextGroupId) => void run(() => api.updateProxy!({ id: dialog.id, line, groupId: nextGroupId }), () => ({
        message: 'Proxy updated.'
      }))}
    />}
    {dialog?.kind === 'bulk-edit' && <BulkEditProxiesDialog
      count={dialog.ids.length}
      busy={busy}
      error={error}
      onClose={close}
      onSave={payload => void run(() => api.bulkUpdateProxies!({ ids: dialog.ids, ...payload }), result => ({
        message: `Updated ${quantity(result.updated, 'proxy', 'proxies')}${result.skipped ? ` · ${result.skipped} skipped (duplicate or unsupported auth)` : ''}.`
      }))}
    />}
    {dialog?.kind === 'repair-broken' && <RepairBrokenConnectionsDialog
      accounts={brokenAccounts}
      groups={groups}
      busy={busy}
      error={error}
      onClose={close}
      onRepair={async destGroupId => {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        setError('');
        try {
          const res = await api.setProxyConnection({
            ids: brokenAccounts.map(a => a.id),
            connection: destGroupId ? { mode: 'group', groupId: destGroupId } : { mode: 'direct' }
          });
          if (res.error !== undefined) { setError(res.error); return; }
          const latest = await api.listProxies();
          if (latest.value) applySettings(latest.value);
          setDialog(undefined);
          setFeedback({
            message: `Repaired ${quantity(brokenAccounts.length, 'saved Outlook connection')} (${destGroupId ? 'moved to ' + groupNames.get(destGroupId) : 'switched to Direct connection'}).`
          });
        } catch {
          setError('Could not repair saved Outlook connections.');
        } finally {
          pending.current = false;
          setBusy(false);
        }
      }}
    />}
    {(dialog?.kind === 'remove' || dialog?.kind === 'delete-group') && <RemovalReview
      deleting={dialog.kind === 'delete-group'} group={selectedGroup} groups={groups} rows={rowsForReview} accounts={accountsForReview}
      changed={dialog.kind === 'remove' ? rowsForReview.length !== dialog.ids.length : !selectedGroup}
      error={error} busy={busy} onClose={close} onConfirm={moveTo => {
        const revision = settings?.revision;
        if (dialog.kind === 'delete-group') void run(() => api.deleteProxyGroup({ id: dialog.id, moveTo, removeProxies: !moveTo, revision }), () => ({ message: 'Proxy group removed.' }));
        else void run(() => api.removeProxies({ ids: dialog.ids, revision }), () => ({ message: quantity(dialog.ids.length, 'proxy', 'proxies') + ' removed.' }));
      }}/>}
  </section>;
}

function MoveProxiesDialog({ ids, proxies, groups, busy, error, onClose, onMove }: {
  ids: string[]; proxies: Proxy[]; groups: ProxyGroup[]; busy: boolean; error: string;
  onClose: () => void; onMove: (destinationGroupId: string) => void;
}) {
  const selectedRows = proxies.filter(p => ids.includes(p.id));
  const destinations = groups.filter(g => selectedRows.some(p => p.groupId !== g.id));
  const [target, setTarget] = useState(destinations[0]?.id ?? '');
  return <EmailDialog title="Move proxies" onClose={onClose}>
    <form className="proxy-form" onSubmit={event => { event.preventDefault(); if (target) onMove(target); }}>
      <p>Choose a destination group for {quantity(ids.length, 'selected proxy', 'selected proxies')}. Outlook assignments move with them.</p>
      <label className="proxy-label">Destination group
        <select aria-label="Destination proxy group" className="proxy-field" value={target} disabled={busy || !destinations.length} onChange={e => setTarget(e.target.value)}>
          {!destinations.length && <option value="">No other groups available</option>}
          {destinations.map(group => <option key={group.id} value={group.id}>{group.name} ({group.count})</option>)}
        </select>
      </label>
      {error && <p role="alert" className="proxy-error">{error}</p>}
      <div className="proxy-form-actions">
        <button type="button" className="proxy-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="proxy-button proxy-primary" disabled={busy || !target}>Move {quantity(ids.length, 'proxy', 'proxies')}</button>
      </div>
    </form>
  </EmailDialog>;
}

function EditProxyDialog({ line: initialLine, groupId: initialGroupId, groups, busy, error, onClose, onSave }: {
  line: string; groupId: string; groups: ProxyGroup[]; busy: boolean; error: string;
  onClose: () => void; onSave: (line: string, groupId: string) => void;
}) {
  const [line, setLine] = useState(initialLine);
  const [groupId, setGroupId] = useState(initialGroupId);
  return <EmailDialog title="Edit proxy" onClose={onClose}>
    <form className="proxy-form" onSubmit={event => { event.preventDefault(); onSave(line, groupId); }}>
      <label className="proxy-label">Proxy string
        <input className="proxy-field font-mono" value={line} onChange={e => setLine(e.target.value)} disabled={busy} required autoFocus spellCheck={false} autoComplete="off"/>
      </label>
      <p className="proxy-muted">Supports host:port, host:port:username:password, https://user:pass@host:port, or socks5://host:port.</p>
      <label className="proxy-label">Group
        <select className="proxy-field" value={groupId} onChange={e => setGroupId(e.target.value)} disabled={busy}>
          {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="proxy-error">{error}</p>}
      <div className="proxy-form-actions">
        <button type="button" className="proxy-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="proxy-button proxy-primary" disabled={busy || !line.trim()}>Save proxy</button>
      </div>
    </form>
  </EmailDialog>;
}

function BulkEditProxiesDialog({ count, busy, error, onClose, onSave }: {
  count: number; busy: boolean; error: string; onClose: () => void;
  onSave: (payload: { username?: string; password?: string; clearAuth?: boolean; scheme?: 'http:' | 'https:' | 'socks5:' | '' }) => void;
}) {
  const [scheme, setScheme] = useState<'http:' | 'https:' | 'socks5:' | ''>('');
  const [authMode, setAuthMode] = useState<'keep' | 'replace' | 'clear'>('keep');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const canSubmit = !busy && (scheme !== '' || authMode === 'clear' || (authMode === 'replace' && !!username.trim() && !!password));
  return <EmailDialog title={`Bulk edit ${quantity(count, 'proxy', 'proxies')}`} onClose={onClose}>
    <form className="proxy-form" onSubmit={event => {
      event.preventDefault();
      onSave({
        scheme,
        clearAuth: authMode === 'clear',
        ...(authMode === 'replace' ? { username, password } : {})
      });
    }}>
      <label className="proxy-label">Protocol
        <select className="proxy-field" value={scheme} disabled={busy} onChange={e => setScheme(e.target.value as typeof scheme)}>
          <option value="">Keep existing protocol</option>
          <option value="http:">HTTP (http://)</option>
          <option value="https:">HTTPS (https://)</option>
          <option value="socks5:">SOCKS5 (socks5:// — unauthenticated only)</option>
        </select>
      </label>
      <label className="proxy-label">Authentication
        <select className="proxy-field" value={authMode} disabled={busy} onChange={e => setAuthMode(e.target.value as typeof authMode)}>
          <option value="keep">Keep existing credentials</option>
          <option value="replace">Set new username &amp; password</option>
          <option value="clear">Remove authentication</option>
        </select>
      </label>
      {authMode === 'replace' && <>
        <label className="proxy-label">Username<input className="proxy-field" value={username} onChange={e => setUsername(e.target.value)} disabled={busy} autoComplete="off" required/></label>
        <label className="proxy-label">Password<input className="proxy-field" type="password" value={password} onChange={e => setPassword(e.target.value)} disabled={busy} autoComplete="new-password" required/></label>
      </>}
      {error && <p role="alert" className="proxy-error">{error}</p>}
      <div className="proxy-form-actions">
        <button type="button" className="proxy-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="proxy-button proxy-primary" disabled={!canSubmit}>Apply changes</button>
      </div>
    </form>
  </EmailDialog>;
}

function RepairBrokenConnectionsDialog({ accounts, groups, busy, error, onClose, onRepair }: {
  accounts: { id: string; email: string; missingGroupId: string }[];
  groups: ProxyGroup[]; busy: boolean; error: string; onClose: () => void; onRepair: (destinationGroupId: string) => void;
}) {
  const [target, setTarget] = useState(groups[0]?.id ?? '');
  return <EmailDialog title="Repair broken proxy references" onClose={onClose}>
    <form className="proxy-form" onSubmit={event => { event.preventDefault(); onRepair(target); }}>
      <p>These saved Outlook accounts still point to a proxy group that no longer exists. Reassign them to a saved group or switch them to Direct connection:</p>
      <ul className="proxy-review-list">{accounts.map(a => <li key={a.id}>{a.email}</li>)}</ul>
      <label className="proxy-label">New connection
        <select aria-label="Replacement proxy connection" className="proxy-field" value={target} disabled={busy} onChange={e => setTarget(e.target.value)}>
          <option value="">Direct connection (no proxy)</option>
          {groups.map(group => <option key={group.id} value={group.id}>{group.name} ({group.count})</option>)}
        </select>
      </label>
      {error && <p role="alert" className="proxy-error">{error}</p>}
      <div className="proxy-form-actions">
        <button type="button" className="proxy-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="proxy-button proxy-primary" disabled={busy}>Repair {quantity(accounts.length, 'connection')}</button>
      </div>
    </form>
  </EmailDialog>;
}

function RemovalReview({ deleting, group, groups, rows, accounts, changed, error, busy, onClose, onConfirm }: {
  deleting: boolean; group?: ProxyGroup; groups: ProxyGroup[]; rows: Proxy[];
  accounts: Proxy['accounts']; changed: boolean; error: string; busy: boolean; onClose: () => void; onConfirm: (moveTo?: string) => void;
}) {
  const destinations = groups.filter(option => option.id !== group?.id);
  const [choice, setChoice] = useState(destinations[0]?.id ?? (rows.length || accounts.length ? '' : 'remove'));
  const moveTo = destinations.find(option => option.id === choice)?.id;
  const affected = [...new Map(accounts.map(account => [account.id, account])).values()];
  const locked = rows.some(proxy => proxy.running);
  const canConfirm = !busy && !locked && !changed && (!deleting || !!moveTo || choice === 'remove');

  return <EmailDialog title={deleting ? 'Delete proxy group' : 'Remove proxies'} onClose={onClose}>
    <form className="proxy-form" onSubmit={event => { event.preventDefault(); if (canConfirm) onConfirm(deleting ? moveTo : undefined); }}>
      <p>{deleting && group ? 'Remove “' + group.name + '” with ' + quantity(rows.length, 'proxy', 'proxies') + '?'
        : 'Review ' + quantity(rows.length, 'proxy', 'proxies') + ' before removing.'}</p>
      {!!rows.length && <ul className="proxy-review-list" aria-label="Proxies in this review">
        {rows.map(proxy => <li key={proxy.id}>{proxy.server}{proxy.running && ' · In use'}</li>)}
      </ul>}
      {!!affected.length && <div><p className="proxy-label">Affected Outlook accounts ({affected.length.toLocaleString()})</p>
        <ul className="proxy-review-list">{affected.map(account => <li key={account.id}>{account.email}</li>)}</ul>
      </div>}
      {deleting && <label className="proxy-label">Group removal action
        <select className="proxy-field" value={moveTo ?? (choice === 'remove' ? choice : '')} disabled={busy} onChange={event => setChoice(event.target.value)}>
          <option value="" disabled>Choose an action</option>
          {destinations.map(option => <option key={option.id} value={option.id}>Move proxies to {option.name}</option>)}
          <option value="remove">Remove group and its proxies</option>
        </select>
      </label>}
      {moveTo && deleting ? <p className="proxy-muted">Moving keeps the saved proxies and updates Outlook assignments to the destination group.</p>
        : !!affected.length && <p className="proxy-muted">Affected Outlook accounts will need a new connection choice (you can also repair them from the warning banner in Proxies).</p>}
      {locked && <p className="proxy-error">Stop the active sign-in or Creator task before continuing.</p>}
      {changed && <p className="proxy-error">The selection changed. Close this review and select the proxies or group again.</p>}
      {error && <p role="alert" className="proxy-error">{error}</p>}
      <div className="proxy-form-actions"><button type="button" className="proxy-button" disabled={busy} autoFocus onClick={onClose}>Cancel</button>
        <button className="proxy-button proxy-danger" disabled={!canConfirm}>Confirm removal</button></div>
    </form>
  </EmailDialog>;
}
