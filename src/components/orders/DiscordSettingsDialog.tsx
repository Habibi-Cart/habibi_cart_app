import { useState } from 'react';
import { OrderModal as Modal } from './OrderModal';
import type { DiscordScanSettings, OrderWorkspace } from '../../types/orders';
const button='ord-button', primary='ord-button ord-primary', input='ord-field';
export function DiscordSetup({ previous, error, busy, onClose, onSave }: { previous?: OrderWorkspace['discord']; error: string; busy: boolean; onClose: () => void; onSave: (value: DiscordScanSettings) => void }) {
  const [token, setToken] = useState(''), [channels, setChannels] = useState(previous?.channels.map(c => c.id).join('\n') ?? '');
  const [enabled, setEnabled] = useState(previous?.enabled ?? true), [automatic, setAutomatic] = useState(previous?.automatic ?? true);
  const [days, setDays] = useState(previous?.days ?? 30), [rescan, setRescan] = useState(false);
  const values = channels.split(/[\s,]+/).filter(Boolean).map(value => value.match(/^https:\/\/(?:www\.)?discord\.com\/channels\/\d{17,20}\/(\d{17,20})\/?$/)?.[1] ?? value);
  const ids = [...new Set(values)];
  const valid = ids.length <= 20 && ids.every(id => /^\d{17,20}$/.test(id)) && (!enabled || (ids.length > 0 && (!!token || previous?.connected)));
  return <Modal title="Discord sources" subtitle="Match checkout notifications with saved orders." onClose={onClose} busy={busy}
    secondary={previous?.connected && <button className={button + ' ord-footer-left'} disabled={busy} onClick={() => onSave({ channelIds: [], days, enabled: false, automatic: false, disconnect: true })}>Disconnect Discord</button>}
    footer={
    <button className={primary} disabled={busy || !valid} onClick={() => { onSave({ token: token || undefined, channelIds: ids, days, enabled, automatic, rescan }); setToken(''); }}>
      {busy ? 'Checking Discord…' : enabled ? 'Save and scan Discord' : 'Save Discord settings'}
    </button>
  }>
    <p className="ord-subdued">Optional. Email scanning works on its own. Read chosen server channels for checkout, review-hold, cancellation and decline notifications, then match them with email orders.</p>
    {error && <p role="alert" className="ord-form-error">{error}</p>}
    <details className="ord-form-help"><summary className="cursor-pointer font-semibold">First-time bot setup</summary><ol className="mt-2 list-inside list-decimal space-y-2"><li>Create your own bot at discord.com/developers/applications.</li><li>Under Bot, enable Message Content Intent. Copy its bot token into the field below. Use a bot token, not your personal account token or a webhook URL.</li><li>Use the portal’s bot installation link to add it to your server with View Channel and Read Message History. Restrict channel access in Discord as needed. No sending or message-management permission is needed.</li><li>In Discord, enable Developer Mode under Advanced, then right-click each channel and Copy Channel ID. Paste IDs or channel links below.</li></ol><p className="mt-2">Only selected text channels or specific threads are scanned; selecting a parent does not include its threads. Your bot token is saved encrypted on this PC and is never returned with saved settings.</p></details>
    {previous?.connected && <p className="ord-subdued">Saved bot: {previous.botName || 'configured'}. Leave the token blank to keep it.</p>}
    <label className="ord-form-label">Bot token<input type="password" autoComplete="new-password" spellCheck={false} className={input} aria-label="Discord bot token" value={token} disabled={busy} onChange={e => setToken(e.target.value.trim())} placeholder={previous?.connected ? 'Keep saved token' : 'Paste bot token'}/></label>
    <label className="ord-form-label">Channel IDs or links<textarea aria-label="Discord channel IDs" className={input + ' min-h-20'} value={channels} disabled={busy} onChange={e => setChannels(e.target.value)} placeholder="One per line (up to 20)"/></label>
    {!!ids.length && !valid && <p className="ord-form-error">Use valid channel IDs or channel links. Add a bot token for first-time setup.</p>}
    <label className="ord-form-label">Initial Discord history<select className={input} value={days} disabled={busy} onChange={e => setDays(Number(e.target.value))}>{([[1, 'Today (past 24 hours)'], [7, 'Past 7 days'], [14, 'Past 14 days'], [30, 'Past 30 days'], [90, 'Past 90 days']] as const).map(([d, label]) => <option key={d} value={d}>{label}</option>)}</select></label>
    <label className="ord-checkline"><input type="checkbox" checked={enabled} disabled={busy} onChange={e => setEnabled(e.target.checked)}/>Enable Discord scanning</label>
    <label className="ord-checkline"><input type="checkbox" checked={automatic} disabled={busy} onChange={e => setAutomatic(e.target.checked)}/>Check for new Discord messages every minute while the app is open</label>
    <label className="ord-checkline"><input type="checkbox" checked={rescan} disabled={busy} onChange={e => setRescan(e.target.checked)}/>Rescan chosen Discord history, keeping saved orders</label>
    <details className="ord-form-help"><summary>How Discord matching works</summary><p>Retailer, order ID and recipient must match to combine sources. Missing identities and disagreements need review. Item subtotals exclude tax and shipping. Scans are read-only, handle up to 2,000 messages per channel per batch, and continue unfinished history in the next batch. Recent edits are rechecked for five minutes; rescan history for older edits.</p></details>
    <p className="ord-subdued">Pausing, removing channels or disconnecting keeps already saved orders and their evidence.</p>
  </Modal>;
}
