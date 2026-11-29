import type { EmailAccount } from '../types/desktop';
import type { OrderRecord } from '../types/orders';
import { uniqueOrders } from './order-reporting';

export type OrderEmailVisit = {
  requestId: string;
  recipient?: string;
  sourceAccountIds: string[];
  sourceAccountEmails: string[];
};

const address = (value?: string) => value?.trim().match(/[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/)?.[0];
const normalized = (value?: string) => address(value)?.toLowerCase();

export function orderEmailVisit(order: OrderRecord, requestId: string): OrderEmailVisit {
  const emailSources = order.sources.filter(source => source.type !== 'discord');
  const recipient = address(order.originalRecipient) ?? address(order.assignment?.email)
    ?? emailSources.map(source => address(source.originalRecipient)).find(Boolean);
  const sources = emailSources.filter(source => !recipient || !source.originalRecipient || normalized(source.originalRecipient) === normalized(recipient));
  return { requestId, recipient, sourceAccountIds: [...new Set(sources.map(source => source.accountId).filter(Boolean))],
    sourceAccountEmails: [...new Set(sources.map(source => source.accountEmail).filter(Boolean))] };
}

export function resolveOrderInbox(visit: OrderEmailVisit, accounts: Pick<EmailAccount, 'id' | 'email' | 'connected'>[]): { accountId: string; receiving: boolean } | undefined {
  const exact = accounts.filter(account => normalized(account.email) === normalized(visit.recipient) && !!visit.recipient);
  if (exact.length) return { accountId: (exact.find(account => account.connected) ?? exact[0]).id, receiving: false };
  const sources = new Set(visit.sourceAccountEmails.map(normalized).filter(Boolean));
  const receiving = accounts.filter(account => visit.sourceAccountIds.includes(account.id) || sources.has(normalized(account.email)));
  // Never jump into an unrelated or ambiguous mailbox when the address is an alias.
  if (new Set(receiving.map(account => normalized(account.email))).size !== 1) return;
  const account = receiving.find(account => account.connected) ?? receiving[0];
  return account ? { accountId: account.id, receiving: true } : undefined;
}

// Link using the actual saved evidence, never a subject line or recipient-name guess.
export function linkedOrderIds(orders: readonly OrderRecord[], accountId: string, messageId: string): string[] {
  if (!accountId || !messageId) return [];
  return [...new Set(uniqueOrders([...orders]).filter(order => order.sources.some(source => source.type !== 'discord' && source.accountId === accountId && source.messageId === messageId)).map(order => order.id))];
}
