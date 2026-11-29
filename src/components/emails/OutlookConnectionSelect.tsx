import { useEffect, useState } from 'react';
import type { OutlookConnection, ProxySettings } from '../../types/desktop';
import { useProfileStore } from '../../store/useProfileStore';
import { emailField, type EmailApi } from './EmailAccountImport';

export const connectionValue = (connection?: OutlookConnection) => connection?.mode === 'group' ? connection.groupId : '';
export const connectionChoice = (value: string): OutlookConnection => value ? { mode: 'group', groupId: value } : { mode: 'direct' };

export function useProxyGroups(api: EmailApi) {
  const emailAccountsActive = useProfileStore(state => state.activeTab === 'email-accounts' || state.activeTab === 'email-connected' || state.activeTab === 'email-account-manager');
  const [settings, setSettings] = useState<ProxySettings>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!emailAccountsActive) return;
    let active = true;
    api.listProxies().then(result => {
      if (!active) return;
      if (result.error !== undefined) setError(result.error);
      else { setSettings(result.value); setError(''); }
    }).catch(() => { if (active) setError('Could not load proxy groups.'); });
    return () => { active = false; };
  }, [api, emailAccountsActive]);
  return { settings, error };
}

export function ConnectionOptions({ settings, value }: { settings?: ProxySettings; value: string }) {
  return <>
    <option value="">Direct connection — this computer’s network</option>
    {settings?.groups.map(group => <option key={group.id} value={group.id}>{group.name} ({group.count} proxies{!group.count ? ' · empty' : ''})</option>)}
    {value && !settings?.groups.some(group => group.id === value) && <option value={value} disabled>Unavailable proxy group</option>}
  </>;
}

export function OutlookConnectionSelect({ settings, value, onChange, label = 'Outlook browser connection', shared }: {
  settings?: ProxySettings; value: string; onChange: (value: string) => void; label?: string; shared?: string;
}) {
  return <label className="flex flex-col gap-1 text-sm">{label}
    <select className={emailField} aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {shared !== undefined && <option value="shared">Use shared choice ({shared})</option>}
      <ConnectionOptions settings={settings} value={value === 'shared' ? '' : value} />
    </select>
    {value && value !== 'shared' && settings?.groups.find(group => group.id === value)?.count === 0 &&
      <span>Add or move proxies into this empty group before signing in.</span>}
  </label>;
}

export function ConnectionScope() {
  return <p className="text-xs text-slate-600 dark:text-slate-400">Applies to managed Outlook sign-in and deletion approval. Proxy groups require the managed Login Task. Inbox requests, IMAP and test-email consent use this computer’s network. Retries keep the assigned proxy; Reset keeps this choice.</p>;
}
