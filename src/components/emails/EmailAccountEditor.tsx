import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { EmailAccount } from '../../types/desktop';
import { emailButton, emailField, providerNames, type EmailApi } from './EmailAccountImport';

import { useProxyGroups, OutlookConnectionSelect, ConnectionScope, connectionChoice, connectionValue } from './OutlookConnectionSelect';

export function EmailDialog({ title, onClose, className, children }: { title: string; onClose: () => void; className?: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-label={title} onCancel={event => { event.preventDefault(); onClose(); }}
      className={`hc-mail-dialog fixed inset-0 m-auto max-h-[85vh] overflow-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 ${className || 'w-[min(38rem,calc(100%-2rem))]'}`}>
      <header className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button type="button" className="rounded-lg p-2 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </header>
      {children}
    </dialog>
  );
}

export function EmailAccountEditor({ api, account, imapAccounts, onSave }: {
  api: EmailApi; account: EmailAccount; imapAccounts: EmailAccount[]; onSave: (account: EmailAccount, status: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { settings: proxies, error: proxyError } = useProxyGroups(api);
  const [connection, setConnection] = useState(connectionValue(account.proxyConnection));
  const outlook = account.provider === 'outlook';

  async function save(operation: () => ReturnType<EmailApi['setBackup']>, message: string) {
    setBusy(true);
    setError('');
    try {
      const result = await operation();
      if (result.error !== undefined) setError(result.error);
      else onSave(result.value, message);
    } catch {
      setError('Could not save the account settings.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="break-all text-sm">{account.email} · {providerNames[account.provider]}</p>
      {outlook ? (
        <>
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            void save(async () => {
              const result = await api.setProxyConnection({ ids: [account.id], connection: connectionChoice(connection) });
              return result.error !== undefined ? { error: result.error } : { value: result.value[0] };
            }, 'Outlook browser connection saved. Retained browser session cleared.');
          }}>
            <fieldset disabled={busy} className="space-y-3">
              <OutlookConnectionSelect settings={proxies} value={connection} onChange={setConnection} />
              <ConnectionScope />
              {proxyError && <p role="alert" className="text-sm">{proxyError}</p>}
              <button className={emailButton}>Save browser connection</button>
            </fieldset>
          </form>
          <form onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void save(() => api.setBackup({ id: account.id, backupEmail: String(data.get('email')),
              backupAccountId: String(data.get('inbox')) }), 'Backup inbox settings saved.');
          }}>
            <fieldset disabled={busy} className="space-y-3">
              <label className="flex flex-col gap-1 text-sm">Backup email address
                <input className={emailField} type="email" name="email" defaultValue={account.backupEmail ?? ''} />
              </label>
              <label className="flex flex-col gap-1 text-sm">Backup inbox
                <select aria-label="Backup inbox" className={emailField} name="inbox" defaultValue={account.backupAccountId ?? ''}>
                  <option value="">Choose a linked IMAP inbox</option>
                  {imapAccounts.map(item => <option value={item.id} key={item.id}>{item.email}</option>)}
                </select>
              </label>
              <button className={emailButton} type="submit">Save backup settings</button>
            </fieldset>
          </form>
          {window.desktopApp?.platform === 'win32' && (
            <form className="border-t border-slate-200 pt-4 dark:border-slate-700" onSubmit={event => {
              event.preventDefault();
              const password = String(new FormData(event.currentTarget).get('password'));
              event.currentTarget.reset();
              void save(() => api.saveLoginPassword({ id: account.id, password }), 'Login Task password saved.');
            }}>
              <fieldset disabled={busy} className="space-y-3">
                <label className="flex flex-col gap-1 text-sm">Outlook password for Login Task
                  <input className={emailField} type="password" name="password" maxLength={4096} autoComplete="new-password"
                    required placeholder={account.hasLoginPassword ? 'Password saved' : 'Enter your Outlook password'} />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button className={emailButton} type="submit">Save Login Task password</button>
                  {account.hasLoginPassword && <button className={emailButton} type="button" onClick={() => {
                    void save(() => api.saveLoginPassword({ id: account.id, password: '' }), 'Login Task password cleared.');
                  }}>Clear saved password</button>}
                </div>
              </fieldset>
            </form>
          )}
        </>
      ) : (
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const server = account.provider === 'custom' ? { host: String(data.get('host')), port: Number(data.get('port')),
            security: data.get('security') === 'starttls' ? 'starttls' as const : 'tls' as const } : undefined;
          const password = String(data.get('password'));
          const passwordField = event.currentTarget.elements.namedItem('password') as HTMLInputElement;
          passwordField.value = '';
          void save(() => api.updateImap({ id: account.id, password, server }), 'IMAP settings saved.');
        }}>
          <fieldset disabled={busy} className="space-y-3">
            {account.provider === 'custom' && (
              <>
                <label className="flex flex-col gap-1 text-sm">IMAP server
                  <input className={emailField} name="host" required defaultValue={account.server?.host} />
                </label>
                <div className="flex flex-wrap gap-3">
                  <label className="flex flex-col gap-1 text-sm">Port
                    <input className={`${emailField} w-28`} type="number" name="port" min={1} max={65535} required defaultValue={account.server?.port ?? 993} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">Encryption
                    <select className={emailField} name="security" defaultValue={account.server?.security ?? 'tls'}>
                      <option value="tls">TLS</option>
                      <option value="starttls">STARTTLS</option>
                    </select>
                  </label>
                </div>
              </>
            )}
            <label className="flex flex-col gap-1 text-sm">{account.provider === 'custom' ? 'IMAP password' : 'App password'}
              <input className={emailField} type="password" name="password" maxLength={4096} autoComplete="new-password"
                placeholder="Leave blank to keep the saved password" />
            </label>
            <button className={emailButton} type="submit">Save IMAP settings</button>
          </fieldset>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}
