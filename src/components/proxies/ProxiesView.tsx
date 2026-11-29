import { useCallback, useEffect, useRef, useState } from 'react';
import { Folder, Layers, Network, Pencil, Plus, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react';
import type { EmailResult, ProxyGroup, ProxySettings } from '../../types/desktop';
import { EmailDialog } from '../emails/EmailAccountEditor';
import type { EmailApi } from '../emails/EmailAccountImport';
import './proxies.css';

type Proxy = ProxySettings['proxies'][number];
type Dialog =
  | { kind: 'create' }
  | { kind: 'import' }
  | { kind: 'rename'; id: string }
  | { kind: 'delete-group'; id: string }
  | { kind: 'remove'; ids: string[] };
type Feedback = { message: string; issues?: { line: number; message: string }[] };

const batchLimit = 1000;
const quantity = (count: number, singular: string, plural = singular + 's') =>
  count.toLocaleString() + ' ' + (count === 1 ? singular : plural);

export function ProxiesView() {
  const api = window.desktopApp?.outlook;
  return api?.listProxies && window.desktopApp?.platform === 'win32' ? <ProxyGroups api={api}/>
    : <section className="proxy-workspace"><header className="proxy-header"><div><h1><Network size={23}/>Proxies</h1>
      <p>Open Habibi Cart for Windows to manage Outlook sign-in proxies.</p></div></header></section>;
}

function ProxyGroups({ api }: { api: EmailApi }) {
  const [settings, setSettings] = useState<ProxySettings>();
  const [groupId, setGroupId] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [destination, setDestination] = useState('');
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
  const availableGroups = groups.filter(group => checked.some(proxy => proxy.groupId !== group.id));
  const target = availableGroups.some(group => group.id === destination) ? destination : '';
  const locked = checked.some(proxy => proxy.running);
  const controlsDisabled = busy || loading;
  const overBatchLimit = checked.length > batchLimit;
  const bulkDisabled = controlsDisabled || locked || overBatchLimit;

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = partlyChecked;
  }, [partlyChecked, visible.length]);

  function clearSelection() {
    setSelected([]);
    setDestination('');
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
        <button type="button" className="proxy-button" disabled={controlsDisabled} onClick={()=>open({kind:'create'})}><Plus size={15}/>Add group</button>
        <button type="button" className="proxy-button" title="Reload saved proxies and sign-in status" disabled={controlsDisabled}
          onClick={refresh}><RefreshCw size={15} aria-hidden="true"/>Refresh</button>
        <button type="button" className="proxy-button proxy-primary" disabled={controlsDisabled || !groups.length}
          title={groups.length ? undefined : 'Create a proxy group first'} onClick={() => open({ kind: 'import' })}><Upload size={15} aria-hidden="true"/>Add proxies</button>
      </div>
    </header>
    {error && !dialog && <p role="alert" className="proxy-banner proxy-error">{error}</p>}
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
          <select aria-label="Move proxies to group" className="proxy-field proxy-destination" value={target}
            disabled={bulkDisabled || !availableGroups.length} onChange={event => setDestination(event.target.value)}>
            <option value="">Choose destination</option>
            {availableGroups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
          </select>
          <button type="button" className="proxy-button" disabled={bulkDisabled || !target}
            onClick={() => void run(() => api.moveProxies({ ids: checked.map(proxy => proxy.id), groupId: target }), () =>
              ({ message: 'Selected proxies moved to ' + groupNames.get(target) + '. Their Outlook assignments moved with them.' }))}>Move selected</button>
          <button type="button" className="proxy-button proxy-danger" disabled={bulkDisabled}
            onClick={() => open({ kind: 'remove', ids: checked.map(proxy => proxy.id) })}>Remove selected</button>
          {locked && <p className="proxy-selection-note">Stop the active sign-in before moving or removing its proxy.</p>}
          {overBatchLimit && <p className="proxy-selection-note">Narrow the search or select up to {batchLimit.toLocaleString()} proxies per action.</p>}
        </div>}
        <div className="proxy-table-scroll" ref={tableScroll}>
          {visible.length ? <table className="proxy-table" aria-label="Saved proxies">
            <thead><tr>
              <th scope="col" className="proxy-col-select"><input ref={selectAll} type="checkbox" aria-label="Select visible proxies" checked={allChecked}
                disabled={controlsDisabled} onChange={event => { setSelected(event.target.checked ? visible.map(proxy => proxy.id) : []); if (!event.target.checked) setDestination(''); }}/></th>
              <th scope="col">Server</th><th scope="col" className="proxy-col-group">Group</th>
              <th scope="col" className="proxy-col-action"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>{visible.map(proxy => {
              const [protocol, endpoint] = proxy.server.split('://');
              const name = groupNames.get(proxy.groupId) ?? 'Unavailable group';
              return <tr key={proxy.id} data-selected={selectedIds.has(proxy.id)}>
                <td><input type="checkbox" aria-label={'Select proxy ' + proxy.server} checked={selectedIds.has(proxy.id)}
                  disabled={controlsDisabled} onChange={event => {
                    const isChecked = event.target.checked;
                    setSelected(current => isChecked ? [...current, proxy.id] : current.filter(id => id !== proxy.id));
                  }}/></td>
                <td><code className="proxy-endpoint" title={proxy.server}>{endpoint ?? protocol}</code>
                  <div className="proxy-server-meta">{endpoint && <small>{protocol.toUpperCase()}</small>}
                    {proxy.running && <span className="proxy-badge proxy-running">In use</span>}</div></td>
                <td><span className="proxy-group-name" title={name}>{name}</span></td>
                <td><button type="button" className="proxy-icon-button proxy-danger" aria-label={'Remove ' + proxy.server} title={proxy.running ? 'Stop the active sign-in first' : 'Remove proxy'}
                  disabled={controlsDisabled || proxy.running} onClick={() => open({ kind: 'remove', ids: [proxy.id] })}><Trash2 size={16}/></button></td>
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
        <p id="proxy-import-format" className="proxy-muted">Use host:port, host:port:username:password, or an HTTP, HTTPS or unauthenticated SOCKS5 URL. You can import up to 1,000 lines at a time. Saved credentials are encrypted.</p>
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
        : !!affected.length && <p className="proxy-muted">Affected Outlook accounts will need a new connection choice.</p>}
      {locked && <p className="proxy-error">Stop the active sign-in before continuing.</p>}
      {changed && <p className="proxy-error">The selection changed. Close this review and select the proxies or group again.</p>}
      {error && <p role="alert" className="proxy-error">{error}</p>}
      <div className="proxy-form-actions"><button type="button" className="proxy-button" disabled={busy} autoFocus onClick={onClose}>Cancel</button>
        <button className="proxy-button proxy-danger" disabled={!canConfirm}>Confirm removal</button></div>
    </form>
  </EmailDialog>;
}
