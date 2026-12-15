import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Copy, Eye, EyeOff, Inbox, Pencil, Send } from 'lucide-react';
import type { EmailAccount } from '../../types/desktop';
import { emailDomain, type EmailAccountStatus } from '../../utils/emailView';
import { useProfileStore } from '../../store/useProfileStore';
import { providerNames, type EmailApi } from './EmailAccountImport';

export function EmailAccountDetails({ api, account, backupInbox, browserConnection, canEdit, onOpen, onEdit, onSendTest, sendTestBusy, children, status, lastSynced }: {
  api: EmailApi;
  account: EmailAccount;
  backupInbox?: string;
  browserConnection?: string;
  canEdit: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onSendTest?: () => void;
  sendTestBusy?: boolean;
  children?: ReactNode;
  status?: EmailAccountStatus;
  lastSynced?: number;
}) {
  const [revealing, setRevealing] = useState(false);
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const showToast = useProfileStore(state => state.showToast);
  const outlook = account.provider === 'outlook';
  const savedPassword = outlook ? account.hasLoginPassword : account.hasAppPassword;
  const domain = emailDomain(account.email);

  useEffect(() => {
    setRevealedPassword(null);
    setCopied(false);
    setError('');
  }, [account.id]);

  async function togglePassword() {
    if (revealedPassword !== null) {
      setRevealedPassword(null);
      setCopied(false);
      setError('');
      return;
    }
    if (revealing) return;
    setRevealing(true);
    setError('');
    try {
      if (api.getSavedPassword) {
        const result = await api.getSavedPassword({ id: account.id });
        if (result.error !== undefined) setError(result.error);
        else setRevealedPassword(result.value);
      } else if (api.showSavedPassword) {
        const result = await api.showSavedPassword({ id: account.id });
        if (result.error) setError(result.error);
      }
    } catch {
      setError('Could not load the saved password. Try again.');
    } finally {
      setRevealing(false);
    }
  }

  async function copyRevealedPassword() {
    if (!revealedPassword) return;
    try {
      await navigator.clipboard?.writeText(revealedPassword);
      setCopied(true);
      showToast('Copied password to clipboard.');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy the password to clipboard.');
    }
  }

  return <div className="email-pane-body email-account-details">
    <div className="email-detail-identity">
      <span className="email-avatar" aria-hidden="true">{account.email.slice(0, 2).toUpperCase()}</span>
      <div><strong className="select-text">{account.email}</strong>{status&&<p className="email-detail-status"><span className="email-badge" data-tone={status==='Connected'?'positive':status==='Pending'?'neutral':'warning'}>{status==='Pending'?'Not connected':status}</span></p>}</div>
    </div>
    <dl className="email-detail-facts">
      {domain && <div><dt>Domain</dt><dd>@{domain}</dd></div>}
      <div><dt>Provider</dt><dd>{providerNames[account.provider]}</dd></div>
      <div><dt>Last synchronized</dt><dd>{lastSynced?new Date(lastSynced).toLocaleString():'Never synced'}</dd></div>
      <div><dt>Sign-in</dt><dd>{outlook ? 'Microsoft sign-in' : account.provider === 'custom' ? 'IMAP password' : 'App password'}</dd></div>
      {outlook && <>
        <div><dt>Backup email</dt><dd>{account.backupEmail || 'Not added'}</dd></div>
        <div><dt>Backup inbox</dt><dd>{backupInbox ?? 'Not linked'}</dd></div>
        {browserConnection && <div><dt>Browser connection</dt><dd>{browserConnection}</dd></div>}
      </>}
      {!outlook && account.server && <>
        <div><dt>IMAP server</dt><dd>{account.server.host}</dd></div>
        <div><dt>Port and security</dt><dd>{account.server.port} · {account.server.security.toUpperCase()}</dd></div>
      </>}
    </dl>
    <div className="email-saved-password">
      <div className="min-w-0 flex-1">
        <div className="email-muted">{outlook ? 'Saved password' : account.provider === 'custom' ? 'Saved IMAP password' : 'Saved app password'}</div>
        {savedPassword ? (
          revealedPassword !== null ? (
            <code
              className="email-password-value"
              onClick={event => {
                const selection = window.getSelection();
                const range = document.createRange();
                range.selectNodeContents(event.currentTarget);
                selection?.removeAllRanges();
                selection?.addRange(range);
              }}
              title="Click to highlight password"
            >
              {revealedPassword}
            </code>
          ) : (
            <><span className="email-password-mask" aria-hidden="true">••••••••••••</span><span className="sr-only">Saved</span></>
          )
        ) : (
          <span>Not saved</span>
        )}
      </div>
      {savedPassword && (api.getSavedPassword || api.showSavedPassword) && (
        <div className="flex items-center gap-1 flex-none">
          {revealedPassword !== null && (
            <button
              type="button"
              className="email-control email-icon-control"
              aria-label="Copy saved password"
              title="Copy saved password"
              onClick={() => void copyRevealedPassword()}
            >
              {copied ? <Check size={15} className="text-emerald-500" aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            </button>
          )}
          <button
            type="button"
            className="email-control email-icon-control"
            aria-label={revealedPassword !== null ? 'Hide saved password' : 'Show saved password'}
            title={revealedPassword !== null ? 'Hide saved password' : 'Show saved password'}
            disabled={revealing}
            onClick={() => void togglePassword()}
          >
            {revealedPassword !== null ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
          </button>
        </div>
      )}
    </div>
    {error && <p role="alert" className="email-error">{error}</p>}
    <div className="email-actions">
      {account.connected && <button type="button" className="email-control email-open-inbox" onClick={onOpen}><Inbox size={15} aria-hidden="true"/>Open inbox<ArrowRight size={14} aria-hidden="true"/></button>}
      {account.connected && outlook && onSendTest && (
        <button
          type="button"
          className="email-control"
          disabled={!canEdit || sendTestBusy}
          title={account.backupEmail ? `Preview destination (${account.backupEmail}) and send a test email` : 'Add a backup email to send a test email'}
          onClick={onSendTest}
        >
          <Send size={14} aria-hidden="true"/>{sendTestBusy ? 'Sending…' : 'Send test again'}
        </button>
      )}
      <button type="button" className="email-control email-icon-control" disabled={!canEdit} aria-label="Edit account" title="Edit account"
        onClick={onEdit}><Pencil size={15} aria-hidden="true"/></button>
    </div>
    {children}
  </div>;
}
