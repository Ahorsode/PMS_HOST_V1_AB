import { getAuthContext } from '@/lib/auth/auth-utils'
import { getDesktopLicenses } from '@/lib/actions/licenses'
import { getFarmAccess } from '@/lib/billing/subscription-utils'
import { getBillingConfig } from '@/lib/billing/billing-config'
import { isPaystackConfigured } from '@/lib/billing/paystack'
import { getFarmDiscountPercent } from '@/lib/billing/checkout-discounts'
import { getFarmMoney } from '@/lib/farm/farm-currency'
import { paystackAcceptsCurrency } from '@/lib/billing/pricing'
import LicenseUpgradeClient from './LicenseUpgradeClient'

export default async function LicenseUpgradePage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>
}) {
  const { activeFarmId } = await getAuthContext()
  const { type } = await searchParams

  const [access, deviceData, billing, farmDiscountPercent, { billingCurrency }] = await Promise.all([
    getFarmAccess(activeFarmId!),
    getDesktopLicenses(),
    getBillingConfig(),
    getFarmDiscountPercent(activeFarmId!),
    getFarmMoney(activeFarmId),
  ])

  const initialType = type === 'SOLO' || type === 'TEAM' ? type : access.planType

  return (
    <LicenseUpgradeClient
      planType={access.planType}
      initialType={initialType}
      access={{
        state: access.state,
        tier: access.tier === 'BASIC' ? 'BASIC' : access.tier,
        isTrial: access.isTrial,
        endsAt: access.endsAt?.toISOString() ?? null,
        graceEndsAt: access.graceEndsAt?.toISOString() ?? null,
      }}
      devices={deviceData.licenses}
      billing={billing}
      paystackAvailable={isPaystackConfigured() && paystackAcceptsCurrency(billing, billingCurrency)}
      billingCurrency={billingCurrency}
      farmDiscountPercent={farmDiscountPercent}
    />
  )
}
