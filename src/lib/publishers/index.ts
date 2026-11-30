import { monarchPublisher } from './monarch/publisher'
import type { ParsedTransaction, TransactionDirection } from '@/lib/types/domain'

export const publishers = {
  monarch: monarchPublisher,
}

/** The `transactions` columns needed to publish a stored row. */
export type TransactionRow = {
  amount: number | string
  /** Null/absent on rows read before the direction column existed; those are debits. */
  direction?: TransactionDirection | null
  merchant_raw: string
  merchant_normalized: string
  occurred_at: string
  email_received_at: string | null
  bank_ref_id: string
  source_message_id: string
  raw_payload: Record<string, unknown> | null
}

export function rowToParsed(row: TransactionRow): ParsedTransaction {
  return {
    amount: Number(row.amount),
    direction: row.direction === 'credit' ? 'credit' : 'debit',
    merchantRaw: row.merchant_raw,
    merchantNormalized: row.merchant_normalized,
    occurredAt: row.occurred_at,
    emailReceivedAt: row.email_received_at ?? row.occurred_at,
    bankRefId: row.bank_ref_id,
    sourceMessageId: row.source_message_id,
    currency: 'INR',
    rawPayload: row.raw_payload ?? {},
  }
}

/** One-line summary for Telegram, e.g. "INR 140 at RANG LAL PAL" or "INR 40000 received from MURTAZA J A ALI". */
export function describeTransaction(row: Pick<TransactionRow, 'amount' | 'direction' | 'merchant_raw'>): string {
  return row.direction === 'credit'
    ? `INR ${Number(row.amount)} received from ${row.merchant_raw}`
    : `INR ${Number(row.amount)} at ${row.merchant_raw}`
}

/** Publishes a stored row to Monarch and returns the result plus the columns to write back. */
export async function publishTransactionRow(userId: string, row: TransactionRow, category: string) {
  const publish = await publishers.monarch.publish(userId, { ...rowToParsed(row), category })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- drop a stale error from an earlier attempt
  const { publish_error, ...payload } = row.raw_payload ?? {}
  const update = {
    category,
    status: publish.success ? ('published' as const) : ('failed' as const),
    published_id: publish.externalId ?? null,
    raw_payload: publish.success
      ? payload
      : { ...payload, publish_error: publish.error ?? 'Unknown publish error' },
  }
  return { publish, update }
}
