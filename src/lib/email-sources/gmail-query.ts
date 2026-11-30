/**
 * Phrase that only appears in HDFC's UPI credit alerts. Credits arrive with the generic subject
 * "View: Account update for your HDFC Bank A/c", which HDFC also uses for balance, nominee and
 * dormancy notices, so a subject-based Gmail filter can't label them; match on the body instead.
 */
export const HDFC_CREDIT_PHRASE = 'successfully credited to your HDFC Bank account'

/**
 * Gmail search for UPI alerts: debits (labelled by the user's Gmail filter) plus HDFC credit alerts,
 * which that filter doesn't catch. `{a b}` is Gmail's OR; it works over IMAP X-GM-RAW too.
 */
export function buildGmailFetchQuery(labelName: string, afterEpochSeconds: number): string {
  return `{label:${labelName} "${HDFC_CREDIT_PHRASE}"} after:${afterEpochSeconds}`
}
