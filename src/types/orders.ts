import type { CardReference } from './index';

export interface OrderMoney { cents: number; currency?: string }
export type ParcelStatus = 'pre_transit' | 'shipped' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'exception';
export interface OrderParcel {
  carrier?: string; tracking: string; expectedDelivery?: string;
  status?: ParcelStatus; statusSource?: 'manual' | 'carrier' | 'email';
  expectedDeliverySource?: 'manual' | 'carrier';
  estimateAt?: string; deliveredAt?: string; deliveredDateSource?: 'actual' | 'email' | 'manual';
  recipientName?: string; shippingAddress?: string; productNames?: string[];
  lastChecked?: string; latestEvent?: string; error?: string; notice?: string; pending?: boolean;
}
export interface OrderProduct {
  name: string; sku?: string; url?: string; photo?: string; photoSource?: string; photoIdentity?: string; photoError?: string;
  quantity?: number; unitPrice?: OrderMoney; lineTotal?: OrderMoney; priceSource?: 'email' | 'discord' | 'manual';
  updates?: { kind: string; quantity?: number; partial: boolean; sourceId: string }[];
}
export interface OrderAssignment {
  cardholderName?: string;
  kind: 'profile' | 'manual'; assignedAt?: string; profileId?: string; profileName?: string;
  profileGroupId?: string; profileGroupName?: string;
  name?: string; email?: string; phone?: string; shippingAddress?: string; billingAddress?: string;
  shippingAddressType?: 'house' | 'apartment';
  cardId?: string; cardNickname?: string; cardLast4?: string; cardBrand?: CardReference['brand'];
}
export interface OrderSource {
  type?: 'discord'; channelId?: string; channelName?: string; guildId?: string;
  id: string; accountId: string; accountEmail: string; messageId: string; internetMessageId?: string;
  subject: string; from: string; receivedAt?: string; originalRecipient?: string; text: string;
  kind: string; partial: boolean; occurredAt?: string; reportedReason?: string;
}
export interface OrderRecord {
  id: string; key: string; retailer: string; orderNumber: string;
  attempt?: boolean;
  checkoutOutcome?: 'succeeded' | 'declined' | 'pending_review' | 'unknown'; checkoutEvidence?: 'email' | 'discord' | 'manual';
  checkoutAt?: string; canceledAt?: string; declinedAt?: string; refundedAt?: string; firstSeenAt?: string;
  deliveryReportedAt?: string;
  checkoutDateBasis?: 'purchase' | 'original-message' | 'first-observed';
  reviewPriority?: 'conflict' | 'missing' | 'none'; actionableIssues?: string[];
  status: 'ordered' | 'shipped' | 'delivered' | 'canceled' | 'declined' | 'pending_review'; partial: boolean;
  shippingStatusSource?: 'manual' | 'tracking' | 'carrier' | 'email';
  coverage?: 'email_only' | 'discord_only' | 'matched' | 'conflict';
  profileHint?: string; discordStatus?: string; discordCancellationReason?: string;
  itemSubtotal?: OrderMoney; reportedTotal?: OrderMoney;
  amount?: OrderMoney; refund?: OrderMoney; cancellationAmount?: OrderMoney;
  originalRecipient?: string; purchaser?: string; shippingAddress?: string; recipientName?: string;
  cancellationReason?: string; cancellationDetails?: string;
  products: OrderProduct[];
  packages: OrderParcel[];
  orderedAt?: string; updatedAt?: string; issues: string[]; needsReview: boolean; fingerprint: string;
  assignment?: OrderAssignment; manualDetails?: OrderManualDetails; sources: OrderSource[];
  manualConfirmation?: { confirmedAt: string; checkoutAt: string };
}
export interface OrderManualDetails {
  itemPrices?: { identity: string; amount: OrderMoney & { currency: string } }[];
  amount?: OrderMoney; packages: (OrderParcel & { carrier: 'UPS' | 'USPS' | 'FedEx' | 'Other' })[];
  shippingStatus?: 'shipped' | 'delivered';
  notes?: string; deliveredAt?: string; updatedAt?: string; revision?: string;
}
export type OrderRevision = Pick<OrderRecord, 'id' | 'fingerprint'>;

export interface OrderBulkAmountEdit {
  amount: OrderMoney & { currency: string };
  items: { id: string; fingerprint: string; expectedRevision: string | null }[];
}
export interface OrderBulkAssignment {
  groupId: string; items: { id: string; fingerprint: string; expectedAssignment: OrderAssignment | null; assignment: OrderAssignment }[];
}
export type RaffleKind = 'won' | 'selected' | 'invited';
export interface RaffleRecord {
  id: string;
  key: string;
  parserVersion: number;
  retailer: string;
  knownRetailer: boolean;
  kind: RaffleKind;
  matchedPhrase: string;
  subject: string;
  product?: string;
  claimDeadline?: string;
  claimUrl?: string;
  from: string;
  accountId: string;
  accountEmail: string;
  messageId: string;
  originalRecipient?: string;
  receivedAt?: string;
  snippet: string;
  text: string;
  claimed?: boolean;
  claimedAt?: string;
}

export interface OrderWorkspace {
  orders: OrderRecord[];
  raffles?: RaffleRecord[];
  raffleScan?: { lastScan?: string; running?: boolean; failedInboxes?: { accountId: string; message: string }[] };
  tracking?: { provider: 'carrier-page' | 'ship24' | 'fedex' | 'usps' | 'scraper'; connected: boolean; hasKey?: boolean;
    scraper?: { available: boolean; state: 'not-ready' | 'preparing' | 'ready' | 'unavailable'; carriers: string[] };
    fedex?: { connected: boolean; environment: 'sandbox' | 'production' };
    usps?: { connected: boolean };
    automatic: boolean; refreshMinutes?: number; running?: boolean; used?: number; limit?: number; error?: string };
  sourceConflicts?: { sourceId: string; orderId: string; revision: string; proposedOrderNumber?: string; proposedRecipient?: string; acknowledged?: boolean; source: Omit<OrderSource, 'id' | 'kind' | 'partial'> }[];
  scanCoverage?: { id: string; label: string; type: 'email' | 'discord'; connected: boolean; days: number; since?: string; lastScan?: string; lastAttempt?: string; more: boolean; error?: string }[];
  discord?: { connected: boolean; botName?: string; enabled: boolean; automatic: boolean; days: number;
    channels: { id: string; name: string; guildId?: string; verified?: boolean }[] };
  settings: { accountIds: string[]; days: number; automatic: boolean };
  checkpoints: Record<string, { lastScan?: string; lastAttempt?: string; more?: boolean; error?: string }>;
}
export interface DiscordScanSettings {
  token?: string; channelIds: string[]; enabled: boolean; automatic: boolean; days: number;
  disconnect?: boolean; rescan?: boolean;
}
export interface OrderProgress {
  runId?: string; running: boolean; checked: number; matched: number; accounts: string[];
  errors: { accountId?: string; message: string }[]; accountEmail?: string; canceled?: boolean; finishedAt?: string;
}
