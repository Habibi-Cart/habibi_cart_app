import { useEffect, useId, useRef, useState } from 'react';
import { Copy, Download, Eye, EyeOff, Info, Loader2, Monitor, Network, Play, RefreshCw, Search, ShieldCheck, Square } from 'lucide-react';
import type { EmailAccount, ImapBridgeStatus } from '../../types/desktop';
import { type EmailApi } from './EmailAccountImport';
import { OrderModal } from '../orders/OrderModal';
import './imap-bridge.css';

export function ImapBridgeSetup({ api, accounts, onClose }: { api: EmailApi; accounts: EmailAccount[]; onClose: () => void }) {
  const [bridge, setBridge] = useState<ImapBridgeStatus | null>(null);
  const [mailboxes, setMailboxes] = useState(accounts);
  const [tab, setTab] = useState<'connection' | 'inboxes' | 'advanced'>('connection');
  const [search, setSearch] = useState('');
  const [plain, setPlain] = useState<boolean | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [pendingExcluded, setPendingExcluded] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const alive = useRef(true), changing = useRef(false), version = useRef(0);
  const prefix = useId();
  const connected = mailboxes.filter(account => account.connected);
  const excluded = pendingExcluded ?? bridge?.excludedAccountIds ?? [];
  const included = connected.filter(account => !excluded.includes(account.id));
  const running = bridge?.running ?? false;
  const allowPlain = plain ?? bridge?.allowPlain ?? false;

  useEffect(() => {
    alive.current = true;
    let reading = false;
    async function refresh() {
      if (reading || changing.current) return;
      reading = true;
      const current = version.current;
      try {
        const [status, list] = await Promise.all([api.bridgeStatus(), api.list()]);
        if (!alive.current || current !== version.current) return;
        if (status.error !== undefined) setError(status.error);
        else setBridge(status.value);
        if (list.error === undefined) setMailboxes(list.value);
      } catch { if (alive.current && current === version.current) setError('Could not read the bridge status.'); }
      finally { reading = false; }
    }
    const onVisibility = () => { if (!document.hidden) void refresh(); };
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api]);

  async function change(operation: () => ReturnType<EmailApi['bridgeStatus']>, message: string) {
    if (changing.current) return;
    changing.current = true; version.current++; setBusy(true); setError(''); setFeedback('');
    try {
      const result = await operation();
      if (!alive.current) return;
      if (result.error !== undefined) throw new Error(result.error);
      setBridge(result.value);
      if (result.value.error) setError(result.value.error);
      else setFeedback(message);
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Could not change the bridge settings.'); }
    finally { changing.current = false; if (alive.current) setBusy(false); }
  }
  function setIncluded(id: string, checked: boolean) {
    const next = checked ? excluded.filter(value => value !== id) : [...new Set([...excluded, id])];
    saveInboxes(next, running ? 'Inboxes updated. Bridge is still running.' : 'Inbox choices saved.');
  }
  function saveInboxes(next: string[], message: string) {
    if (changing.current) return;
    setPendingExcluded(next);
    void change(() => api.updateBridge({ excludedAccountIds: next }), message).finally(() => { if (alive.current) setPendingExcluded(null); });
  }
  async function copy(text: string, label: string) {
    try { await navigator.clipboard.writeText(text); if (alive.current) setFeedback(label + ' copied.'); }
    catch { if (alive.current) setError('Could not copy ' + label.toLowerCase() + '.'); }
  }
  function downloadCertificate() {
    if (!bridge?.certificate) return;
    const url = URL.createObjectURL(new Blob([bridge.certificate], { type: 'application/x-pem-file' }));
    const link = document.createElement('a'); link.href = url; link.download = 'habibi-cart-local-imap.pem'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function connectionField(label: string, text: string, extra?: string) {
    return <div className="imap-bridge-field"><span>{label}</span><div className="imap-bridge-value"><strong>{running ? text : '—'}</strong>{extra ? <small>{extra}</small> : <button type="button" className="ord-icon-button" disabled={!running} aria-label={'Copy ' + label.toLowerCase()} onClick={() => void copy(text, label)}><Copy size={14}/></button>}</div></div>;
  }
  const tabs = [{ id: 'connection', label: 'Connection' }, { id: 'inboxes', label: 'Shared inboxes' }, { id: 'advanced', label: 'Advanced' }] as const;
  return <OrderModal title="IMAP bridge" subtitle="Connect your inboxes to another app." icon={<Network size={23}/>} className="imap-bridge-modal" busy={busy} onClose={onClose} hideCloseButton
    footer={<><p className="imap-bridge-footer-note"><Monitor size={14}/>Keep Habibi Cart open while using the bridge.</p><button className={'ord-button imap-bridge-power' + (running ? '' : ' ord-primary')} disabled={busy || !bridge || (!running && !included.length)} onClick={() => void change(() => running ? api.stopBridge() : api.startBridge({ excludedAccountIds: excluded, allowPlain }), running ? 'Bridge stopped.' : 'Bridge started.')}>
      {busy ? <Loader2 size={15} className="animate-spin"/> : running ? <Square size={14}/> : <Play size={14}/>} {running ? 'Stop bridge' : 'Start bridge'}</button></>}>
    <div className="imap-bridge-status" aria-label="Bridge status"><div><strong data-running={running}><i/>{running ? 'Bridge running' : 'Bridge stopped'}</strong><span className="imap-bridge-tag">Read-only</span></div>
      <p>{running ? bridge?.lastSync ? `${bridge.syncedAccounts} inboxes synced · ${bridge.messages} recent messages` : 'Syncing your connected inboxes…' : 'Connected inboxes are included automatically.'}{running && !!bridge?.unavailableAccounts && ` · ${bridge.unavailableAccounts} unavailable`}</p>
      <small>{running && bridge?.lastSync ? 'Last synced ' + new Date(bridge.lastSync).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : 'Connection details appear when the bridge starts.'}</small>
    </div>
    <div className="imap-bridge-tabs" role="tablist" aria-label="Bridge settings sections">{tabs.map((item, index) => <button key={item.id} type="button" role="tab" id={prefix + item.id + '-tab'} aria-controls={prefix + item.id} aria-selected={tab === item.id} onClick={() => { setTab(item.id); setFeedback(''); }} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      setTab(tabs[next].id); (event.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
    }}>{item.label}{item.id === 'inboxes' && <span>{included.length}</span>}</button>)}</div>
    <div className="imap-bridge-panel" role="tabpanel" id={prefix + 'connection'} aria-labelledby={prefix + 'connection-tab'} hidden={tab !== 'connection'}>
      <div className="imap-bridge-section-heading"><h3>Connection details</h3><button className="ord-text-button" disabled={!running || !bridge?.password} onClick={() => bridge && void copy(`Provider: Custom\nIMAP host: ${bridge.host}\nPort: ${bridge.tlsPort}\nSecurity: SSL/TLS\nUsername: ${bridge.username}\nPassword: ${bridge.password}`, 'Connection details')}><Copy size={14}/>Copy details</button></div>
      <div className="imap-bridge-fields"><div>{connectionField('IMAP host', bridge?.host ?? '')}</div><div>{connectionField('Port', String(bridge?.tlsPort ?? ''), 'SSL/TLS')}</div>
        <div className="imap-bridge-full">{connectionField('Email / username', bridge?.username ?? '')}</div>
        <div className="imap-bridge-field imap-bridge-full"><label htmlFor={prefix + 'password'}>Bridge password</label><div className="imap-bridge-value"><input id={prefix + 'password'} aria-label="Bridge password" type={showPassword ? 'text' : 'password'} readOnly value={running ? bridge?.password ?? '' : ''} placeholder="Start the bridge to view"/>
          <button className="ord-icon-button" type="button" disabled={!running} aria-label={showPassword ? 'Hide bridge password' : 'Show bridge password'} onClick={() => setShowPassword(value => !value)}>{showPassword ? <EyeOff size={14}/> : <Eye size={14}/>}</button><button className="ord-icon-button" type="button" disabled={!running || !bridge?.password} aria-label="Copy bridge password" onClick={() => bridge?.password && void copy(bridge.password, 'Bridge password')}><Copy size={14}/></button></div></div>
      </div>
      <div className="imap-bridge-meta"><span>Provider <strong>Custom</strong></span><button className="ord-text-button" onClick={() => setTab('advanced')}><ShieldCheck size={14}/>TLS certificate</button></div>
      <p className="imap-bridge-help"><Info size={14}/>Use these details in your other app’s custom IMAP settings.</p>
    </div>
    <div className="imap-bridge-panel" role="tabpanel" id={prefix + 'inboxes'} aria-labelledby={prefix + 'inboxes-tab'} hidden={tab !== 'inboxes'}>
      <div className="imap-bridge-section-heading"><h3>Shared inboxes</h3><span>{included.length} of {connected.length} included</span></div>
      <p className="imap-bridge-auto"><RefreshCw size={14}/>New connected inboxes are included automatically.</p>
      <label className="imap-bridge-search"><Search size={15}/><input type="search" aria-label="Find a shared inbox" placeholder="Find an inbox…" value={search} onChange={event => setSearch(event.target.value)}/></label>
      <div className="imap-bridge-picker-heading"><span>{running ? 'Changes apply live. No restart needed.' : 'Your inbox choices are saved automatically.'}</span><button className="ord-text-button" disabled={busy || !bridge || included.length === connected.length} onClick={() => saveInboxes([], running ? 'All connected inboxes included. Bridge is still running.' : 'All connected inboxes included.')}>Select all</button></div>
      <div className="imap-bridge-inboxes">{connected.filter(account => account.email.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => a.email.localeCompare(b.email)).map(account => <label key={account.id}><input type="checkbox" disabled={busy || !bridge} checked={!excluded.includes(account.id)} onChange={event => setIncluded(account.id, event.target.checked)}/><span><strong>{account.email}</strong><small>{account.provider === 'outlook' ? 'Outlook' : 'IMAP'}</small></span><small className="imap-bridge-connected">Connected</small></label>)}
        {!connected.length && <p className="imap-bridge-help">Connect an email account first.</p>}{!!connected.length && !connected.some(account => account.email.toLowerCase().includes(search.trim().toLowerCase())) && <p className="imap-bridge-help">No matching inboxes.</p>}</div>
    </div>
    <div className="imap-bridge-panel" role="tabpanel" id={prefix + 'advanced'} aria-labelledby={prefix + 'advanced-tab'} hidden={tab !== 'advanced'}>
      <div className="imap-bridge-section-heading"><h3>Connection options</h3><span className="imap-bridge-tag">This computer only</span></div>
      <div className="imap-bridge-option"><div><strong>Local TLS certificate</strong><p>Import this if your other app asks for a trusted certificate.</p></div><button className="ord-button" disabled={!bridge?.certificate} onClick={downloadCertificate}><Download size={14}/>Download</button></div>
      <label className="imap-bridge-option"><span><strong>Allow non-TLS connections</strong><p>For apps that don’t support a local TLS certificate.</p></span><input type="checkbox" role="switch" checked={allowPlain} disabled={busy || running || !bridge} onChange={event => setPlain(event.target.checked)}/></label>
      {running && <p className="imap-bridge-help"><Info size={14}/>Stop the bridge before changing connection options.</p>}
      {running && bridge?.plainPort && <p className="imap-bridge-help">Non-TLS port: {bridge.plainPort}</p>}
      <div className="imap-bridge-readonly"><ShieldCheck size={19}/><div><strong>Recent Inbox & Junk mail</strong><p>Your other app can read shared mail. It can’t send, delete, or modify messages through the bridge.</p></div></div>
    </div>
    {feedback && <p className="imap-bridge-feedback" role="status">{feedback}</p>}{(error || bridge?.error) && <p role="alert" className="ord-form-error imap-bridge-feedback">{error || bridge?.error}</p>}
  </OrderModal>;
}
