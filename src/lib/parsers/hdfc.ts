import type { ParsedTransaction, TransactionDirection } from '@/lib/types/domain'
import { normalizeMerchant } from '@/lib/categorizer/normalize'

function toIsoDateAtMidnight(rawDate: string): string | null {
  const parts = rawDate.split(/[/-]/).map((part) => Number(part))
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null

  const [day, month, yearPart] = parts
  const year = yearPart < 100 ? 2000 + yearPart : yearPart
  const date = new Date(Date.UTC(year, month - 1, day))

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }

  return date.toISOString()
}

function buildParsedTransaction(
  messageId: string,
  body: string,
  amountRaw: string,
  merchantRaw: string,
  bankRefId: string,
  occurredAt: string,
  direction: TransactionDirection = 'debit',
  extraPayload: Record<string, unknown> = {}
): ParsedTransaction | null {
  const amount = Number(amountRaw.replace(/,/g, ''))
  if (Number.isNaN(amount)) return null

  return {
    amount,
    direction,
    merchantRaw,
    merchantNormalized: normalizeMerchant(merchantRaw),
    occurredAt,
    emailReceivedAt: new Date().toISOString(),
    bankRefId,
    currency: 'INR',
    sourceMessageId: messageId,
    rawPayload: { body, sender: 'hdfcbank', ...extraPayload },
  }
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** Turns an alert body (plain text or HTML, as IMAP may hand back) into plain text, one line per <br>/block. */
export function toPlainText(body: string): string {
  return body
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|td|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&([a-z]+);/gi, (match, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? match)
    .split('\n')
    .map((line) => line.replace(/[ \t\r\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

/**
 * HDFC's UPI credit alert (subject "View: Account update for your HDFC Bank A/c"):
 *   Rs.40000.00 has been successfully credited to your HDFC Bank account ending in 8762.
 *   Transaction Details:
 *   a. Date: 24-09-26
 *   b. Sender: MURTAZA J A ALI (VPA: murtaza13@icici)
 *   c. UPI Reference No.: 110754430892
 */
export function parseHdfcUpiCreditEmail(messageId: string, body: string): ParsedTransaction | null {
  const text = toPlainText(body)
  const amountMatch = text.match(/Rs\.?\s?([\d,]+(?:\.\d{1,2})?)\s+has\s+been\s+(?:successfully\s+)?credited/i)
  const dateMatch = text.match(/Date\s*:\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i)
  const senderWithVpaMatch = text.match(/Sender\s*:\s*(.+?)\s*\(\s*VPA\s*:\s*([^)\s]+)\s*\)/i)
  const senderOnlyMatch = text.match(/Sender\s*:\s*([^\n]+)/i)
  const refMatch = text.match(/UPI\s+Ref(?:erence)?\s*No\.?\s*[:#-]?\s*([A-Za-z0-9-]+)/i)

  const senderName = senderWithVpaMatch?.[1]?.trim() || senderOnlyMatch?.[1]?.trim()
  if (!amountMatch?.[1] || !dateMatch?.[1] || !senderName || !refMatch?.[1]) return null
  const occurredAt = toIsoDateAtMidnight(dateMatch[1])
  if (!occurredAt) return null

  return buildParsedTransaction(
    messageId,
    body,
    amountMatch[1].trim(),
    senderName,
    refMatch[1].trim(),
    occurredAt,
    'credit',
    senderWithVpaMatch?.[2] ? { counterpartyVpa: senderWithVpaMatch[2] } : {}
  )
}

/** Largest credit treated as a bank-account verification ping (e.g. Rs.2 from Google Play) rather than real money. */
export const VERIFICATION_CREDIT_MAX_INR = 2

/** Penny credits merchants send to verify an account or autopay mandate; they aren't worth tracking. */
export function isVerificationCredit(tx: Pick<ParsedTransaction, 'direction' | 'amount'>): boolean {
  return tx.direction === 'credit' && tx.amount <= VERIFICATION_CREDIT_MAX_INR
}

export function parseHdfcUpiEmailNewFormat(messageId: string, body: string): ParsedTransaction | null {
  const amountMatch = body.match(/Rs\.?\s?([\d,]+\.\d{1,2})\s+is\s+debited/i)
  const merchantMatch = body.match(
    /towards\s+VPA\s+[^\s]+\s+\((.+?)\)\s+on\s+\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/i
  )
  const refMatch = body.match(/UPI\s+transaction\s+reference\s*no\.?\s*[:#-]?\s*([A-Za-z0-9-]+)/i)
  const tsDateOnlyMatch = body.match(/on\s+(\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4})/i)

  if (!amountMatch?.[1] || !merchantMatch?.[1] || !refMatch?.[1] || !tsDateOnlyMatch?.[1]) return null
  const occurredAt = toIsoDateAtMidnight(tsDateOnlyMatch[1])
  if (!occurredAt) return null

  return buildParsedTransaction(
    messageId,
    body,
    amountMatch[1].trim(),
    merchantMatch[1].trim(),
    refMatch[1].trim(),
    occurredAt
  )
}

export function parseHdfcUpiEmailLegacyFormat(messageId: string, body: string): ParsedTransaction | null {
  const amountMatch = body.match(/INR\s?([\d,]+\.\d{1,2})/i) ?? body.match(/Rs\.?\s?([\d,]+\.\d{1,2})/i)
  const vpaStyleMatch = body.match(/to\s+VPA\s+[^\s]+\s+(.+?)\s+on\s+\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/i)
  const genericMatch = body.match(/to\s+(.+?)\s+on\s+\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/i)
  const merchantRaw = vpaStyleMatch?.[1]?.trim() ?? genericMatch?.[1]?.trim() ?? null
  const refMatch =
    body.match(/(?:UTR|Ref(?:erence)?\s*No\.?)\s*[:#-]?\s*([A-Za-z0-9-]+)/i) ??
    body.match(/reference\s+number\s+is\s+([A-Za-z0-9-]+)/i) ??
    body.match(/transaction\s+reference\s+number\s+is\s+([A-Za-z0-9-]+)/i)
  const tsWithTimeMatch = body.match(/on\s+(\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?)/i)
  const tsDateOnlyMatch = body.match(/on\s+(\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4})/i)

  if (!amountMatch?.[1] || !merchantRaw || !refMatch?.[1]) return null
  const occurredAt =
    (tsWithTimeMatch?.[1] ? new Date(tsWithTimeMatch[1]).toISOString() : null) ??
    (tsDateOnlyMatch?.[1] ? toIsoDateAtMidnight(tsDateOnlyMatch[1]) : null) ??
    null
  if (!occurredAt) return null

  return buildParsedTransaction(messageId, body, amountMatch[1].trim(), merchantRaw, refMatch[1].trim(), occurredAt)
}

export function parseHdfcUpiEmail(messageId: string, body: string): ParsedTransaction | null {
  return (
    parseHdfcUpiEmailNewFormat(messageId, body) ??
    // Before the legacy fallback: its loose "Rs." amount match would otherwise see a credit first.
    parseHdfcUpiCreditEmail(messageId, body) ??
    parseHdfcUpiEmailLegacyFormat(messageId, body)
  )
}
