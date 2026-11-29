import { useEffect, useRef, useState } from 'react';
import { Clock3, ScanSearch, Server, Settings2 } from 'lucide-react';
import type { EmailAccount, EmailResult } from '../../types/desktop';
import type { DiscordScanSettings, OrderWorkspace } from '../../types/orders';
import { DiscordSetup } from '../orders/DiscordSettingsDialog';
import { ScanSettingsDialog } from '../orders/ScanSettingsDialog';
import { ImapBridgeSetup } from '../emails/ImapBridgeSetup';
import './mail-settings.css';

async function value<T>(pending: Promise<EmailResult<T>>) {
  const response = await pending;
  if (response.error !== undefined) throw new Error(response.error);
  return response.value as T;
}
export function MailAutomationSettings({ section = 'orders' }: { section?: 'orders' | 'connections' }) {
  const api = window.desktopApp?.outlook;
  const [workspace, setWorkspace] = useState<OrderWorkspace>();
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [panel, setPanel] = useState<'scan' | 'bridge' | 'discord'>();
  const [timing, setTiming] = useState('0');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [feedback, setFeedback] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    if (api) void Promise.all([value(api.ordersList()), value(api.list())]).then(([data, list]) => {
      if (!alive.current) return;
      setWorkspace(data); setAccounts(list);
      setTiming(data.tracking?.automatic ? String(data.tracking.refreshMinutes ?? 30) : '0');
    }).catch(e => { if (alive.current) setError(e.message); });
    return () => { alive.current = false; };
  }, [api]);
  async function saveScan(settings: OrderWorkspace['settings'] & { rescan?: boolean }) {
    if (!api || busy) return;
    setBusy(true); setError(''); setFeedback('');
    try {
      const data = await value(api.ordersConfigure(settings));
      if (alive.current) { setWorkspace(data); setPanel(undefined); setFeedback('Scan settings saved. Use Scan in Orders to check your sources and deliveries.'); }
    } catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  async function saveDiscord(settings: DiscordScanSettings) {
    if (!api || busy) return;
    setBusy(true);setError('');setFeedback('');
    try { await value(api.ordersDiscordConfigure(settings)); if(settings.enabled) await value(api.ordersScan()); const next=await value(api.ordersList()); if(alive.current){setWorkspace(next);setPanel(undefined);setFeedback('Discord source settings saved.');} }
    catch(e){if(alive.current)setError((e as Error).message);}finally{if(alive.current)setBusy(false);}
  }
  async function saveTiming() {
    if (!api || busy) return;
    setBusy(true); setError(''); setFeedback('');
    try {
      const data = await value(api.ordersConfigureTracking({ automatic: timing !== '0', refreshMinutes: timing === '0' ? workspace?.tracking?.refreshMinutes ?? 30 : Number(timing) }));
      if (alive.current) { setWorkspace(data); setFeedback('Delivery refresh timing saved.'); }
    } catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  return <section className="mail-settings orders-modal" aria-label={section === 'orders' ? 'Orders and tracking' : 'Email connections'}>
    <header className="mail-settings-heading"><Settings2 size={18}/><div><h2>{section === 'orders' ? 'Orders & tracking' : 'Email connections'}</h2><p>{section === 'orders' ? 'Choose your order sources and how often deliveries refresh.' : 'Manage connected inbox settings.'}</p></div></header>
    {!api && <p>Open the desktop app to manage scanning and connections.</p>}
    {section === 'orders' && <>
    <div className="mail-settings-row">
      <span className="mail-settings-icon"><ScanSearch size={21}/></span>
      <div><h3>Order sources</h3><p>{workspace ? `${workspace.settings.accountIds.length} inboxes selected · ${workspace.settings.automatic ? 'Automatic scanning' : 'Manual scanning'}` : 'Choose your connected inboxes and scan history.'}</p></div>
      <button className="ord-button" disabled={!workspace || busy} onClick={() => { setError(''); setPanel('scan'); }}>Manage sources</button>
    </div>
    <div className="mail-settings-row"><span className="mail-settings-icon"><ScanSearch size={21}/></span><div><h3>Discord sources</h3><p>Manage your existing optional Discord order source.</p></div><button className="ord-button" disabled={!workspace||busy} onClick={()=>{setError('');setPanel('discord')}}>Discord settings</button></div>
    <div className="mail-settings-row">
      <span className="mail-settings-icon"><Clock3 size={21}/></span>
      <div><h3>Delivery updates</h3><p>Refresh on startup and at this interval while Habibi Cart is open. Completed deliveries stop refreshing.</p></div>
      <div className="mail-settings-timing"><label htmlFor="delivery-refresh-timing">Refresh timing</label><select id="delivery-refresh-timing" className="ord-field" value={timing} disabled={!workspace || busy} onChange={event => setTiming(event.target.value)}>
        <option value="0">Manual only</option><option value="30">Every 30 minutes</option><option value="60">Every hour</option><option value="120">Every 2 hours</option><option value="360">Every 6 hours</option>
      </select><button className="ord-button" disabled={!workspace || busy} onClick={() => void saveTiming()}>Save timing</button></div>
    </div>
    </>}
    {section === 'connections' && <div className="mail-settings-row">
      <span className="mail-settings-icon"><Server size={21}/></span>
      <div><h3>IMAP bridge</h3><p>One local login for your connected inboxes. New inboxes join automatically.</p></div>
      <button className="ord-button" disabled={!workspace || busy} onClick={() => { setError(''); setPanel('bridge'); }}>IMAP bridge settings</button>
    </div>}
    {error && panel !== 'scan' && <p role="alert" className="ord-form-error">{error}</p>}
    {feedback && <p role="status" className="mail-settings-feedback">{feedback}</p>}
    {panel === 'scan' && workspace && <ScanSettingsDialog accounts={accounts} settings={workspace.settings} error={error} busy={busy} onClose={() => setPanel(undefined)} onSave={settings => void saveScan(settings)}/>}
    {panel === 'discord' && workspace && <DiscordSetup previous={workspace.discord} error={error} busy={busy} onClose={()=>{if(!busy)setPanel(undefined)}} onSave={settings=>void saveDiscord(settings)}/>}
    {panel === 'bridge' && api && <ImapBridgeSetup api={api} accounts={accounts} onClose={() => setPanel(undefined)}/>}
  </section>;
}
