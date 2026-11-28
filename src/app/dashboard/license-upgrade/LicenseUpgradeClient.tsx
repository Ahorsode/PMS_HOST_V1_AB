"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Clock3, Copy, Crown, Monitor, Shield, Smartphone, Tag, User, Users, X } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { Card, CardContent } from "@/components/ui/Card";
import { confirmPaystackPayment, previewPromoCode, requestSubscriptionUpgrade, startPaystackCheckout } from "@/lib/actions/subscription-actions";
import { openPaystackPopup, type PopupResult } from "@/lib/billing/paystack-popup";
import { type DesktopLicenseRow } from "@/lib/actions/licenses";
import {
  PLAN_FEATURE_DETAILS,
  PLAN_FEATURE_KEYS,
  staffLimitLabel,
  formatPlanPrice,
  planMonthlyPrice,
  termDiscount,
  isManualPaymentReady,
  type BillingConfig,
  type PaidTier,
} from "@/lib/billing/pricing";
import { cn } from "@/lib/utils";
import type { BillingCurrency } from "@/lib/farm/countries";
import { MobilePlans, PhoneManualRequest } from "./MobilePlans";
import { ManualPaymentDialog, type ManualPaymentDetails } from "./ManualPaymentDialog";

type PlanTypeValue = "SOLO" | "TEAM";

export type PlanAccessView = {
  state: "TRIAL" | "PAID" | "GRACE" | "LOCKED";
  tier: "BASIC" | PaidTier;
  isTrial: boolean;
  endsAt: string | null;
  graceEndsAt: string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Included in every paid plan; the admin-configurable features are listed after these. */
const CORE_FEATURES = [
  "Egg, feed and mortality logging for every batch",
  "Houses and livestock batches",
  "Sales and orders",
  "Inventory and feed formulation",
  "Reports and analytics",
];

/** Short names of CORE_FEATURES for the phone's "In both" line. */
const CORE_SHORT = ["Logging", "Houses", "Sales", "Inventory", "Reports"];

/** "GHS 1,000.00" in Ghana, "$1,000.00" elsewhere. */
function formatCurrency(value: number, currency: BillingCurrency) {
  const amount = new Intl.NumberFormat(currency === "USD" ? "en-US" : "en-GH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  return currency === "USD" ? `$${amount}` : `GHS ${amount}`;
}

function formatDate(value: string | null) {
  if (!value) return "Not set";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not set";

  return new Intl.DateTimeFormat("en-GH", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function getDeviceAccessLabel(device: DesktopLicenseRow) {
  const normalizedStatus = device.status.toUpperCase();
  const expiresAt = device.licenseExpiresAt ? new Date(device.licenseExpiresAt) : null;
  const expiryTime = expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt.getTime() : null;
  const now = Date.now();

  if (normalizedStatus === "EXPIRED" || (expiryTime !== null && expiryTime < now)) {
    const daysAgo = expiryTime === null ? null : Math.max(0, Math.ceil((now - expiryTime) / DAY_MS));
    return daysAgo === null ? "Expired" : daysAgo === 0 ? "Expired today" : `Expired ${daysAgo} days ago`;
  }

  if (normalizedStatus === "CLOUD_TRIAL" && expiryTime !== null) {
    const daysLeft = Math.max(0, Math.ceil((expiryTime - now) / DAY_MS));
    return `Trial ends in ${daysLeft} days`;
  }

  if (normalizedStatus === "ACTIVE" && expiryTime !== null) {
    return `Active · ends ${formatDate(device.licenseExpiresAt)}`;
  }

  return device.status || "Pending";
}

function getTimerTone(expiry: Date | null, now: Date) {
  if (!expiry) return "border-fg/15 bg-fg/10 text-fg/75";
  const remainingDays = (expiry.getTime() - now.getTime()) / DAY_MS;
  if (remainingDays < 3) return "border-fg/[0.08] bg-fg/[0.04] text-neg";
  if (remainingDays < 7) return "border-fg/[0.08] bg-fg/[0.04] text-yolk";
  return "border-fg/[0.08] bg-fg/[0.04] text-fg";
}

function formatRemaining(expiry: Date | null, now: Date) {
  if (!expiry) return "No end date";

  const remainingMs = expiry.getTime() - now.getTime();
  if (remainingMs <= 0) return "Ended";

  const days = Math.floor(remainingMs / DAY_MS);
  const hours = Math.floor((remainingMs % DAY_MS) / (60 * 60 * 1000));
  const minutes = Math.floor((remainingMs % (60 * 60 * 1000)) / (60 * 1000));
  const seconds = Math.floor((remainingMs % (60 * 1000)) / 1000);

  return `${days} days · ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")} remaining`;
}

/** Same order as the server's calculateUpgradeTotal: term discount, then the extra percents. */
function getTermPricing(months: number, monthlyPrice: number, discount: number, extraPercents: number[] = []) {
  const subtotal = months * monthlyPrice;
  const total = Math.round(extraPercents.reduce((value, percent) => value * (1 - percent / 100), subtotal * (1 - discount)) * 100) / 100;

  return {
    total,
    discount,
    savings: subtotal - total,
  };
}

function describeCurrentPlan(access: PlanAccessView, planType: PlanTypeValue, billing: BillingConfig) {
  if (access.state === "LOCKED") {
    return {
      label: "No active plan",
      note: access.isTrial
        ? "Your free trial has ended. Choose a plan to unlock your farm."
        : "Your plan has ended. Choose a plan to unlock your farm.",
      timerLabel: null,
      timerEnd: null,
    };
  }

  const name = access.isTrial
    ? "FREE TRIAL · ALL FEATURES"
    : access.tier === "BASIC"
      ? "NO ACTIVE PLAN"
      : billing.plans[planType][access.tier].name.toUpperCase();

  if (access.state === "GRACE") {
    return {
      label: name,
      note: `Your ${access.isTrial ? "free trial" : "plan"} has ended. Choose a plan before ${formatDate(access.graceEndsAt)} to keep access.`,
      timerLabel: "Your farm locks in",
      timerEnd: access.graceEndsAt,
    };
  }

  return {
    label: name,
    note: access.isTrial
      ? `Every feature is free until ${formatDate(access.endsAt)}. Choose a plan before then to keep working.`
      : null,
    timerLabel: access.isTrial ? "Your free trial ends in" : "Your plan renews in",
    timerEnd: access.endsAt,
  };
}

export default function LicenseUpgradeClient({
  planType,
  initialType,
  access,
  devices,
  billing,
  paystackAvailable,
  farmDiscountPercent,
  billingCurrency,
  priceCurrency,
}: {
  /** The farm's current plan type. */
  planType: PlanTypeValue;
  /** Plan type to show first (from Settings, or the farm's own). */
  initialType: PlanTypeValue;
  access: PlanAccessView;
  devices: DesktopLicenseRow[];
  /** Admin-set plan names, prices, features and discounts. */
  billing: BillingConfig;
  /** Paystack keys are configured, online checkout is on, and it takes the farm's currency. */
  paystackAvailable: boolean;
  /** Admin-set custom discount for this farm (0 when none). */
  farmDiscountPercent: number;
  /** Plans are paid in cedis in Ghana and in US dollars everywhere else. */
  billingCurrency: BillingCurrency;
  /** The currency prices are shown and charged in: cedis for a farm abroad while dollar checkout is off. */
  priceCurrency: BillingCurrency;
}) {
  const abroadPayingCedis = billingCurrency === "USD" && priceCurrency === "GHS";
  // Farms abroad paying in cedis also see the plan's dollar price, with the same discounts, so they
  // know roughly what their card is charged. Approximate: their bank sets the final rate.
  const approxUsd = (amount: number) => `≈ ${formatPlanPrice(amount, "USD")}`;
  const cardNote = abroadPayingCedis
    ? "Pay by card. You're charged in Ghana cedis; dollar amounts are approximate and your bank sets the final rate."
    : billingCurrency === "GHS"
      ? "Mobile Money (MTN, Telecel, AirtelTigo), card or bank transfer."
      : "Pay by card in US dollars.";
  // Mobile Money is a cedi payment, so it is only offered to farms in Ghana,
  // and only once an admin has set the number to send to.
  const manualPaymentEnabled = isManualPaymentReady(billing) && billingCurrency === "GHS";
  const paymentUnavailableMessage =
    billingCurrency === "USD"
      ? "Online payment is not available right now. Please contact us to subscribe."
      : "Payments are paused right now. Please contact us to subscribe.";
  const router = useRouter();
  const [selectedType, setSelectedType] = useState<PlanTypeValue>(initialType);
  const [selectedMonths, setSelectedMonths] = useState<number>(billing.offeredTerms[0] ?? 1);
  const [promoInput, setPromoInput] = useState("");
  const [appliedPromo, setAppliedPromo] = useState<{ code: string; percentOff: number } | null>(null);
  const [isCheckingPromo, startPromoCheck] = useTransition();
  const [manualRequest, setManualRequest] = useState<{ amount: number; planName: string; reference: string } | null>(null);
  const [manualDialogOpen, setManualDialogOpen] = useState(false);
  const extraDiscounts = [farmDiscountPercent, appliedPromo?.percentOff ?? 0].filter((value) => value > 0);
  const [now, setNow] = useState(() => new Date());
  const [isUpgrading, startTransition] = useTransition();
  const current = describeCurrentPlan(access, planType, billing);
  const monthOptions = billing.offeredTerms.map((months) => ({ months, discount: billing.termDiscounts[`${months}`] }));
  const timerEnd = current.timerEnd ? new Date(current.timerEnd) : null;

  React.useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  // Result of a Paystack checkout, set by /api/payments/paystack/callback.
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const payment = params.get("payment");
    if (!payment) return;

    if (payment === "success") {
      toast.success("Payment received. Your plan is now active.");
    } else if (payment === "pending") {
      toast.info("We're confirming your payment. Your plan will update shortly.");
    } else {
      toast.error("Payment was not completed. You have not been charged for a new plan.");
    }
    router.replace("/dashboard/license-upgrade");
  }, [router]);

  function handlePaystackCheckout(tier: PaidTier) {
    startTransition(async () => {
      const result = await startPaystackCheckout(selectedType, tier, selectedMonths, appliedPromo?.code);

      if (!result.success || !("authorizationUrl" in result) || !result.authorizationUrl) {
        toast.error(result.error || "Could not start the payment");
        return;
      }

      let popup: PopupResult;
      try {
        popup = await openPaystackPopup(result.accessCode);
      } catch {
        // Popup script blocked or offline: use Paystack's own checkout page instead.
        window.location.assign(result.authorizationUrl);
        return;
      }

      if (popup.outcome === "cancelled") {
        toast.info("Payment cancelled. You have not been charged.");
        return;
      }
      if (popup.outcome === "error") {
        toast.error(popup.message);
        return;
      }

      const confirmed = await confirmPaystackPayment(popup.reference);
      if (confirmed.success) {
        toast.success("Payment received. Your plan is now active.");
      } else if (confirmed.status === "pending") {
        toast.info("We're confirming your payment. Your plan will update shortly.");
      } else {
        toast.error(confirmed.error || "We could not confirm this payment. Contact support if you were charged.");
      }
      router.refresh();
    });
  }

  function handleUpgrade(tier: PaidTier) {
    startTransition(async () => {
      const result = await requestSubscriptionUpgrade(selectedType, tier, selectedMonths, appliedPromo?.code);

      if (!result.success) {
        toast.error(result.error || "Failed to submit upgrade request");
        return;
      }

      toast.success(
        result.message ||
          "Upgrade request submitted. Complete payment to activate your plan.",
      );
      if ("totalAmount" in result && typeof result.totalAmount === "number") {
        setManualRequest({
          amount: result.totalAmount,
          planName: billing.plans[selectedType][tier].name,
          reference: "reference" in result && typeof result.reference === "string" ? result.reference : "",
        });
        setManualDialogOpen(true);
      }
      router.refresh();
    });
  }

  function applyPromo() {
    const code = promoInput.trim();
    if (!code) return;
    startPromoCheck(async () => {
      try {
        const result = await previewPromoCode(code, selectedType);
        if (!result.success) {
          setAppliedPromo(null);
          toast.error(result.error);
          return;
        }
        setAppliedPromo({ code: result.code, percentOff: result.percentOff });
        toast.success(`${result.code}: ${result.percentOff}% off applied`);
      } catch {
        toast.error("Could not check the promo code. Try again.");
      }
    });
  }

  const tiers: { tier: PaidTier; icon: React.ElementType; color: string; shadow: string; popular?: boolean }[] = [
    { tier: "STANDARD", icon: Shield, color: "", shadow: "" },
    { tier: "PREMIUM", icon: Crown, color: "", shadow: "", popular: true },
  ];

  // ---- Phone (Quiet Ledger) view, built from the same state and handlers ----
  const onCurrentPaidPlan = !access.isTrial && (access.state === "PAID" || access.state === "GRACE") && access.tier !== "BASIC";
  const [phoneTier, setPhoneTier] = useState<PaidTier>(
    onCurrentPaidPlan && planType === initialType ? (access.tier as PaidTier) : "PREMIUM",
  );
  const phonePlans = tiers.map(({ tier }) => {
    const config = billing.plans[selectedType][tier];
    const monthly = planMonthlyPrice(config, priceCurrency);
    const pricing = getTermPricing(selectedMonths, monthly, termDiscount(billing, selectedMonths), extraDiscounts);
    const usdMonthly = planMonthlyPrice(config, "USD");
    const usdTotal = getTermPricing(selectedMonths, usdMonthly, termDiscount(billing, selectedMonths), extraDiscounts).total;
    return {
      tier,
      name: config.name,
      monthlyLabel: formatPlanPrice(monthly, priceCurrency),
      approxMonthlyLabel: abroadPayingCedis ? approxUsd(usdMonthly) : undefined,
      approxTotalLabel: abroadPayingCedis ? approxUsd(usdTotal) : undefined,
      staffLabel: staffLimitLabel(selectedType, config.staffLimit),
      isCurrent: onCurrentPaidPlan && planType === selectedType && access.tier === tier,
      allFeatures: PLAN_FEATURE_KEYS.every((key) => config.features.includes(key)),
      total: pricing.total,
      subtotal: selectedMonths * monthly,
      savings: pricing.savings,
    };
  });
  const phoneMonthly = planMonthlyPrice(billing.plans[selectedType][phoneTier], priceCurrency);
  const phoneTerms = monthOptions.map((option) => ({
    months: option.months,
    discount: option.discount,
    totalForSelectedTier: getTermPricing(option.months, phoneMonthly, termDiscount(billing, option.months), extraDiscounts).total,
  }));
  const standardFeatures = billing.plans[selectedType].STANDARD.features;
  const premiumFeatures = billing.plans[selectedType].PREMIUM.features;
  const phoneInBoth = [
    ...CORE_SHORT,
    ...PLAN_FEATURE_KEYS.filter((key) => standardFeatures.includes(key) && premiumFeatures.includes(key)).map((key) => PLAN_FEATURE_DETAILS[key].label),
  ];
  const phoneOnlyIn = PLAN_FEATURE_KEYS.filter((key) => standardFeatures.includes(key) !== premiumFeatures.includes(key)).map((key) => ({
    label: PLAN_FEATURE_DETAILS[key].label,
    standard: standardFeatures.includes(key),
    premium: premiumFeatures.includes(key),
  }));
  const phoneCurrentLabel = access.isTrial
    ? "Free trial"
    : access.state === "LOCKED" || access.tier === "BASIC"
      ? "No active plan"
      : billing.plans[planType][access.tier as PaidTier].name;
  const phoneFineprint = `${billingCurrency === "GHS" ? "Pay by Mobile Money, card or bank transfer." : cardNote} One-time payment, no auto-renew. When the term ends you have ${billing.trial.graceDays} ${billing.trial.graceDays === 1 ? "day" : "days"} to renew before paid features lock. Your records are kept.`;
  const manualDetails: ManualPaymentDetails | null = manualRequest
    ? {
        amountLabel: formatCurrency(manualRequest.amount, priceCurrency),
        amountValue: manualRequest.amount.toFixed(2),
        planName: manualRequest.planName,
        network: billing.manualPayment.network,
        momoNumber: billing.manualPayment.momoNumber,
        accountName: billing.manualPayment.accountName,
        reference: manualRequest.reference,
        instructions: billing.manualPayment.instructions,
      }
    : null;

  return (
    <>
    <ManualPaymentDialog open={manualDialogOpen} onOpenChange={setManualDialogOpen} details={manualDetails} />
    <div className="md:hidden">
      <MobilePlans
        currentLabel={phoneCurrentLabel}
        currentNote={current.note}
        state={access.state}
        isTrial={access.isTrial}
        endsAt={access.endsAt}
        graceEndsAt={access.graceEndsAt}
        planType={planType}
        selectedType={selectedType}
        onSelectType={setSelectedType}
        terms={phoneTerms}
        selectedMonths={selectedMonths}
        onSelectMonths={setSelectedMonths}
        plans={phonePlans}
        selectedTier={phoneTier}
        onSelectTier={setPhoneTier}
        inBoth={phoneInBoth}
        onlyIn={phoneOnlyIn}
        promoInput={promoInput}
        onPromoInput={(value) => {
          setPromoInput(value);
          if (appliedPromo) setAppliedPromo(null);
        }}
        onApplyPromo={applyPromo}
        checkingPromo={isCheckingPromo}
        appliedPromo={appliedPromo}
        farmDiscountPercent={farmDiscountPercent}
        fineprint={phoneFineprint}
        format={(value) => formatCurrency(value, priceCurrency)}
        paystackAvailable={paystackAvailable}
        manualPaymentEnabled={manualPaymentEnabled}
        unavailableMessage={paymentUnavailableMessage}
        busy={isUpgrading}
        onPaystack={() => handlePaystackCheckout(phoneTier)}
        onManual={() => handleUpgrade(phoneTier)}
        manualRequest={
          manualRequest ? (
            <PhoneManualRequest
              amount={formatCurrency(manualRequest.amount, priceCurrency)}
              planName={manualRequest.planName}
              rows={[
                ...(billing.manualPayment.network ? [["Network", billing.manualPayment.network] as [string, string]] : []),
                ...(billing.manualPayment.momoNumber ? [["Number", billing.manualPayment.momoNumber] as [string, string]] : []),
                ...(billing.manualPayment.accountName ? [["Account name", billing.manualPayment.accountName] as [string, string]] : []),
              ]}
              instructions={billing.manualPayment.instructions}
              onShowDetails={() => setManualDialogOpen(true)}
            />
          ) : null
        }
      />
    </div>
    <div className="mx-auto hidden max-w-6xl space-y-8 px-0 md:block md:px-3 pt-2 pb-7 md:py-10">
      <section className="rounded-lg border border-fg/10 bg-card/80 p-6 shadow-black/25">
        <p className="text-xs font-medium text-fg">Your current plan</p>
        <div className="mt-4 flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <span className="inline-flex rounded-full border border-fg/[0.08] bg-fg/[0.04] px-4 py-2 text-sm font-medium text-fg">
              {current.label}
            </span>
            {current.timerLabel ? (
              <div className={cn("mt-4 flex w-fit items-center gap-3 rounded-lg border px-4 py-3 font-medium", getTimerTone(timerEnd, now))}>
                <Clock3 className="h-5 w-5" />
                <div>
                  <p className="text-xs opacity-75">{current.timerLabel}</p>
                  <p className="mt-1 text-lg">{formatRemaining(timerEnd, now)}</p>
                </div>
              </div>
            ) : null}
            {current.note ? (
              <p className="mt-3 max-w-2xl text-sm leading-6 text-fg/70">{current.note}</p>
            ) : null}
          </div>
        </div>

        <div className="mt-6 border-t border-fg/10 pt-5">
          <p className="text-xs font-medium text-fg/40">Connected desktop devices</p>
          {devices.length === 0 ? (
            <p className="mt-3 rounded-lg border border-fg/10 bg-fg/5 p-4 text-sm text-fg/70">
              No desktop connected yet.
            </p>
          ) : (
            <div className="mt-3 grid gap-3">
              {devices.map((device) => (
                <div key={device.id} className="flex flex-col gap-2 rounded-lg border border-fg/10 bg-fg/5 p-4 text-sm text-fg/75 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <Monitor className="h-5 w-5 shrink-0 text-fg-3" />
                    <span className="truncate font-medium text-fg">
                      {device.deviceName || device.hardwareId || "Unnamed desktop"}
                    </span>
                  </div>
                  <span className="font-medium text-fg/65">{getDeviceAccessLabel(device)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="space-y-4 rounded-lg border border-fg/10 bg-card/70 p-5">
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-fg/10 bg-fg/[0.04] p-1 sm:w-fit">
          {(["SOLO", "TEAM"] as const).map((type) => {
            const Icon = type === "SOLO" ? User : Users;
            const selected = selectedType === type;
            return (
              <button
                key={type}
                type="button"
                onClick={() => setSelectedType(type)}
                aria-pressed={selected}
                className={cn(
                  "flex items-center justify-center gap-2 rounded-md px-5 py-2.5 text-sm font-medium transition",
                  selected ? "bg-accent font-semibold text-accent-fg shadow-sm" : "text-fg-2 hover:text-fg",
                )}
              >
                <Icon className="h-4 w-4" />
                {type === "SOLO" ? "Solo" : "Team"}
              </button>
            );
          })}
        </div>
        {selectedType !== planType ? (
          <p className="text-sm text-fg">
            You are on {planType === "SOLO" ? "Solo" : "Team"}. Buying a {selectedType === "SOLO" ? "Solo" : "Team"} plan switches your farm to {selectedType === "SOLO" ? "Solo (owner only)" : "Team"}.
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          {monthOptions.map((option) => {
            const selected = selectedMonths === option.months;
            return (
              <button
                key={option.months}
                type="button"
                onClick={() => setSelectedMonths(option.months)}
                aria-pressed={selected}
                className={cn(
                  "min-h-11 rounded-lg border px-4 text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
                  selected
                    ? "border-accent bg-accent font-semibold text-accent-fg"
                    : "border-fg/[0.14] font-medium text-fg-2 hover:border-fg/25 hover:text-fg",
                )}
              >
                {option.months} {option.months === 1 ? "Month" : "Months"}
                {option.discount > 0 ? ` · ${Math.round(option.discount * 100)}% off` : ""}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-3 border-t border-fg/10 pt-4 sm:flex-row sm:items-center">
          <div className="flex-1 sm:max-w-xs">
            <Input
              aria-label="Promo code"
              leading={<Tag className="h-4 w-4" strokeWidth={1.75} />}
              autoCapitalize="characters"
              value={promoInput}
              onChange={(event) => {
                setPromoInput(event.target.value);
                if (appliedPromo) setAppliedPromo(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  // Enter also confirms an IME candidate (Chinese, Japanese, Korean input).
                  // Do not apply the code mid-composition; keyCode 229 covers Safari.
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  applyPromo();
                }
              }}
              placeholder="Promo code"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={applyPromo}
            disabled={!promoInput.trim()}
            isLoading={isCheckingPromo}
            loadingText="Checking"
            className="min-h-12 md:min-h-11"
          >
            Apply code
          </Button>
          <div className="text-sm text-fg">
            {appliedPromo ? <p>{appliedPromo.code}: {appliedPromo.percentOff}% off</p> : null}
            {farmDiscountPercent > 0 ? <p>Your farm has a {farmDiscountPercent}% discount.</p> : null}
          </div>
        </div>
      </section>

      {manualRequest ? (
        <section className="rounded-lg border border-fg/[0.08] bg-fg/[0.04] p-5 text-sm text-yolk">
          <p className="flex items-center gap-2 text-xs font-medium text-fg">
            <Smartphone className="h-4 w-4" /> Pay by Mobile Money
          </p>
          <p className="mt-3 text-base font-medium text-fg">
            Send {formatCurrency(manualRequest.amount, priceCurrency)} for {manualRequest.planName}
          </p>
          <dl className="mt-3 grid gap-2 sm:grid-cols-3">
            {billing.manualPayment.network ? (
              <div><dt className="text-xs text-fg">Network</dt><dd className="font-medium">{billing.manualPayment.network}</dd></div>
            ) : null}
            {billing.manualPayment.momoNumber ? (
              <div><dt className="text-xs text-fg">Number</dt><dd className="font-medium">{billing.manualPayment.momoNumber}</dd></div>
            ) : null}
            {billing.manualPayment.accountName ? (
              <div><dt className="text-xs text-fg">Account name</dt><dd className="font-medium">{billing.manualPayment.accountName}</dd></div>
            ) : null}
          </dl>
          {billing.manualPayment.instructions ? <p className="mt-3 leading-6 text-yolk/90">{billing.manualPayment.instructions}</p> : null}
          <Button variant="outline" size="sm" className="mt-4" onClick={() => setManualDialogOpen(true)}>
            <Copy className="mr-1.5 h-4 w-4" aria-hidden /> Show details to copy
          </Button>
        </section>
      ) : null}

      <section className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {tiers.map((plan) => {
          const planConfig = billing.plans[selectedType][plan.tier];
          const monthly = planMonthlyPrice(planConfig, priceCurrency);
          const pricing = getTermPricing(selectedMonths, monthly, termDiscount(billing, selectedMonths), extraDiscounts);
          const Icon = plan.icon;
          const isCurrent =
            !access.isTrial &&
            (access.state === "PAID" || access.state === "GRACE") &&
            planType === selectedType &&
            access.tier === plan.tier;

          return (
            <div key={plan.tier} className="relative h-full">
              {plan.popular ? (
                <div className="absolute -top-4 left-1/2 z-10 -translate-x-1/2 rounded-full bg-amber-500 px-5 py-1.5 text-xs font-medium text-[#451a03]">
                  All features
                </div>
              ) : null}

              <Card className="relative h-full overflow-hidden rounded-lg border-fg/10 bg-card/75 p-7">
                <CardContent className="flex h-full flex-col gap-7 p-0">
                  <div className="space-y-3">
                    <div className={cn("h-16 w-16 rounded-md bg-tile p-0.5", plan.color, plan.shadow)}>
                      <div className="flex h-full w-full items-center justify-center rounded-md bg-card">
                        <Icon className="h-8 w-8 text-fg" />
                      </div>
                    </div>
                    <div>
                      <h3 className="text-2xl font-medium text-fg">
                        {planConfig.name}
                        {isCurrent ? (
                          <span className="ml-3 align-middle rounded-full border border-fg/[0.08] bg-fg/[0.04] px-3 py-1 text-xs font-medium text-fg">
                            Current
                          </span>
                        ) : null}
                      </h3>
                      <p className="mt-2 text-sm font-medium leading-6 text-fg/70">
                        {staffLimitLabel(selectedType, planConfig.staffLimit)}
                      </p>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-baseline gap-2">
                      <span className="text-4xl font-medium text-fg">{formatPlanPrice(monthly, priceCurrency)}</span>
                      <span className="text-sm font-medium text-fg/60">/ month</span>
                    </div>
                    {abroadPayingCedis ? (
                      <p className="mt-1 text-sm font-medium text-fg/60">
                        {approxUsd(planMonthlyPrice(planConfig, "USD"))} / month
                      </p>
                    ) : null}
                  </div>

                  <ul className="flex-1 space-y-2">
                    {CORE_FEATURES.map((feature) => (
                      <li key={feature} className="flex items-center gap-2 text-sm font-medium text-fg/75">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-fg/[0.04]">
                          <Check className="h-3 w-3 text-fg-3" />
                        </span>
                        {feature}
                      </li>
                    ))}
                    {PLAN_FEATURE_KEYS.map((key) => {
                      const feature = PLAN_FEATURE_DETAILS[key].label;
                      const included = planConfig.features.includes(key);
                      return (
                        <li
                          key={key}
                          className={cn("flex items-center gap-2 text-sm font-medium", included ? "text-fg/75" : "text-fg/35 line-through")}
                        >
                          <span className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-full", included ? "bg-fg/[0.04]" : "bg-fg/5")}>
                            {included ? <Check className="h-3 w-3 text-fg-3" /> : <X className="h-3 w-3 text-fg/40" />}
                          </span>
                          {feature}
                        </li>
                      );
                    })}
                  </ul>

                  <div className="rounded-lg border border-fg/10 bg-fg/5 p-4">
                    <p className="text-xs font-medium text-fg/40">Selected term total</p>
                    <p className="mt-2 text-xl font-medium text-fg">
                      {selectedMonths} {selectedMonths === 1 ? "Month" : "Months"} - {formatCurrency(pricing.total, priceCurrency)}
                    </p>
                    {abroadPayingCedis ? (
                      <p className="mt-0.5 text-sm font-medium text-fg/60">
                        {approxUsd(
                          getTermPricing(selectedMonths, planMonthlyPrice(planConfig, "USD"), termDiscount(billing, selectedMonths), extraDiscounts).total,
                        )}
                      </p>
                    ) : null}
                    {pricing.savings > 0 ? (
                      <p className="mt-1 text-sm font-medium text-fg">
                        {[
                          pricing.discount > 0 ? `${Math.round(pricing.discount * 100)}% term discount` : null,
                          farmDiscountPercent > 0 ? `${farmDiscountPercent}% farm discount` : null,
                          appliedPromo ? `${appliedPromo.percentOff}% promo` : null,
                        ]
                          .filter(Boolean)
                          .join(" + ")}{" "}
                        · save {formatCurrency(pricing.savings, priceCurrency)}
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-3">
                    {paystackAvailable ? (
                    <>
                    <Button
                      onClick={() => handlePaystackCheckout(plan.tier)}
                      isLoading={isUpgrading}
                      loadingText="Opening Paystack..."
                      disabled={isUpgrading}
                      className={cn(
                        "h-14 w-full rounded-lg font-medium",
                        plan.tier === "STANDARD"
                          ? "bg-fg text-page hover:bg-fg/90"
                          : "bg-amber-500 text-[#451a03] hover:bg-amber-400",
                      )}
                    >
                      {isCurrent ? "Renew" : "Pay"} {formatCurrency(pricing.total, priceCurrency)} with Paystack
                    </Button>
                    <p className="text-center text-xs text-fg/50">
                      {cardNote}{" "}
                      {manualPaymentEnabled ? (
                        <button
                          type="button"
                          onClick={() => handleUpgrade(plan.tier)}
                          disabled={isUpgrading}
                          className="font-medium text-fg/70 underline underline-offset-2 hover:text-fg disabled:opacity-50"
                        >
                          Pay manually instead
                        </button>
                      ) : null}
                    </p>
                    </>
                    ) : manualPaymentEnabled ? (
                      <Button
                        onClick={() => handleUpgrade(plan.tier)}
                        isLoading={isUpgrading}
                        loadingText="Submitting..."
                        disabled={isUpgrading}
                        className={cn(
                          "h-14 w-full rounded-lg font-medium",
                          plan.tier === "STANDARD"
                            ? "bg-fg text-page hover:bg-fg/90"
                            : "bg-amber-500 text-[#451a03] hover:bg-amber-400",
                        )}
                      >
                        Pay {formatCurrency(pricing.total, priceCurrency)} by Mobile Money
                      </Button>
                    ) : (
                      <p className="rounded-lg border border-fg/10 bg-fg/5 p-3 text-center text-sm text-fg/70">
                        {paymentUnavailableMessage}
                      </p>
                    )}
                    <p className="text-center text-xs leading-5 text-fg/60">
                      One-time payment of {formatCurrency(pricing.total, priceCurrency)} for {selectedMonths}{" "}
                      {selectedMonths === 1 ? "month" : "months"}. It does not renew automatically. When the term ends you have{" "}
                      {billing.trial.graceDays} {billing.trial.graceDays === 1 ? "day" : "days"} to renew before paid features lock, and your records are kept.{" "}
                      <Link href="/refunds" className="font-medium text-fg/80 underline underline-offset-2 hover:text-fg">
                        Refund policy
                      </Link>
                    </p>
                  </div>
                </CardContent>
              </Card>
            </div>
          );
        })}
      </section>
    </div>
    </>
  );
}
