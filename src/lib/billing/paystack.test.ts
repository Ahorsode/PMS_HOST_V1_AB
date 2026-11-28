import { createHmac } from 'crypto'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ default: {} }))

import { checkoutErrorMessage, isValidPaystackSignature, PaystackError } from './paystack'
import { checkTransactionMatches, type PaystackCheckoutRecord } from './paystack-fulfillment'
import { computePaidPeriodEnd } from './apply-paid-upgrade'
import {
  calculateUpgradeTotal,
  DEFAULT_BILLING_CONFIG,
  isManualPaymentReady,
  normalizeTermMonths,
  paystackCheckoutCurrency,
  toPesewas,
} from './pricing'

const SECRET = 'sk_test_example'

function sign(body: string, secret = SECRET) {
  return createHmac('sha512', secret).update(body).digest('hex')
}

describe('isValidPaystackSignature', () => {
  const body = JSON.stringify({ event: 'charge.success', data: { reference: 'PL-1' } })

  it('accepts a body signed with the secret key', () => {
    expect(isValidPaystackSignature(body, sign(body), SECRET)).toBe(true)
  })

  it('rejects a tampered body', () => {
    expect(isValidPaystackSignature(body.replace('PL-1', 'PL-2'), sign(body), SECRET)).toBe(false)
  })

  it('rejects a signature made with another key', () => {
    expect(isValidPaystackSignature(body, sign(body, 'sk_test_other'), SECRET)).toBe(false)
  })

  it('rejects missing signatures and secrets', () => {
    expect(isValidPaystackSignature(body, null, SECRET)).toBe(false)
    expect(isValidPaystackSignature(body, sign(body), undefined)).toBe(false)
    expect(isValidPaystackSignature(body, 'not-hex', SECRET)).toBe(false)
  })
})

describe('checkoutErrorMessage', () => {
  it('explains a currency the Paystack account has not enabled', () => {
    const error = new PaystackError('Currency not supported by merchant')
    expect(checkoutErrorMessage(error, 'USD')).toMatch(/US dollars is not available yet/)
  })

  it('keeps the generic message for other failures', () => {
    expect(checkoutErrorMessage(new PaystackError('Invalid key'), 'USD')).toBe('Could not start the payment. Please try again.')
    expect(checkoutErrorMessage(new Error('network'), 'GHS')).toBe('Could not start the payment. Please try again.')
  })
})

describe('payment method readiness', () => {
  const momo = DEFAULT_BILLING_CONFIG.manualPayment

  it('offers Mobile Money only when it is on and has a number to send to', () => {
    expect(isManualPaymentReady({ manualPayment: { ...momo, enabled: true, momoNumber: '' } })).toBe(false)
    expect(isManualPaymentReady({ manualPayment: { ...momo, enabled: true, momoNumber: '   ' } })).toBe(false)
    expect(isManualPaymentReady({ manualPayment: { ...momo, enabled: false, momoNumber: '0240000000' } })).toBe(false)
    expect(isManualPaymentReady({ manualPayment: { ...momo, enabled: true, momoNumber: '0240000000' } })).toBe(true)
  })

  it('charges farms abroad the cedi price until dollar checkout is switched on', () => {
    expect(paystackCheckoutCurrency({ paystackEnabled: true, paystackUsdEnabled: false }, 'GHS')).toBe('GHS')
    expect(paystackCheckoutCurrency({ paystackEnabled: true, paystackUsdEnabled: false }, 'USD')).toBe('GHS')
    expect(paystackCheckoutCurrency({ paystackEnabled: true, paystackUsdEnabled: true }, 'USD')).toBe('USD')
    expect(paystackCheckoutCurrency({ paystackEnabled: true, paystackUsdEnabled: true }, 'GHS')).toBe('GHS')
  })

  it('offers no online checkout while Paystack is off', () => {
    expect(paystackCheckoutCurrency({ paystackEnabled: false, paystackUsdEnabled: true }, 'USD')).toBeNull()
    expect(paystackCheckoutCurrency({ paystackEnabled: false, paystackUsdEnabled: false }, 'GHS')).toBeNull()
  })

  it('keeps dollar checkout off until an admin switches it on', () => {
    expect(DEFAULT_BILLING_CONFIG.paystackUsdEnabled).toBe(false)
  })
})

describe('checkTransactionMatches', () => {
  const expected: PaystackCheckoutRecord = {
    reference: 'PL-1',
    planType: 'TEAM',
    tier: 'STANDARD',
    months: 3,
    amountPesewas: 99750,
    currency: 'GHS',
  }
  const paid = { status: 'success', reference: 'PL-1', amount: 99750, currency: 'GHS' }

  it('accepts a successful payment of the expected amount', () => {
    expect(checkTransactionMatches(paid, expected)).toEqual({ ok: true })
  })

  it('rejects unsuccessful payments', () => {
    expect(checkTransactionMatches({ ...paid, status: 'abandoned' }, expected)).toMatchObject({ ok: false, reason: 'not_successful' })
  })

  it('rejects underpayment and wrong currency', () => {
    expect(checkTransactionMatches({ ...paid, amount: 100 }, expected)).toMatchObject({ ok: false, reason: 'mismatch' })
    expect(checkTransactionMatches({ ...paid, currency: 'NGN' }, expected)).toMatchObject({ ok: false, reason: 'mismatch' })
  })

  it('rejects a different reference', () => {
    expect(checkTransactionMatches({ ...paid, reference: 'PL-2' }, expected)).toMatchObject({ ok: false, reason: 'mismatch' })
  })
})

describe('computePaidPeriodEnd', () => {
  const now = new Date('2026-10-01T00:00:00Z')

  it('starts from now for a new or different plan', () => {
    const end = computePaidPeriodEnd({ tier: 'PREMIUM', durationDays: 30, currentStatus: 'PAID_STANDARD', currentExpiresAt: new Date('2026-12-01T00:00:00Z'), now })
    expect(end.toISOString()).toBe('2026-10-31T00:00:00.000Z')
  })

  it('extends from the current expiry when renewing the same plan early', () => {
    const end = computePaidPeriodEnd({ tier: 'STANDARD', durationDays: 30, currentStatus: 'PAID_STANDARD', currentExpiresAt: new Date('2026-10-20T00:00:00Z'), now })
    expect(end.toISOString()).toBe('2026-11-19T00:00:00.000Z')
  })

  it('starts from now when switching between Solo and Team on the same tier', () => {
    const end = computePaidPeriodEnd({ tier: 'STANDARD', planType: 'SOLO', currentPlanType: 'TEAM', durationDays: 30, currentStatus: 'PAID_STANDARD', currentExpiresAt: new Date('2026-10-20T00:00:00Z'), now })
    expect(end.toISOString()).toBe('2026-10-31T00:00:00.000Z')
  })

  it('starts from now when the same plan has already expired', () => {
    const end = computePaidPeriodEnd({ tier: 'STANDARD', durationDays: 30, currentStatus: 'PAID_STANDARD', currentExpiresAt: new Date('2026-09-01T00:00:00Z'), now })
    expect(end.toISOString()).toBe('2026-10-31T00:00:00.000Z')
  })
})

describe('pricing', () => {
  it('prices the four plans monthly', () => {
    expect(calculateUpgradeTotal(DEFAULT_BILLING_CONFIG, 'SOLO', 'STANDARD', 1).total).toBe(200)
    expect(calculateUpgradeTotal(DEFAULT_BILLING_CONFIG, 'SOLO', 'PREMIUM', 1).total).toBe(330)
    expect(calculateUpgradeTotal(DEFAULT_BILLING_CONFIG, 'TEAM', 'STANDARD', 1).total).toBe(350)
    expect(calculateUpgradeTotal(DEFAULT_BILLING_CONFIG, 'TEAM', 'PREMIUM', 1).total).toBe(470)
  })

  it('applies term discounts and converts to pesewas', () => {
    expect(calculateUpgradeTotal(DEFAULT_BILLING_CONFIG, 'TEAM', 'STANDARD', 3).total).toBe(997.5)
    expect(toPesewas(997.5)).toBe(99750)
    expect(calculateUpgradeTotal(DEFAULT_BILLING_CONFIG, 'TEAM', 'PREMIUM', 12).total).toBe(4794)
    expect(calculateUpgradeTotal(DEFAULT_BILLING_CONFIG, 'SOLO', 'PREMIUM', 6).total).toBe(1782)
  })

  it('falls back to one month for unsupported terms', () => {
    expect(normalizeTermMonths(5)).toBe(1)
    expect(normalizeTermMonths(6)).toBe(6)
  })
})
