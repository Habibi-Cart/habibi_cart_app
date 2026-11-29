import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Inbox as InboxIcon, Link2, Mail, Trash2, ExternalLink } from 'lucide-react';
import type { EmailAccount, EmailMessage } from '../../types/desktop';
import { emailButton, type EmailApi } from './EmailAccountImport';
import { EmailDialog } from './EmailAccountEditor';
import { cleanEmailText, extractVerificationLinks, splitTextWithUrls } from '../../utils/emailText';
import { useEmailScroll } from './useEmailScroll';
import { linkedOrderIds } from '../../utils/order-email';
import { parseReadFlags, updateReadFlags, displayedReadFlag } from '../../utils/email-read-flags';
import { useProfileStore } from '../../store/useProfileStore';

const messageDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const messageTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const messageFullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function splitSender(from?: string) {
  if (!from) return { name: 'Unknown sender', address: '' };
  const match = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(from);
  return match ? { name: match[1].replace(/^"|"$/g, '') || match[2], address: match[1] ? match[2] : '' }
    : { name: from, address: '' };
}

export function EmailInbox({ api, account, messages, active, deleteBusy, blockedMessageId, onDelete, hasMore, loadingOlder, onLoadOlder, onOpenLinkedOrder }: {
  api: EmailApi; account: EmailAccount; messages: EmailMessage[];
  active: boolean;
  deleteBusy: boolean; blockedMessageId?: string; onDelete: (account: EmailAccount, message: EmailMessage) => Promise<void>;
  hasMore?: boolean; loadingOlder?: boolean; onLoadOlder?: () => void; onOpenLinkedOrder?: (id:string)=>void;
}) {
  const [selectedId, setSelectedId] = useState('');
  const flagKey='habibi-inbox-read-flags:'+account.id;
  const [readFlags,setReadFlags]=useState(()=>{try{return parseReadFlags(JSON.parse(localStorage.getItem(flagKey)||'[]'));}catch{return [];}});
  const showToast=useProfileStore(s=>s.showToast);
  const [findingOrder,setFindingOrder]=useState(false);
  const currentSelection=useRef<string|undefined>(undefined);
  useEffect(()=>()=>{currentSelection.current=undefined;},[]);
  const isRead=(message:EmailMessage)=>displayedReadFlag(readFlags,message.id,message.isRead);
  const setRead=(message:EmailMessage)=>{const next=updateReadFlags(readFlags,message.id,!isRead(message));setReadFlags(next);try{localStorage.setItem(flagKey,JSON.stringify(next));}catch{showToast('Read status changed for this session only.');}};
  async function openLinkedOrder(message:EmailMessage){if(!onOpenLinkedOrder||findingOrder)return;setFindingOrder(true);try{const result=await api.ordersList();if(result.error)throw new Error(result.error);const ids=linkedOrderIds(result.value?.orders??[],account.id,message.id);if(currentSelection.current!==message.id)return;if(ids.length===1)onOpenLinkedOrder(ids[0]);else showToast(ids.length?'Multiple saved orders match this message.':'No saved order is linked to this message.');}catch{showToast('Could not look up the saved order.');}finally{setFindingOrder(false);}}

  const [unreadOnly,setUnreadOnly]=useState(false),[category,setCategory]=useState('all'),[senderFilter,setSenderFilter]=useState('all');
  const categoryOf=(message:EmailMessage)=>{const text=String(message.subject||'')+' '+String(message.preview||'');return /\b(track(?:ing)?|out for delivery|shipped|shipment)\b/i.test(text)?'tracking':/\b(order|receipt|purchase|delivery|cancel(?:led|ed|lation)?)\b/i.test(text)?'orders':/\b(security|sign.in|verification|password|account alert)\b/i.test(text)?'security':'other';};
  const filtered=messages.filter(m=>(!unreadOnly||!isRead(m))&&(category==='all'||categoryOf(m)===category||category==='orders'&&categoryOf(m)==='tracking')&&(senderFilter==='all'||splitSender(m.from).name===senderFilter));
  const filteredIds=new Set(filtered.map(m=>m.id));
  const senders=[...new Set(messages.map(m=>splitSender(m.from).name))].sort();
  useEffect(()=>{
    if(senderFilter!=='all'&&!messages.some(message=>splitSender(message.from).name===senderFilter))setSenderFilter('all');
  },[messages,senderFilter]);
  const [opened, setOpened] = useState<{ id: string; text?: string; error?: string }>();
  const [confirm, setConfirm] = useState<EmailMessage | null>(null);
  const [originalId, setOriginalId] = useState('');
  const [copiedUrl, setCopiedUrl] = useState('');
  const [retries, setRetries] = useState(0);
  const selected = filtered.find(message => message.id === selectedId) ?? filtered[0];
  const messageId = selected?.id;
  currentSelection.current=active?messageId:undefined;
  const detail = opened?.id === messageId ? opened : undefined;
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
      if (current) setOpened({ id: messageId, text: result.value, error: result.error });
    }).catch(() => {
      if (current) setOpened({ id: messageId, error: 'Could not read this message.' });
    });
    return () => { current = false; };
  }, [api, active, readAccountId, messageId, loaded, retries]);

  const showOriginal = !!messageId && originalId === messageId;
  const canShowOriginal = detail?.text !== undefined && body !== detail.text;

  return (
    <div className="email-reader-layout">
      <section className="email-panel email-message-panel" aria-label="Messages">
        <div className="email-panel-heading">
          <div><h2>Messages</h2><p className="email-muted">{filtered.length!==messages.length ? filtered.length.toLocaleString() + ' of ' : ''}{messages.length.toLocaleString()} {messages.length === 1 ? 'message' : 'messages'}</p></div>
          <button type="button" className="email-quiet" aria-pressed={unreadOnly} onClick={()=>setUnreadOnly(v=>!v)}><Mail size={14}/>{unreadOnly?'Unread only':'All messages'}</button>
        </div>
        <div className="email-message-filters"><select className="email-field" aria-label="Message category" value={category} onChange={event=>setCategory(event.target.value)}><option value="all">All categories</option><option value="orders">Orders &amp; shipping</option><option value="tracking">Tracking numbers</option><option value="security">Account security</option><option value="other">Other</option></select><select className="email-field" aria-label="Sender" value={senderFilter} onChange={event=>setSenderFilter(event.target.value)}><option value="all">All senders</option>{senders.map(sender=><option key={sender}>{sender}</option>)}</select></div>
        <div {...listScroll} className="email-message-list-body">
          {!filtered.length && <div className="email-empty"><InboxIcon size={25} aria-hidden="true"/><p>{messages.length?'No messages match these filters.':'This inbox is empty.'}</p></div>}
          {!!filtered.length && <ul className="email-messages" aria-label="Inbox messages">
            {messageRows.filter(row=>filteredIds.has(row.message.id)).map(({ message, sender, preview, shortDate, fullDate }) => {
              const subject = message.subject || '(No subject)';
              return (
                <li key={message.id}>
                  <button className="email-message" type="button" aria-pressed={message.id === messageId}
                    data-unread={!isRead(message)} onClick={() => { setSelectedId(message.id); setOriginalId(''); }}>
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
          </ul>}
        </div>
        {hasMore && <div className="email-older"><button type="button" className="email-quiet" disabled={loadingOlder || deleteBusy}
          onClick={onLoadOlder}>{loadingOlder ? 'Loading older messages…' : 'Load older messages'}</button></div>}
      </section>
      <section className="email-panel" aria-label="Message reader">
        <div className="email-panel-heading email-reader-toolbar">
          <span className="email-muted">Message</span>
          <div className="email-actions">
            {canShowOriginal && <button type="button" className="email-quiet" aria-pressed={showOriginal}
              onClick={() => setOriginalId(showOriginal ? '' : messageId ?? '')}>{showOriginal ? 'Show clean text' : 'Show original text'}</button>}
            {selected && <button type="button" className="email-quiet" title="Changes read status in Habibi Cart only" onClick={()=>setRead(selected)}>{isRead(selected)?'Mark unread':'Mark read'} <span className="email-muted ml-1">(in app)</span></button>}
            {selected && onOpenLinkedOrder && ['orders','tracking'].includes(categoryOf(selected)) && <button type="button" className="email-control" disabled={findingOrder} onClick={()=>void openLinkedOrder(selected)}>{findingOrder?'Finding order…':'Go to order'}<ExternalLink size={13}/></button>}
            {selected && <button className="email-control email-icon-control email-error" type="button"
              aria-label="Delete message" title="Delete message" disabled={!detail || deleteBusy || blockedMessageId === selected.id}
              onClick={() => setConfirm(selected)}><Trash2 size={15} aria-hidden="true"/></button>}
          </div>
        </div>
        {activeRow ? <div className="email-reader-body" key={messageId}>
          <h2 className="email-reader-subject">{activeRow.message.subject || '(No subject)'}</h2>
          <div className="email-reader-from">
            <span className="email-avatar email-sender-avatar" aria-hidden="true">{activeRow.sender.name.slice(0, 1).toUpperCase()}</span>
            <div><strong>{activeRow.sender.name}</strong>{activeRow.sender.address && <p className="email-muted">{activeRow.sender.address}</p>}</div>
            {activeRow.fullDate && <time dateTime={activeRow.message.receivedAt}>{activeRow.fullDate}</time>}
          </div>
          {!!activeRow.message.to?.length && <p className="email-muted email-reader-to">To {activeRow.message.to.join(', ')}</p>}
          {detail?.error ? <div className="email-message-body">
            <p role="alert" className="email-error">{detail.error}</p>
            <button type="button" className="email-control" onClick={() => { setOpened(undefined); setRetries(value => value + 1); }}>Retry</button>
          </div> : detail?.text === undefined ? <p className="email-message-body" role="status">Reading message…</p>
            : <>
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
                <p className="email-message-body email-message-text">{body ||
                  (detail.text ? 'No clean text is available. Show original text to read this message.' : 'No text content available.')}</p>
              )}
            </>}
        </div> : <div className="email-empty"><p>Select a message to read it here.</p></div>}
      </section>
      {confirm && (
        <EmailDialog title="Delete message" onClose={() => setConfirm(null)}>
          <div className="space-y-3 text-sm">
            <p>Move this message from the inbox to {account.provider === 'outlook' ? 'Deleted Items' : 'the provider’s Trash folder'}?</p>
            <dl className="space-y-2">
              <div><dt className="font-semibold">Mailbox</dt><dd className="break-all">{account.email}</dd></div>
              <div><dt className="font-semibold">Message</dt><dd className="break-words">{confirm.subject || '(No subject)'}</dd></div>
              <div><dt className="font-semibold">From</dt><dd className="break-all">{confirm.from || 'Unknown sender'}</dd></div>
              {confirm.receivedAt && <div><dt className="font-semibold">Received</dt><dd>{new Date(confirm.receivedAt).toLocaleString()}</dd></div>}
            </dl>
            {account.provider === 'outlook' && <p>
              {account.deletionAccess === 'ready' ? 'Deletion access is enabled. Habibi Cart renews it automatically.'
                : 'Microsoft requires permission to read and change mail. Outlook setup also enables the one-time test email. On Windows, Habibi Cart uses your saved login and backup inbox to finish its standard permission request automatically. Extra account verification opens for you when needed. Access is saved and this message moves after setup.'}
              {account.deletionAccess !== 'ready' && !account.testEmail && account.backupEmail && <>
                {' '}The setup sends one email to {account.backupEmail}, with subject “Habibi Cart test email” and body “This is a test message from Habibi Cart.”
              </>}
              {' '}You can decline and keep reading your inbox.
            </p>}
            {account.provider !== 'outlook' && <p>The provider must support a safe move and identify its Trash folder.</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={emailButton} onClick={() => setConfirm(null)} autoFocus>Cancel</button>
              <button type="button" className={emailButton} disabled={deleteBusy} onClick={() => {
                const target = confirm;
                setConfirm(null);
                void onDelete(account, target);
              }}>Move to {account.provider === 'outlook' ? 'Deleted Items' : 'Trash'}</button>
            </div>
          </div>
        </EmailDialog>
      )}
    </div>
  );
}
