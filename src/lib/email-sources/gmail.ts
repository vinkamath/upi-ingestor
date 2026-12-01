import { google, gmail_v1 } from 'googleapis'
import type { ParsedTransaction } from '@/lib/types/domain'
import { parseUpiEmail } from '@/lib/parsers'
import { isVerificationCredit } from '@/lib/parsers/hdfc'
import { buildGmailFetchQuery } from './gmail-query'
import { createAdminClient } from '@/lib/supabase/admin'
import { decrypt, type EncryptedPayload } from '@/lib/crypto/encryption'
import {
  getDefaultFetchDaysBack,
  getDefaultFetchMaxResults,
  getIstMidnightCutoffEpochSeconds,
  getIstMidnightEpochSecondsForYmd,
} from '@/lib/email-sources/gmail-cutoff'
import { fetchGmailViaImap, ImapAuthError, type RawEmail } from '@/lib/email-sources/gmail-imap'

const RESUME_OVERLAP_SECONDS = 60 * 60

function getOauthClient(refreshToken: string) {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || !process.env.GOOGLE_REDIRECT_URI) {
    throw new Error('Google OAuth env vars are not configured')
  }

  const client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  )
  client.setCredentials({ refresh_token: refreshToken })
  return client
}

function decodeGmailBase64(input: string) {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
}

function extractTextPlainBody(part?: gmail_v1.Schema$MessagePart): string | null {
  if (!part) return null
  if (part.mimeType === 'text/plain' && part.body?.data) {
    return decodeGmailBase64(part.body.data)
  }

  for (const child of part.parts ?? []) {
    const nested = extractTextPlainBody(child)
    if (nested) return nested
  }

  if (part.body?.data) {
    return decodeGmailBase64(part.body.data)
  }

  return null
}

export type GmailFetchError = {
  code: 'not_connected' | 'invalid_grant' | 'app_password_rejected' | 'fetch_failed'
  message: string
  needsReconnect: boolean
}

export type GmailFetchResult = {
  transactions: ParsedTransaction[]
  error?: GmailFetchError
  debug: {
    query: string
    matchedMessages: number
    parsedTransactions: number
    skippedNoBody: number
    skippedParseFailure: number
    /** Rs.2-style account-verification credits, deliberately not imported. */
    skippedVerificationCredit: number
    sampleSubjects: string[]
    parseErrors: Array<{
      messageId: string
      subject: string
      from: string
      reason: 'missing_or_invalid_required_fields'
    }>
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: { message?: string } }).cause
    if (cause?.message) return cause.message
    return error.message
  }
  return String(error)
}

function toGmailFetchError(error: unknown): GmailFetchError {
  if (error instanceof ImapAuthError) {
    return {
      code: 'app_password_rejected',
      message: 'Gmail rejected the app password. Create a new one and save it in Settings → Gmail.',
      needsReconnect: true,
    }
  }
  const raw = getErrorMessage(error)
  const needsReconnect = raw.includes('invalid_grant')
  if (needsReconnect) {
    return {
      code: 'invalid_grant',
      message:
        'Gmail access expired or was revoked. Reconnect in Settings → Gmail, or add an app password there so it stops expiring.',
      needsReconnect: true,
    }
  }
  return {
    code: 'fetch_failed',
    message: `Gmail fetch failed: ${raw}`,
    needsReconnect: false,
  }
}

async function fetchViaGmailApi(refreshToken: string, query: string, maxResults: number): Promise<RawEmail[]> {
  const gmail = google.gmail({ version: 'v1', auth: getOauthClient(refreshToken) })
  const list = await gmail.users.messages.list({ userId: 'me', maxResults, q: query })

  const emails: RawEmail[] = []
  for (const message of list.data.messages ?? []) {
    if (!message.id) continue
    const full = await gmail.users.messages.get({ userId: 'me', id: message.id, format: 'full' })
    const payload = full.data.payload
    const headers = payload?.headers ?? []
    const internalDateMs = Number(full.data.internalDate)
    emails.push({
      id: message.id,
      from: headers.find((h) => h.name?.toLowerCase() === 'from')?.value ?? '',
      subject: headers.find((h) => h.name?.toLowerCase() === 'subject')?.value ?? '(no-subject)',
      body: extractTextPlainBody(payload ?? undefined),
      receivedAt: Number.isFinite(internalDateMs) && internalDateMs > 0 ? new Date(internalDateMs) : null,
    })
  }
  return emails
}

function emptyDebug(query: string): GmailFetchResult['debug'] {
  return {
    query,
    matchedMessages: 0,
    parsedTransactions: 0,
    skippedNoBody: 0,
    skippedParseFailure: 0,
    skippedVerificationCredit: 0,
    sampleSubjects: [],
    parseErrors: [],
  }
}

export async function fetchGmailTransactions(userId: string): Promise<GmailFetchResult> {
  const supabase = createAdminClient()
  const { data: connection, error } = await supabase
    .from('gmail_connections')
    .select('refresh_token_enc,imap_app_password_enc,email_address,fetch_since_date')
    .eq('user_id', userId)
    .maybeSingle()

  if (error || !connection) {
    return {
      transactions: [],
      error: {
        code: 'not_connected',
        message: 'Gmail is not connected. Connect in Settings → Gmail.',
        needsReconnect: false,
      },
      debug: emptyDebug(''),
    }
  }

  try {
    const maxResults = getDefaultFetchMaxResults()
    const labelName = process.env.GMAIL_FETCH_LABEL?.trim() || 'UPI'
    // An explicit "earliest import date" wins (it's how you backfill). Otherwise continue from the
    // newest imported email, overlapping a little since duplicates are skipped by bank_ref_id.
    // The fixed window only applies to a first import.
    const fetchSinceDate = connection.fetch_since_date as string | null
    const { data: latest } = await supabase
      .from('transactions')
      .select('email_received_at')
      .eq('user_id', userId)
      .not('email_received_at', 'is', null)
      .order('email_received_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const latestEpoch = latest ? Math.floor(new Date(latest.email_received_at as string).getTime() / 1000) : null
    const afterEpoch = fetchSinceDate
      ? getIstMidnightEpochSecondsForYmd(fetchSinceDate)
      : latestEpoch
        ? latestEpoch - RESUME_OVERLAP_SECONDS
        : getIstMidnightCutoffEpochSeconds(getDefaultFetchDaysBack())
    const query = buildGmailFetchQuery(labelName, afterEpoch)

    // Prefer IMAP with an app password: it doesn't expire. OAuth tokens from an unpublished
    // ("Testing") Google app expire after 7 days, so that path is only a fallback.
    const appPasswordEnc = connection.imap_app_password_enc as EncryptedPayload | null
    const messages = appPasswordEnc
      ? await fetchGmailViaImap({
          email: connection.email_address as string,
          appPassword: decrypt(appPasswordEnc),
          query,
          maxResults,
        })
      : await fetchViaGmailApi(
          decrypt(connection.refresh_token_enc as EncryptedPayload),
          query,
          maxResults
        )

    const parsed: ParsedTransaction[] = []
    const sampleSubjects: string[] = []
    let skippedNoBody = 0
    let skippedParseFailure = 0
    let skippedVerificationCredit = 0
    const parseErrors: GmailFetchResult['debug']['parseErrors'] = []

    for (const message of messages) {
      if (sampleSubjects.length < 5) sampleSubjects.push(message.subject)

      if (!message.body) {
        skippedNoBody += 1
        continue
      }
      const tx = parseUpiEmail(message.id, message.from, message.body)
      if (tx && isVerificationCredit(tx)) {
        skippedVerificationCredit += 1
      } else if (tx) {
        const emailReceivedAt = (message.receivedAt ?? new Date()).toISOString()
        parsed.push({
          ...tx,
          occurredAt: emailReceivedAt,
          emailReceivedAt,
        })
      } else {
        skippedParseFailure += 1
        parseErrors.push({
          messageId: message.id,
          subject: message.subject,
          from: message.from,
          reason: 'missing_or_invalid_required_fields',
        })
      }
    }

    return {
      transactions: parsed,
      debug: {
        query,
        matchedMessages: messages.length,
        parsedTransactions: parsed.length,
        skippedNoBody,
        skippedParseFailure,
        skippedVerificationCredit,
        sampleSubjects,
        parseErrors,
      },
    }
  } catch (error) {
    const fetchError = toGmailFetchError(error)
    console.error('gmail.fetch_failed', { userId, code: fetchError.code, error })
    return {
      transactions: [],
      error: fetchError,
      debug: emptyDebug('error'),
    }
  }
}
