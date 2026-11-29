import { useRef, useState } from 'react';
import type { EmailAccount, EmailImport, EmailImportRow, EmailProvider } from '../../types/desktop';
import type { EmailGroup } from '../../utils/emailView';
import { emailProviderNames } from '../../utils/emailView';

export const emailButton = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-slate-700';
export const emailField = `${emailButton} bg-white dark:bg-slate-900`;
export const providerNames = emailProviderNames;
export type EmailApi = NonNullable<NonNullable<Window['desktopApp']>['outlook']>;
import { useProxyGroups, OutlookConnectionSelect, ConnectionScope, connectionChoice } from './OutlookConnectionSelect';

type ImportMode = 'single' | 'multiple';

const pasteHelp: Record<EmailProvider, { format: string; examples: string }> = {
  outlook: {
    format: 'Use email:password:backup-email. A login password and backup email are required for each new Outlook account.',
    examples: 'sample-one@outlook.com:example-password:backup@example.com\nsample-two@hotmail.com:example-password:backup-two@example.com\nsample-three@outlook.com:example-password:backup-three@example.com'
  },
  gmail: { format: 'Use email:app-password with a Gmail or Googlemail address.', examples: 'sample@gmail.com:example-app-password' },
  icloud: {
    format: 'Use email:app-password with an iCloud, me.com, or mac.com address.',
    examples: 'sample@icloud.com:example-app-password'
  },
  custom: {
    format: 'Use email:imap-password. Everything after the first colon is the password. The server settings apply to every row.',
    examples: 'sample@example.com:example-imap-password'
  }
};

const fieldLabel = 'flex flex-col gap-1 text-sm';
const help = 'text-sm text-slate-600 dark:text-slate-400';
const issueText = 'text-sm text-red-700 dark:text-red-300';

function InboxOptions({ inboxes, selected }: { inboxes: EmailAccount[]; selected: string }) {
  return <>
    <option value="">Unlinked</option>
    {inboxes.map(inbox => <option key={inbox.id} value={inbox.id}>{inbox.email} · {providerNames[inbox.provider]}</option>)}
    {selected && !inboxes.some(inbox => inbox.id === selected) &&
      <option value={selected} disabled>Unavailable inbox</option>}
  </>;
}

export type EmailImportGroupChoice = { id?: string; name?: string };

export function EmailAccountImport({ api, accounts, groups, disabled, onImport }: {
  api: EmailApi;
  accounts: EmailAccount[];
  groups: EmailGroup[];
  disabled: boolean;
  onImport: (accounts: EmailAccount[], added: number, group: EmailImportGroupChoice) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [provider, setProvider] = useState<EmailProvider | ''>('');
  const [mode, setMode] = useState<ImportMode>();
  const [groupChoice, setGroupChoice] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [preview, setPreview] = useState<EmailImportRow[]>();
  const [refreshedAccounts, setRefreshedAccounts] = useState<EmailAccount[]>();
  const { settings: proxySettings, error: proxyError } = useProxyGroups(api);
  const [singleConnection, setSingleConnection] = useState('');
  const [sharedConnection, setSharedConnection] = useState('');
  const [sharedConnections, setSharedConnections] = useState<Record<number, string>>({});
  const [connectionOverrides, setConnectionOverrides] = useState<Partial<Record<number, string>>>({});
  const [singleInbox, setSingleInbox] = useState('');
  const [sharedInbox, setSharedInbox] = useState('');
  const [selectedLines, setSelectedLines] = useState<number[]>([]);
  const [sharedLinks, setSharedLinks] = useState<Record<number, string>>({});
  const [overrides, setOverrides] = useState<Partial<Record<number, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const inboxes = (refreshedAccounts ?? accounts).filter(account => account.provider !== 'outlook' && account.connected);
  const validRows = preview?.filter(row => !row.issue) ?? [];
  const canSaveBulk = validRows.length > 0 && !validRows.some(row => row.backupIssue || row.proxyIssue);
  const canSaveOutlookPassword = provider === 'outlook' && window.desktopApp?.platform === 'win32';
  const sharedLabel = (id?: string) => inboxes.find(inbox => inbox.id === id)?.email ?? (id ? 'Unavailable inbox' : 'Unlinked');

  function invalidatePreview() {
    setPreview(undefined);
    setSelectedLines([]);
    setSharedLinks({});
    setSharedConnections({});
    setConnectionOverrides({});
    setOverrides({});
    setError('');
  }

  function clearBackupIssues(lines: number[]) {
    setPreview(current => current?.map(row => lines.includes(row.line) ? { ...row, backupIssue: undefined } : row));
  }

  function applySharedInbox() {
    setSharedLinks(current => ({ ...current, ...Object.fromEntries(selectedLines.map(line => [line, sharedInbox])) }));
    clearBackupIssues(selectedLines.filter(line => overrides[line] === undefined));
  }

  function clearProxyIssues(lines: number[]) {
    setPreview(current => current?.map(row => lines.includes(row.line) ? { ...row, proxyIssue: undefined } : row));
  }

  async function submit(save: boolean) {
    if (!form.current || !provider || !mode || busy || disabled) return;
    const data = new FormData(form.current);
    const custom = provider === 'custom' ? {
      host: String(data.get('host')), port: Number(data.get('port')),
      security: data.get('security') === 'starttls' ? 'starttls' as const : 'tls' as const
    } : undefined;
    const backupLinks = provider === 'outlook' ? mode === 'single' ? { 1: singleInbox }
      : Object.fromEntries(validRows.map(row => [row.line, overrides[row.line] ?? sharedLinks[row.line] ?? ''])) : undefined;
    const proxyConnections = provider === 'outlook' ? mode === 'single' ? { 1: connectionChoice(singleConnection) }
      : Object.fromEntries(validRows.map(row => [row.line, connectionChoice(connectionOverrides[row.line] ?? sharedConnections[row.line] ?? '')])) : undefined;
    const common = { provider, custom, backupLinks, proxyConnections,
      useOutlookPasswords: canSaveOutlookPassword, requireOutlookCredentials: canSaveOutlookPassword };
    const request: EmailImport = mode === 'single' ? { ...common, single: {
      email: String(data.get('email') ?? ''), password: String(data.get('password') ?? ''),
      backupEmail: String(data.get('backup-email') ?? '')
    } } : { ...common, text: String(data.get('accounts') ?? '') };
    if (request.text !== undefined && !request.text.trim()) {
      setError('Paste at least one account to preview.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (save) {
        const result = await api.importAccounts(request);
        if (result.error !== undefined) { setError(result.error); return; }
        if (result.value.added) onImport(result.value.accounts, result.value.added,
          groupChoice === 'new' ? { name: newGroupName.trim() } : groupChoice ? { id: groupChoice } : {});
        else {
          setRefreshedAccounts(result.value.accounts);
          setPreview(result.value.rows);
          const validLines = new Set(result.value.rows.filter(row => !row.issue).map(row => row.line));
          setSelectedLines(current => current.filter(line => validLines.has(line)));
        }
      } else {
        const result = await api.previewImport(request);
        if (result.error !== undefined) { setError(result.error); return; }
        setPreview(result.value);
        setSelectedLines(result.value.filter(row => !row.issue).map(row => row.line));
      }
    } catch {
      setError('Could not process the account import.');
    } finally {
      setBusy(false);
    }
  }

  const next = () => {
    setError('');
    if (step === 1 && !provider) { setError('Choose an email provider.'); return; }
    if (step === 2 && !mode) { setError('Choose single or multiple accounts.'); return; }
    if (step === 3 && groupChoice === 'new') {
      const name = newGroupName.trim();
      if (!name) { setError('Enter a name for the new group.'); return; }
      if (groups.some(group => group.name.toLowerCase() === name.toLowerCase())) {
        setError('A group already has this name. Choose it from the list instead.'); return;
      }
    }
    setStep(value => Math.min(4, value + 1) as 1 | 2 | 3 | 4);
  };

  const chooseProvider = (value: EmailProvider) => {
    setProvider(value);
    setMode(undefined);
    setSingleInbox('');
    setSingleConnection('');
    setSharedConnection('');
    setSharedInbox('');
    invalidatePreview();
  };

  const chooseMode = (value: ImportMode) => {
    setMode(value);
    setSingleInbox('');
    setSingleConnection('');
    setSharedConnection('');
    setSharedInbox('');
    invalidatePreview();
  };

  const stepTitles = ['Email provider', 'Account type', 'Group', mode === 'multiple' ? 'Mailbox list' : 'Account details'];
  return (
    <form ref={form} noValidate className="email-account-wizard" onSubmit={event => { event.preventDefault(); if (step === 4) void submit(mode === 'single'); else next(); }}>
      <div className="email-wizard-progress" aria-label={`Step ${step} of 4: ${stepTitles[step - 1]}`}>
        <p><strong>Step {step} of 4</strong><span>{stepTitles[step - 1]}</span></p>
        <div>{stepTitles.map((title, index) => <span key={title} data-complete={index < step} aria-hidden="true" />)}</div>
      </div>
      <fieldset disabled={disabled || busy} className="space-y-4">
        {step === 1 && <fieldset className="email-provider-choices">
          <legend>Choose a provider</legend>
          {(Object.entries(providerNames) as [EmailProvider, string][]).map(([value, label]) => (
            <label key={value} data-selected={provider === value}>
              <input type="radio" name="provider-choice" value={value} checked={provider === value} onChange={() => chooseProvider(value)} />
              <span aria-hidden="true">{value === 'outlook' ? 'O' : value === 'gmail' ? 'G' : value === 'icloud' ? '☁' : '✉'}</span>
              <strong>{label}</strong>
            </label>
          ))}
        </fieldset>}
        {step === 2 && provider && <fieldset className="email-mode-choices">
          <legend>{providerNames[provider]}</legend>
          <label data-selected={mode === 'single'}><input type="radio" name="mode" checked={mode === 'single'} onChange={() => chooseMode('single')} /><span><strong>Single account</strong><small>Connect one existing mailbox</small></span></label>
          <label data-selected={mode === 'multiple'}><input type="radio" name="mode" checked={mode === 'multiple'} onChange={() => chooseMode('multiple')} /><span><strong>Multiple accounts</strong><small>Import a list of existing mailboxes</small></span></label>
        </fieldset>}
        {step === 3 && <div className="email-wizard-group">
          <p className={help}>Assign the mailbox to a group, or leave it ungrouped.</p>
          <label className={fieldLabel}>Group
            <select aria-label="Account group" className={emailField} value={groupChoice} onChange={event => { setGroupChoice(event.target.value); setError(''); }}>
              <option value="">Ungrouped</option>
              {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              <option value="new">+ Create a group</option>
            </select>
          </label>
          {groupChoice === 'new' && <label className={fieldLabel}>Group name
            <input autoFocus aria-label="New account group name" className={emailField} value={newGroupName} maxLength={60} onChange={event => { setNewGroupName(event.target.value); setError(''); }} placeholder="Enter group name" />
          </label>}
        </div>}
        {step === 4 && provider && mode && (
          <>
            <div className="email-wizard-summary"><span>{providerNames[provider]} · {mode === 'single' ? 'Single account' : 'Multiple accounts'} · {groupChoice === 'new' ? newGroupName.trim() : groups.find(group => group.id === groupChoice)?.name ?? 'Ungrouped'}</span><button type="button" className={emailButton} disabled={busy} onClick={() => { setError(''); setStep(3); }}>Back</button></div>
            <div key={provider + mode} className="space-y-3" onChange={invalidatePreview}>
              {provider === 'custom' && (
                <div className="flex flex-wrap items-end gap-3">
                  <label className={fieldLabel}>IMAP server
                    <input className={emailField} name="host" placeholder="imap.example.com" />
                  </label>
                  <label className={fieldLabel}>Port
                    <input className={emailField + ' w-24'} name="port" type="number" min="1" max="65535" defaultValue="993" />
                  </label>
                  <label className={fieldLabel}>Encryption
                    <select aria-label="Encryption" className={emailField} name="security" defaultValue="tls" onChange={event => {
                      const port = event.currentTarget.form?.elements.namedItem('port');
                      if (port instanceof HTMLInputElement && ['993', '143'].includes(port.value)) {
                        port.value = event.currentTarget.value === 'tls' ? '993' : '143';
                      }
                    }}>
                      <option value="tls">TLS</option>
                      <option value="starttls">STARTTLS</option>
                    </select>
                  </label>
                </div>
              )}
              {mode === 'single' ? (
                <>
                  <label className={fieldLabel}>Email address
                    <input className={emailField} name="email" type="email" maxLength={254} autoComplete="off" />
                  </label>
                  {(provider !== 'outlook' || canSaveOutlookPassword) && (
                    <label className={fieldLabel}>
                      {provider === 'outlook' ? 'Outlook login password' : provider === 'custom' ? 'IMAP password' : 'App password'}
                      <input className={emailField} name="password" type="password" maxLength={4096} autoComplete="new-password" required={canSaveOutlookPassword} />
                    </label>
                  )}
                  {provider === 'outlook' && (
                    <label className={fieldLabel}>Backup email address
                      <input className={emailField} name="backup-email" type="email" maxLength={254} autoComplete="off" required={canSaveOutlookPassword} />
                    </label>
                  )}
                </>
              ) : (
                <>
                  <p className={help}>{pasteHelp[provider].format} Paste one account per line.</p>
                  <label className={fieldLabel}>Accounts to import
                    <textarea className={emailField + ' w-full resize-y font-mono'} name="accounts" rows={4} maxLength={256000}
                      spellCheck={false} autoComplete="off" placeholder={pasteHelp[provider].examples} />
                  </label>
                  {canSaveOutlookPassword && <p className={help}>Login passwords are saved in encrypted storage for managed sign-in.</p>}
                </>
              )}
            </div>
            {provider === 'outlook' && (mode === 'single' || preview) && (
              <p className={help}>The backup email is the address Microsoft sends the code to. Choose the connected IMAP inbox that receives it. You can link the inbox later in Edit account; automatic code retrieval needs that link.</p>
            )}
            {provider === 'outlook' && <>
              <ConnectionScope />
              {proxyError && <p role="alert" className={issueText}>{proxyError}</p>}
              {mode === 'single' && <OutlookConnectionSelect settings={proxySettings} value={singleConnection} onChange={value => {
                setSingleConnection(value); clearProxyIssues([1]);
              }} />}
            </>}
            {mode === 'single' ? (
              <>
                {provider === 'outlook' && (
                  <label className={fieldLabel}>Backup inbox
                    <select aria-label="Backup inbox" className={emailField} value={singleInbox} onChange={event => {
                      setSingleInbox(event.target.value);
                      clearBackupIssues([1]);
                    }}>
                      <InboxOptions inboxes={inboxes} selected={singleInbox} />
                    </select>
                    {!inboxes.length && <span className={help}>Connect an IMAP inbox to make it available here.</span>}
                  </label>
                )}
                {preview?.map(row => (row.issue || row.backupIssue || row.proxyIssue) &&
                  <p key={row.line} role="alert" className={issueText}>{row.issue || row.backupIssue || row.proxyIssue}</p>)}
                <button className={emailButton} type="submit">Add account</button>
              </>
            ) : (
              <>
                <button className={emailButton} type="submit">Preview import</button>
                {preview && (
                  <div className="space-y-3">
                    <p role="status" className="text-sm">{validRows.filter(row => !row.backupIssue).length} ready to add · {preview.length - validRows.length} skipped</p>
                    {provider === 'outlook' && validRows.length > 0 && (
                      <div className="space-y-2">
                        <OutlookConnectionSelect settings={proxySettings} value={sharedConnection} onChange={setSharedConnection} label="Shared Outlook browser connection" />
                        <button className={emailButton} type="button" disabled={!selectedLines.length} onClick={() => {
                          setSharedConnections(current => ({ ...current, ...Object.fromEntries(selectedLines.map(line => [line, sharedConnection])) }));
                          clearProxyIssues(selectedLines.filter(line => connectionOverrides[line] === undefined));
                        }}>Apply connection to selected rows</button>
                        <p className={help}>Individual connection overrides are kept when applying a shared choice.</p>
                        <label className={fieldLabel}>Shared backup inbox
                          <select aria-label="Shared backup inbox" className={emailField} value={sharedInbox} onChange={event => setSharedInbox(event.target.value)}>
                            <InboxOptions inboxes={inboxes} selected={sharedInbox} />
                          </select>
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={selectedLines.length === validRows.length} onChange={event =>
                              setSelectedLines(event.target.checked ? validRows.map(row => row.line) : [])} />
                            Select all valid rows
                          </label>
                          <button className={emailButton} type="button" disabled={!selectedLines.length ||
                            (!!sharedInbox && !inboxes.some(inbox => inbox.id === sharedInbox))}
                            onClick={applySharedInbox}>Apply to selected rows</button>
                        </div>
                        <p className={help}>{inboxes.length ? 'Individual choices, including Unlinked, are kept when you apply a shared inbox.'
                          : 'Connect an IMAP inbox to make it available here.'}</p>
                      </div>
                    )}
                    <ul aria-label="Import preview" className="max-h-64 divide-y divide-slate-200 overflow-auto rounded border border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
                      {preview.map(row => (
                        <li key={row.line} className="space-y-1 p-2">
                          <p className="break-all">Line {row.line}{row.email && <> · {row.email}</>}{row.backupEmail && <> · Backup email {row.backupEmail}</>}</p>
                          {row.issue && <p className={issueText}>{row.issue}</p>}
                          {row.proxyIssue && <p role="alert" className={issueText}>{row.proxyIssue}</p>}
                          {row.backupIssue && <p role="alert" className={issueText}>{row.backupIssue}</p>}
                          {provider === 'outlook' && !row.issue && (
                            <div className="flex flex-wrap items-center gap-2">
                              <OutlookConnectionSelect settings={proxySettings} label={'Outlook browser connection for line ' + row.line}
                                value={connectionOverrides[row.line] ?? 'shared'} shared={sharedConnections[row.line]
                                  ? proxySettings?.groups.find(group => group.id === sharedConnections[row.line])?.name ?? 'Unavailable group' : 'Direct connection'}
                                onChange={value => {
                                  setConnectionOverrides(current => ({ ...current, [row.line]: value === 'shared' ? undefined : value }));
                                  clearProxyIssues([row.line]);
                                }} />
                              <label className="flex items-center gap-1">
                                <input type="checkbox" aria-label={'Select line ' + row.line + ' for shared inbox'}
                                  checked={selectedLines.includes(row.line)} onChange={event => {
                                    const selected = event.target.checked;
                                    setSelectedLines(current => selected ? [...current, row.line] : current.filter(line => line !== row.line));
                                  }} />
                                Select
                              </label>
                              <label className="flex min-w-0 flex-1 items-center gap-2">Backup inbox
                                <select className={emailField + ' min-w-0 flex-1'} aria-label={'Backup inbox for line ' + row.line}
                                  value={overrides[row.line] ?? 'shared'} onChange={event => {
                                    const value = event.target.value;
                                    setOverrides(current => ({ ...current, [row.line]: value === 'shared' ? undefined : value }));
                                    clearBackupIssues([row.line]);
                                  }}>
                                  <option value="shared">Use shared choice ({sharedLabel(sharedLinks[row.line])})</option>
                                  <InboxOptions inboxes={inboxes} selected={overrides[row.line] ?? ''} />
                                </select>
                              </label>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                    <button className={emailButton + ' bg-indigo-600 text-white'} type="button" disabled={!canSaveBulk}
                      onClick={() => void submit(true)}>Add {validRows.length} {validRows.length === 1 ? 'account' : 'accounts'}</button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </fieldset>
      {error && <p role="alert" className={issueText}>{error}</p>}
      {step < 4 && <div className="email-wizard-footer">
        {step > 1 && <button type="button" className={emailButton} disabled={busy} onClick={() => { setError(''); setStep(value => Math.max(1, value - 1) as 1 | 2 | 3 | 4); }}>Back</button>}
        <span />
        <button type="button" className={emailButton + ' bg-indigo-600 text-white'} disabled={busy} onClick={next}>Continue</button>
      </div>}
    </form>
  );
}
