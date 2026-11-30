import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGmailFetchQuery } from './gmail-query'

test('fetches labelled debits OR HDFC credit alerts after the cutoff', () => {
  assert.equal(
    buildGmailFetchQuery('UPI', 1793644200),
    '{label:UPI "successfully credited to your HDFC Bank account"} after:1793644200'
  )
})
