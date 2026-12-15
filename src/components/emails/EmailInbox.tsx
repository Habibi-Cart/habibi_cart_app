import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCheck, Copy, ExternalLink, Inbox as InboxIcon, Link2, Mail, MailOpen, Search, Trash2 } from 'lucide-react';
import type { EmailAccount, EmailMessage } from '../../types/desktop';
import { emailButton, type EmailApi } from './EmailAccountImport';
import { EmailDialog } from './EmailAccountEditor';
import { cleanEmailText, extractVerificationLinks, splitTextWithUrls } from '../../utils/emailText';
import { useEmailScroll } from './useEmailScroll';
import { linkedOrderIds } from '../../utils/order-email';
import { parseReadFlags, updateReadFlags, displayedReadFlag } from '../../utils/email-read-flags';
import { useProfileStore } from '../../store/useProfileStore';
import { useContextMenu, type ContextMenuItem } from '../common/ContextMenu';

const messageDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const messageTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const messageFullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const BODY_CACHE_LIMIT = 50;

function splitSender(from?: string) {
  if (!from) return { name: 'Unknown sender', address: '' };
  const match = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(from);
  return match ? { name: match[1].replace(/^"|"$/g, '') || match[2], address: match[1] ? match[2] : '' }
    : { name: from, address: '' };
}

export function EmailInbox({
  api, account, messages, active, deleteBusy, blockedMessageId, refreshNonce = 0,
  onDelete, onDeleteMany, hasMore, loadingOlder, onLoadOlder, onOpenLinkedOrder
}: {
  api: EmailApi;
  account: EmailAccount;
  messages: EmailMessage[];
  active: boolean;
  deleteBusy: boolean;
  blockedMessageId?: string;
  refreshNonce?: number;
  onDelete: (account: EmailAccount, message: EmailMessage) => Promise<void>;
  onDeleteMany?: (account: EmailAccount, targets: EmailMessage[]) => Promise<void>;
  hasMore?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  onOpenLinkedOrder?: (id: string) => void;
}) {
  const [selectedId, setSelectedId] = useState('');
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [readBusy, setReadBusy] = useState(false);
  const flagKey = 'habibi-inbox-read-flags:' + account.id;
  const [readFlags, setReadFlags] = useState(() => {
    try { return parseReadFlags(JSON.parse(localStorage.getItem(flagKey) || '[]')); }
    catch { return []; }
  });
  const showToast = useProfileStore(s => s.showToast);
  const [findingOrder, setFindingOrder] = useState(false);
  const currentSelection = useRef<string | undefined>(undefined);
  const bodyCacheRef = useRef<Map<string, string>>(new Map());
  const context = useContextMenu('email-inbox-context-menu');

  // Clear LRU cache on explicit inbox refresh
  useEffect(() => {
    bodyCacheRef.current.clear();
  }, [refreshNonce]);

  useEffect(() => () => { currentSelection.current = undefined; }, []);

  const canSyncRemoteRead = Boolean(
    api.setMessagesRead &&
    (account.provider !== 'outlook' || account.deletionAccess === 'ready')
  );
  const readScopeTag = canSyncRemoteRead ? 'syncs mailbox' : 'in app only';
  const trashLabel = account.provider === 'outlook' ? 'Deleted Items' : 'Trash';

  const isRead = useCallback(
    (message: EmailMessage) => displayedReadFlag(readFlags, message.id, message.isRead),
    [readFlags]
  );

  const applyReadState = useCallback(async (targets: EmailMessage[], nextRead: boolean) => {
    if (!targets.length || readBusy) return;
    let nextFlags = readFlags;
    for (const msg of targets) {
      nextFlags = updateReadFlags(nextFlags, msg.id, nextRead);
    }
    setReadFlags(nextFlags);
    let localSaved = true;
    try { localStorage.setItem(flagKey, JSON.stringify(nextFlags)); }
    catch { localSaved = false; }

    if (canSyncRemoteRead && api.setMessagesRead) {
      setReadBusy(true);
      try {
        const res = await api.setMessagesRead({
          id: account.id,
          messageIds: targets.map(m => m.id),
          isRead: nextRead
        });
        if (!res.error && res.value?.synced && res.value.updated.length > 0) {
          const verb = nextRead ? 'read' : 'unread';
          const count = res.value.updated.length;
          const failNote = res.value.failed.length ? ` (${res.value.failed.length} could not sync)` : '';
          showToast(`Marked ${count} ${count === 1 ? 'message' : 'messages'} ${verb} in mailbox.${failNote}`);
          return;
        }
      } catch {
        // Fall through to local-only toast
      } finally {
        setReadBusy(false);
      }
    }
    const verb = nextRead ? 'read' : 'unread';
    const count = targets.length;
    showToast(localSaved
      ? `Marked ${count} ${count === 1 ? 'message' : 'messages'} ${verb} in Habibi Cart only (mailbox unchanged).`
      : `Marked ${count} ${count === 1 ? 'message' : 'messages'} ${verb} for this session only.`);
  }, [account.id, api, canSyncRemoteRead, flagKey, readBusy, readFlags, showToast]);

  async function openLinkedOrder(message: EmailMessage) {
    if (!onOpenLinkedOrder || findingOrder) return;
    setFindingOrder(true);
    try {
      const result = await api.ordersList();
      if (result.error) throw new Error(result.error);
      const ids = linkedOrderIds(result.value?.orders ?? [], account.id, message.id);
      if (currentSelection.current !== message.id) return;
      if (ids.length === 1) onOpenLinkedOrder(ids[0]);
      else showToast(ids.length ? 'Multiple saved orders match this message.' : 'No saved order is linked to this message.');
    } catch {
      showToast('Could not look up the saved order.');
    } finally {
      setFindingOrder(false);
    }
  }

  const [unreadOnly, setUnreadOnly] = useState(false);
  const [category, setCategory] = useState('all');
  const [senderFilter, setSenderFilter] = useState('all');
  const [messageSearch, setMessageSearch] = useState('');

  const categoryOf = (message: EmailMessage) => {
    const text = String(message.subject || '') + ' ' + String(message.preview || '');
    return /\b(track(?:ing)?|out for delivery|shipped|shipment)\b/i.test(text) ? 'tracking'
      : /\b(order|receipt|purchase|delivery|cancel(?:led|ed|lation)?)\b/i.test(text) ? 'orders'
        : /\b(security|sign.in|verification|password|account alert)\b/i.test(text) ? 'security' : 'other';
  };

  const searchNeedle = messageSearch.trim().toLowerCase();
  const filtered = messages.filter(m => {
    if (unreadOnly && isRead(m)) return false;
    if (category !== 'all' && categoryOf(m) !== category && !(category === 'orders' && categoryOf(m) === 'tracking')) return false;
    if (senderFilter !== 'all' && splitSender(m.from).name !== senderFilter) return false;
    if (searchNeedle) {
      const cached = bodyCacheRef.current.get(m.id) ?? '';
      const haystack = `${m.subject ?? ''} ${m.from ?? ''} ${m.preview ?? ''} ${cached}`.toLowerCase();
      if (!haystack.includes(searchNeedle)) return false;
    }
    return true;
  });
  const filteredIds = new Set(filtered.map(m => m.id));
  const senders = [...new Set(messages.map(m => splitSender(m.from).name))].sort();
  const unreadInView = filtered.filter(m => !isRead(m));

  useEffect(() => {
    if (senderFilter !== 'all' && !messages.some(message => splitSender(message.from).name === senderFilter)) {
      setSenderFilter('all');
    }
  }, [messages, senderFilter]);

  // Prune checked IDs that are no longer visible in the filtered list
  const checkedMessages = filtered.filter(m => checkedIds.includes(m.id));
  useEffect(() => {
    if (checkedIds.length !== checkedMessages.length) {
      setCheckedIds(checkedMessages.map(m => m.id));
    }
  }, [checkedIds.length, checkedMessages]);

  const [opened, setOpened] = useState<{ id: string; text?: string; error?: string }>();
  const [confirmTargets, setConfirmTargets] = useState<EmailMessage[] | null>(null);
  const [originalId, setOriginalId] = useState('');
  const [copiedUrl, setCopiedUrl] = useState('');
  const [retries, setRetries] = useState(0);
  const selected = filtered.find(message => message.id === selectedId) ?? filtered[0];
  const messageId = selected?.id;
  currentSelection.current = active ? messageId : undefined;

  const cachedBody = messageId ? bodyCacheRef.current.get(messageId) : undefined;
  const detail = opened?.id === messageId
    ? opened
    : cachedBody !== undefined && messageId
      ? { id: messageId, text: cachedBody }
      : undefined;

  const body = useMemo(() => cleanEmailText(detail?.text ?? ''), [detail?.text]);
  const verificationLinks = useMemo(
    () => extractVerificationLinks(detail?.text ?? '', { subject: selected?.subject, from: selected?.from }),
    [detail?.text, selected?.subject, selected?.from]
  );
  const originalParts = useMemo(
    () => (detail?.text ? splitTextWithUrls(detail.text) : []),
    [detail?.text]
  );

  async function openExternalLink(url: string) {
    try {
      if (api.openExternalUrl) {
        const res = await api.openExternalUrl({ url });
        if (res.error) showToast(res.error);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch {
      showToast('Could not open that link in your browser.');
    }
  }

  async function copyExternalLink(url: string) {
    try {
      await navigator.clipboard?.writeText(url);
      setCopiedUrl(url);
      showToast('Copied verification link to clipboard.');
      setTimeout(() => setCopiedUrl(curr => (curr === url ? '' : curr)), 1800);
    } catch {
      showToast('Could not copy link to clipboard.');
    }
  }

  const messageRows = useMemo(() => {
    const today = new Date().toDateString();
    return messages.map(message => {
      const timestamp = message.receivedAt ? new Date(message.receivedAt) : undefined;
      const date = timestamp && Number.isFinite(timestamp.valueOf()) ? timestamp : undefined;
      return {
        message,
        sender: splitSender(message.from),
        preview: cleanEmailText(message.preview ?? '').replace(/\s+/g, ' '),
        shortDate: date ? (date.toDateString() === today ? messageTime : messageDay).format(date) : '',
        fullDate: date ? messageFullTime.format(date) : ''
      };
    });
  }, [messages]);
  const activeRow = messageRows.find(row => row.message.id === messageId);
  const listScroll = useEmailScroll('inbox:' + account.id, active, !!messages.length);
  const readAccountId = account.id;
  const loaded = !!detail;

  useEffect(() => {
    if (!active || !messageId || loaded) return;
    let current = true;
    void api.readMessage({ id: readAccountId, messageId }).then(result => {
      if (!current) return;
      if (result.value !== undefined && !result.error) {
        const cache = bodyCacheRef.current;
        if (cache.has(messageId)) cache.delete(messageId);
        cache.set(messageId, result.value);
        while (cache.size > BODY_CACHE_LIMIT) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
          else break;
        }
      }
      setOpened({ id: messageId, text: result.value, error: result.error });
    }).catch(() => {
      if (current) setOpened({ id: messageId, error: 'Could not read this message.' });
    });
    return () => { current = false; };
  }, [api, active, readAccountId, messageId, loaded, retries]);

  const showOriginal = !!messageId && originalId === messageId;
  const canShowOriginal = detail?.text !== undefined && body !== detail.text;

  function openRowContextMenu(event: React.MouseEvent, target: EmailMessage) {
    const targets = checkedIds.includes(target.id) && checkedMessages.length > 1 ? checkedMessages : [target];
    const plural = targets.length > 1;
    const anyUnread = targets.some(m => !isRead(m));
    const anyRead = targets.some(m => isRead(m));
    const items: ContextMenuItem[] = [
      { heading: plural ? `${targets.length} selected messages` : (target.subject || '(No subject)') },
      ...(!plural ? [{
        label: 'Open message',
        icon: MailOpen,
        onSelect: () => { setSelectedId(target.id); setOriginalId(''); }
      }] : []),
      ...(anyUnread ? [{
        label: (plural ? `Mark ${targets.length} read` : 'Mark read') + ` (${readScopeTag})`,
        icon: MailOpen,
        disabled: readBusy,
        onSelect: () => void applyReadState(targets, true)
      }] : []),
      ...(anyRead ? [{
        label: (plural ? `Mark ${targets.length} unread` : 'Mark unread') + ` (${readScopeTag})`,
        icon: Mail,
        disabled: readBusy,
        onSelect: () => void applyReadState(targets, false)
      }] : []),
      { divider: true },
      {
        label: plural ? `Delete ${targets.length} messages (move to ${trashLabel})` : `Delete message (move to ${trashLabel})`,
        icon: Trash2,
        danger: true,
        disabled: deleteBusy || targets.some(m => m.id === blockedMessageId),
        onSelect: () => setConfirmTargets(targets)
      }
    ];
    context.open(event, items);
  }

  function executeDelete(targets: EmailMessage[]) {
    if (!targets.length) return;
    setCheckedIds(curr => curr.filter(id => !targets.some(t => t.id === id)));
    if (targets.length === 1) {
      void onDelete(account, targets[0]);
    } else if (onDeleteMany) {
      void onDeleteMany(account, targets);
    } else {
      void (async () => {
        for (const msg of targets) await onDelete(account, msg);
      })();
    }
  }

  const allChecked = filtered.length > 0 && checkedMessages.length === filtered.length;
  const someChecked = checkedMessages.length > 0 && checkedMessages.length < filtered.length;

  return (
    <div className="email-reader-layout">
      <section className="email-panel email-message-panel" aria-label="Messages">
        <div className="email-panel-heading">
          <div className="flex items-center gap-2 min-w-0">
            {!!filtered.length && (
              <input
                type="checkbox"
                className="email-msg-check"
                aria-label="Select all messages in this view"
                checked={allChecked}
                ref={el => { if (el) el.indeterminate = someChecked; }}
                onChange={event => setCheckedIds(event.target.checked ? filtered.map(m => m.id) : [])}
              />
            )}
            <div className="min-w-0">
              <h2>Messages</h2>
              <p className="email-muted">
                {filtered.length !== messages.length ? filtered.length.toLocaleString() + ' of ' : ''}
                {messages.length.toLocaleString()} {messages.length === 1 ? 'message' : 'messages'}
                {unreadInView.length > 0 ? ` · ${unreadInView.length} unread` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-none">
            {unreadInView.length > 0 && (
              <button
                type="button"
                className="email-quiet"
                disabled={readBusy}
                title={canSyncRemoteRead ? 'Marks all messages in this view read in your mailbox' : 'Marks all messages in this view read in Habibi Cart only'}
                onClick={() => void applyReadState(unreadInView, true)}
              >
                <CheckCheck size={14} aria-hidden="true" />
                <span>Mark all read</span>
              </button>
            )}
            <button type="button" className="email-quiet" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(v => !v)}>
              <Mail size={14} aria-hidden="true" />
              {unreadOnly ? 'Unread only' : 'All'}
            </button>
          </div>
        </div>
        <div className="email-message-search-wrap">
          <label className="email-search">
            <Search size={14} aria-hidden="true" />
            <input
              className="email-field"
              type="search"
              aria-label="Search messages"
              placeholder="Search subject, sender, or text…"
              value={messageSearch}
              onChange={event => setMessageSearch(event.target.value)}
            />
          </label>
        </div>
        <div className="email-message-filters">
          <select className="email-field" aria-label="Message category" value={category} onChange={event => setCategory(event.target.value)}>
            <option value="all">All categories</option>
            <option value="orders">Orders &amp; shipping</option>
            <option value="tracking">Tracking numbers</option>
            <option value="security">Account security</option>
            <option value="other">Other</option>
          </select>
          <select className="email-field" aria-label="Sender" value={senderFilter} onChange={event => setSenderFilter(event.target.value)}>
            <option value="all">All senders</option>
            {senders.map(sender => <option key={sender}>{sender}</option>)}
          </select>
        </div>
        {checkedMessages.length > 0 && (
          <div className="email-message-bulk-bar" role="region" aria-label="Selected message actions">
            <span className="email-selection-count">{checkedMessages.length} selected</span>
            <div className="email-message-bulk-buttons">
              <button
                type="button"
                className="email-quiet"
                disabled={readBusy}
                title={canSyncRemoteRead ? 'Syncs read status to your mailbox' : 'Updates read status in Habibi Cart only'}
                onClick={() => void applyReadState(checkedMessages, true)}
              >
                <MailOpen size={13} aria-hidden="true" />
                <span>Mark read</span>
              </button>
              <button
                type="button"
                className="email-quiet"
                disabled={readBusy}
                title={canSyncRemoteRead ? 'Syncs unread status to your mailbox' : 'Updates unread status in Habibi Cart only'}
                onClick={() => void applyReadState(checkedMessages, false)}
              >
                <Mail size={13} aria-hidden="true" />
                <span>Mark unread</span>
              </button>
              <button
                type="button"
                className="email-quiet email-error"
                disabled={deleteBusy || checkedMessages.some(m => m.id === blockedMessageId)}
                title={`Moves selected messages to ${trashLabel} in your mailbox`}
                onClick={() => setConfirmTargets(checkedMessages)}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Delete</span>
              </button>
            </div>
            <p className="email-bulk-scope-note">
              Read/unread: {canSyncRemoteRead ? 'syncs to mailbox' : 'in app only'} · Delete: moves to {trashLabel} in mailbox
            </p>
          </div>
        )}
        <div {...listScroll} className="email-message-list-body">
          {!filtered.length && (
            <div className="email-empty">
              <InboxIcon size={25} aria-hidden="true" />
              <p>{messages.length ? 'No messages match these filters.' : 'This inbox is empty.'}</p>
            </div>
          )}
          {!!filtered.length && (
            <ul className="email-messages" aria-label="Inbox messages">
              {messageRows.filter(row => filteredIds.has(row.message.id)).map(({ message, sender, preview, shortDate, fullDate }) => {
                const subject = message.subject || '(No subject)';
                const unread = !isRead(message);
                const rowChecked = checkedIds.includes(message.id);
                return (
                  <li
                    key={message.id}
                    className="email-message-item"
                    data-unread={unread}
                    data-current={message.id === messageId}
                    data-checked={rowChecked}
                    onContextMenu={event => openRowContextMenu(event, message)}
                  >
                    <input
                      type="checkbox"
                      className="email-msg-check"
                      aria-label={`Select message ${subject}`}
                      checked={rowChecked}
                      onChange={event => {
                        const on = event.target.checked;
                        setCheckedIds(curr => on ? [...curr, message.id] : curr.filter(id => id !== message.id));
                      }}
                    />
                    <button
                      className="email-message"
                      type="button"
                      aria-pressed={message.id === messageId}
                      data-unread={unread}
                      onClick={() => { setSelectedId(message.id); setOriginalId(''); }}
                    >
                      <span className="email-message-meta">
                        <span className="email-sender" title={sender.address || sender.name}>{sender.name}</span>
                        {shortDate && <time title={fullDate} dateTime={message.receivedAt}>{shortDate}</time>}
                      </span>
                      <span className="email-subject" title={subject}>{subject}</span>
                      {preview && <span className="email-preview" title={preview}>{preview}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {hasMore && (
          <div className="email-older">
            <button type="button" className="email-quiet" disabled={loadingOlder || deleteBusy} onClick={onLoadOlder}>
              {loadingOlder ? 'Loading older messages…' : 'Load older messages'}
            </button>
          </div>
        )}
      </section>
      <section className="email-panel" aria-label="Message reader">
        <div className="email-panel-heading email-reader-toolbar">
          <span className="email-muted">Message</span>
          <div className="email-actions">
            {canShowOriginal && (
              <button
                type="button"
                className="email-quiet"
                aria-pressed={showOriginal}
                onClick={() => setOriginalId(showOriginal ? '' : messageId ?? '')}
              >
                {showOriginal ? 'Show clean text' : 'Show original text'}
              </button>
            )}
            {selected && (
              <button
                type="button"
                className="email-quiet"
                disabled={readBusy}
                title={canSyncRemoteRead ? 'Updates read status in your mailbox and Habibi Cart' : 'Changes read status in Habibi Cart only'}
                onClick={() => void applyReadState([selected], !isRead(selected))}
              >
                {isRead(selected) ? 'Mark unread' : 'Mark read'} <span className="email-muted ml-1">({canSyncRemoteRead ? 'mailbox' : 'in app'})</span>
              </button>
            )}
            {selected && onOpenLinkedOrder && ['orders', 'tracking'].includes(categoryOf(selected)) && (
              <button type="button" className="email-control" disabled={findingOrder} onClick={() => void openLinkedOrder(selected)}>
                {findingOrder ? 'Finding order…' : 'Go to order'}
                <ExternalLink size={13} />
              </button>
            )}
            {selected && (
              <button
                className="email-control email-icon-control email-error"
                type="button"
                aria-label="Delete message"
                title={`Delete message (moves to ${trashLabel} in mailbox)`}
                disabled={!detail || deleteBusy || blockedMessageId === selected.id}
                onClick={() => setConfirmTargets([selected])}
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {activeRow ? (
          <div className="email-reader-body" key={messageId}>
            <h2 className="email-reader-subject">{activeRow.message.subject || '(No subject)'}</h2>
            <div className="email-reader-from">
              <span className="email-avatar email-sender-avatar" aria-hidden="true">{activeRow.sender.name.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong>{activeRow.sender.name}</strong>
                {activeRow.sender.address && <p className="email-muted">{activeRow.sender.address}</p>}
              </div>
              {activeRow.fullDate && <time dateTime={activeRow.message.receivedAt}>{activeRow.fullDate}</time>}
            </div>
            {!!activeRow.message.to?.length && <p className="email-muted email-reader-to">To {activeRow.message.to.join(', ')}</p>}
            {detail?.error ? (
              <div className="email-message-body">
                <p role="alert" className="email-error">{detail.error}</p>
                <button
                  type="button"
                  className="email-control"
                  onClick={() => {
                    if (messageId) bodyCacheRef.current.delete(messageId);
                    setOpened(undefined);
                    setRetries(value => value + 1);
                  }}
                >
                  Retry
                </button>
              </div>
            ) : detail?.text === undefined ? (
              <p className="email-message-body" role="status">Reading message…</p>
            ) : (
              <>
                {!showOriginal && verificationLinks.length > 0 && (
                  <div className="email-verify-links" role="region" aria-label="Verification links">
                    <div className="email-verify-links-title">
                      <Link2 size={14} aria-hidden="true" />
                      <span>{verificationLinks.length === 1 ? 'Verification link' : 'Verification links'}</span>
                    </div>
                    <div className="email-verify-links-list">
                      {verificationLinks.map(link => (
                        <div key={link.url} className="email-verify-link-row">
                          <a
                            href={link.url}
                            className="email-verify-link-anchor"
                            title={link.url}
                            onClick={event => {
                              event.preventDefault();
                              void openExternalLink(link.url);
                            }}
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            <span>{link.label}</span>
                          </a>
                          <button
                            type="button"
                            className="email-control email-control-sm"
                            title="Copy verification link"
                            onClick={() => void copyExternalLink(link.url)}
                          >
                            {copiedUrl === link.url ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                            <span>{copiedUrl === link.url ? 'Copied' : 'Copy link'}</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {showOriginal ? (
                  <pre className="email-message-body email-original-text">
                    {originalParts.map((part, idx) =>
                      part.url ? (
                        <a
                          key={idx}
                          href={part.url}
                          className="email-inline-link"
                          onClick={event => {
                            event.preventDefault();
                            void openExternalLink(part.url!);
                          }}
                        >
                          {part.text}
                        </a>
                      ) : (
                        <span key={idx}>{part.text}</span>
                      )
                    )}
                  </pre>
                ) : (
                  <p className="email-message-body email-message-text">
                    {body || (detail.text ? 'No clean text is available. Show original text to read this message.' : 'No text content available.')}
                  </p>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="email-empty"><p>Select a message to read it here.</p></div>
        )}
      </section>
      {context.menu}
      {confirmTargets && confirmTargets.length > 0 && (
        <EmailDialog
          title={confirmTargets.length === 1 ? 'Delete message' : `Delete ${confirmTargets.length} messages`}
          onClose={() => setConfirmTargets(null)}
        >
          <div className="space-y-3 text-sm">
            <p>
              {confirmTargets.length === 1
                ? `Move this message from the inbox to ${account.provider === 'outlook' ? 'Deleted Items' : 'the provider’s Trash folder'} in your remote mailbox?`
                : `Move ${confirmTargets.length} selected messages from the inbox to ${account.provider === 'outlook' ? 'Deleted Items' : 'the provider’s Trash folder'} in your remote mailbox?`}
            </p>
            {confirmTargets.length === 1 ? (
              <dl className="space-y-2">
                <div><dt className="font-semibold">Mailbox</dt><dd className="break-all">{account.email}</dd></div>
                <div><dt className="font-semibold">Message</dt><dd className="break-words">{confirmTargets[0].subject || '(No subject)'}</dd></div>
                <div><dt className="font-semibold">From</dt><dd className="break-all">{confirmTargets[0].from || 'Unknown sender'}</dd></div>
                {confirmTargets[0].receivedAt && (
                  <div><dt className="font-semibold">Received</dt><dd>{new Date(confirmTargets[0].receivedAt).toLocaleString()}</dd></div>
                )}
              </dl>
            ) : (
              <div className="space-y-1.5">
                <p className="text-xs text-slate-500 dark:text-slate-400">Mailbox: <strong className="break-all">{account.email}</strong></p>
                <ul className="max-h-40 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {confirmTargets.slice(0, 20).map(item => (
                    <li key={item.id} className="px-2.5 py-1.5 truncate">{item.subject || '(No subject)'} — {splitSender(item.from).name}</li>
                  ))}
                  {confirmTargets.length > 20 && (
                    <li className="px-2.5 py-1.5 text-slate-500">+{confirmTargets.length - 20} more messages</li>
                  )}
                </ul>
              </div>
            )}
            {account.provider === 'outlook' && (
              <p>
                {account.deletionAccess === 'ready'
                  ? 'Deletion access is enabled. Habibi Cart renews it automatically.'
                  : 'Microsoft requires permission to read and change mail. Outlook setup also enables the one-time test email. Habibi Cart uses your saved login and backup inbox to finish its standard permission request automatically. Extra account verification opens for you when needed. Access is saved and this message moves after setup.'}
                {account.deletionAccess !== 'ready' && !account.testEmail && account.backupEmail && (
                  <> The setup sends one email to {account.backupEmail}, with subject “Habibi Cart test email” and body “This is a test message from Habibi Cart.”</>
                )}
                {' '}You can decline and keep reading your inbox.
              </p>
            )}
            {account.provider !== 'outlook' && <p>The provider must support a safe move and identify its Trash folder.</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={emailButton} onClick={() => setConfirmTargets(null)} autoFocus>Cancel</button>
              <button
                type="button"
                className={emailButton}
                disabled={deleteBusy}
                onClick={() => {
                  const targets = confirmTargets;
                  setConfirmTargets(null);
                  executeDelete(targets);
                }}
              >
                Move {confirmTargets.length > 1 ? `${confirmTargets.length} ` : ''}to {trashLabel}
              </button>
            </div>
          </div>
        </EmailDialog>
      )}
    </div>
  );
}
