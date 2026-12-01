import test from 'node:test'
import assert from 'node:assert/strict'
import { isVerificationCredit, parseHdfcUpiEmail, toPlainText } from './hdfc'

const NEW_FORMAT_EMAIL = `Dear Customer,

Greetings from HDFC Bank!

Rs.70.00 is debited from your account ending 8762 towards VPA Q659683641@ybl (SHOEB NAZIR DALVI) on 08-05-26.

UPI transaction reference no.: 196835150941.

If you did not authorize this transaction, please report it immediately at:
a. When in India (Toll free): 1800 258 6161
b. When abroad: 9122 61606160
c. Or SMS 'BLOCK UPI' to 7308080808.

We're here to support you in every step of the way.

Warm regards,
HDFC Bank`

const LEGACY_FORMAT_EMAIL = `Dear Customer, Rs.300.00 has been debited from account 8762 to VPA paytm.s25dbpf@pty Aflatoon Khan on 05-05-26. Your UPI transaction reference number is 137244521366. If you did not authorize this transaction, please report it immediately by calling 18002586161 Or SMS BLOCK UPI to 7308080808. Warm Regards, HDFC Bank`

test('parses new HDFC UPI format', () => {
  const parsed = parseHdfcUpiEmail('msg-new-1', NEW_FORMAT_EMAIL)
  assert.ok(parsed)
  assert.equal(parsed.amount, 70)
  assert.equal(parsed.direction, 'debit')
  assert.equal(parsed.merchantRaw, 'SHOEB NAZIR DALVI')
  assert.equal(parsed.bankRefId, '196835150941')
  assert.equal(parsed.occurredAt, '2026-05-08T00:00:00.000Z')
})

test('falls back to legacy HDFC UPI format', () => {
  const parsed = parseHdfcUpiEmail('msg-old-1', LEGACY_FORMAT_EMAIL)
  assert.ok(parsed)
  assert.equal(parsed.amount, 300)
  assert.equal(parsed.direction, 'debit')
  assert.equal(parsed.merchantRaw, 'Aflatoon Khan')
  assert.equal(parsed.bankRefId, '137244521366')
  assert.equal(parsed.occurredAt, '2026-05-05T00:00:00.000Z')
})

test('returns null when required fields are missing', () => {
  const missingReference = `Dear Customer, Rs.70.00 is debited from your account ending 8762 towards VPA q@ybl (Name) on 08-05-26.`
  const parsed = parseHdfcUpiEmail('msg-bad-1', missingReference)
  assert.equal(parsed, null)
})

// HDFC credit alerts are HTML-only; IMAP hands the raw HTML to the parser. Names and refs are made up.
const CREDIT_EMAIL_HTML = `<td align="left" valign="middle" style="font-family:Arial; font-size:16px" class="td esd-text">Dear Customer,<br><br>Greetings from HDFC Bank!<br><br>We&#39;re writing to inform you that Rs.40000.00 has been successfully credited to your HDFC Bank account ending in 8762.<br><br>Transaction Details: <br>a. Date: 24-09-26 <br>b. Sender: RAVI KUMAR SHARMA (VPA: ravi.sharma@okicici) <br>c. UPI Reference No.: 110700000001 <br><br>Need Help? <br>India (Toll-Free): 1800 258 6161 <br>International:  91 22 6160 6160 <br></td>`

const CREDIT_EMAIL_TEXT = `Dear Customer,

Greetings from HDFC Bank!

We're writing to inform you that Rs.2,775.00 has been successfully credited to your HDFC Bank account ending in 8762.

Transaction Details:
a. Date: 02-10-26
b. Sender: EKART (VPA: ekart2.payu@axisbank)
c. UPI Reference No.: 830200000002

Need Help?`

const VERIFICATION_CREDIT_TEXT = CREDIT_EMAIL_TEXT.replace('Rs.2,775.00', 'Rs.2.00')
  .replace('EKART (VPA: ekart2.payu@axisbank)', 'Google Play (VPA: playstore1.bd@axisbank)')

test('parses an HDFC UPI credit alert from HTML', () => {
  const parsed = parseHdfcUpiEmail('msg-credit-1', CREDIT_EMAIL_HTML)
  assert.ok(parsed)
  assert.equal(parsed.direction, 'credit')
  assert.equal(parsed.amount, 40000)
  assert.equal(parsed.merchantRaw, 'RAVI KUMAR SHARMA')
  assert.equal(parsed.merchantNormalized, 'ravi kumar sharma')
  assert.equal(parsed.bankRefId, '110700000001')
  assert.equal(parsed.occurredAt, '2026-09-24T00:00:00.000Z')
  assert.equal(parsed.rawPayload.counterpartyVpa, 'ravi.sharma@okicici')
})

test('parses an HDFC UPI credit alert from plain text, with a comma in the amount', () => {
  const parsed = parseHdfcUpiEmail('msg-credit-2', CREDIT_EMAIL_TEXT)
  assert.ok(parsed)
  assert.equal(parsed.direction, 'credit')
  assert.equal(parsed.amount, 2775)
  assert.equal(parsed.merchantRaw, 'EKART')
  assert.equal(parsed.bankRefId, '830200000002')
  assert.equal(parsed.occurredAt, '2026-10-02T00:00:00.000Z')
})

test('flags Rs.2 account-verification credits, not real ones or debits', () => {
  const verification = parseHdfcUpiEmail('msg-credit-3', VERIFICATION_CREDIT_TEXT)
  assert.ok(verification)
  assert.equal(isVerificationCredit(verification), true)
  assert.equal(isVerificationCredit({ direction: 'credit', amount: 2775 }), false)
  assert.equal(isVerificationCredit({ direction: 'debit', amount: 2 }), false)
})

test('does not parse other HDFC "Account update" notices as credits', () => {
  const balanceNotice = `Dear Customer, Greetings from HDFC Bank! Available balance in your account ending XX1234 is Rs. INR 21401.52 as on 24-NOV-26. The balance in the account does not include the uncleared cheque amount.`
  assert.equal(parseHdfcUpiEmail('msg-balance-1', balanceNotice), null)
})

test('toPlainText splits on <br> and decodes entities', () => {
  assert.equal(toPlainText('We&#39;re&nbsp;here<br>a. Date: 01-01-26 <br/><b>b.</b> Sender: X &amp; Co'), "We're here\na. Date: 01-01-26\nb. Sender: X & Co")
})
