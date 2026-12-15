import { useState } from 'react';
import type { EmailAccount } from '../../types/desktop';
import type { OrderWorkspace } from '../../types/orders';
import { OrderModal as Modal } from './OrderModal';
const button = 'ord-button', primary = 'ord-button ord-primary', input = 'ord-field';
const LOOKBACK_OPTIONS: readonly [number, string][] = [
  [1, 'Today (past 24 hours)'],
  [7, 'Past 7 days'],
  [14, 'Past 14 days'],
  [30, 'Past 30 days'],
  [90, 'Past 90 days']
];
export function ScanSettingsDialog({ accounts, settings, onSave, onClose, busy, error }: { accounts: EmailAccount[]; settings: OrderWorkspace['settings']; onSave: (value: OrderWorkspace['settings'] & { rescan?: boolean }) => void; onClose: () => void; busy: boolean; error: string }) {
  const [ids, setIds] = useState(() => settings.accountIds.filter(id => accounts.some(account => account.id === id)));
  const [days, setDays] = useState(() => LOOKBACK_OPTIONS.some(([d]) => d === settings.days) ? settings.days : Math.min(settings.days || 30, 90));
  const [automatic, setAutomatic] = useState(settings.automatic), [rescan, setRescan] = useState(false);
  const connectedIds = accounts.filter(account => account.connected).map(account => account.id);
  const selectedCount = connectedIds.filter(id => ids.includes(id)).length;
  return <Modal title="Scan settings" subtitle="Shared lookback for Orders and Raffle Tracker." busy={busy} onClose={onClose}
    footer={<button className={primary} disabled={busy} onClick={() => onSave({ accountIds: ids, days, automatic, rescan })}>Save scan settings</button>}>
    {error && <p role="alert" className="ord-form-error">{error}</p>}
    <label className="ord-form-label">Initial history (max 90 days)
      <select className={input} disabled={busy} value={days} onChange={e => setDays(Number(e.target.value))}>
        {LOOKBACK_OPTIONS.map(([d, label]) => <option key={d} value={d}>{label}</option>)}
      </select>
    </label>
    <fieldset className="ord-form-section"><legend>Inboxes to scan</legend>
      <div className="ord-picker-toolbar">
        <button type="button" className={button} disabled={busy || !connectedIds.length || selectedCount === connectedIds.length}
          onClick={() => setIds(current => [...new Set([...current, ...connectedIds])])}>Select all</button>
        <button type="button" className={button} disabled={busy || !ids.length} onClick={() => setIds([])}>Clear selection</button>
        <span className="ord-subdued" aria-live="polite">{selectedCount} of {connectedIds.length} connected inboxes selected</span>
      </div>
      <div className="ord-inbox-list">{accounts.map(account => <label key={account.id} className="ord-inbox-row">
        <input type="checkbox" checked={ids.includes(account.id)} disabled={busy || (!account.connected && !ids.includes(account.id))}
          aria-label={account.email + (account.connected ? '' : ' · Not connected')}
          onChange={e => setIds(e.target.checked ? [...ids, account.id] : ids.filter(id => id !== account.id))}/>
        <span>{account.email}</span>
        <small className="ord-connection" data-connected={account.connected}>{account.connected ? 'Connected' : 'Not connected'}</small>
      </label>)}
      {!accounts.length && <p className="ord-subdued p-3">No inboxes added yet.</p>}</div>
    </fieldset>
    <div className="ord-check-group">
      <label className="ord-checkline"><input type="checkbox" checked={automatic} disabled={busy} onChange={e => setAutomatic(e.target.checked)}/>Check for new mail every 5 minutes while the app is open</label>
      <label className="ord-checkline"><input type="checkbox" checked={rescan} disabled={busy} onChange={e => setRescan(e.target.checked)}/>Rescan chosen history, keeping saved orders</label>
    </div>
    <details className="ord-form-help"><summary>How inbox scanning works</summary>
      <p>Scanning reads connected Inbox folders and only checks new mail since each inbox’s last scan unless you check “Rescan chosen history” above. Newly connected inboxes join automatically once scanning is set up. Messages are not sent, moved or marked read.</p>
      <p>Each scan handles up to 500 messages per inbox. Remaining history continues in later batches. Changing the history period starts a new pass and keeps saved orders.</p>
    </details>
  </Modal>;
}
