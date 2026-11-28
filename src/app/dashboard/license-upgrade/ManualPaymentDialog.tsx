"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";

export type ManualPaymentDetails = {
  /** Formatted for reading, e.g. "GHS 470.00". */
  amountLabel: string;
  /** What gets copied for the amount: digits only, ready to paste into a MoMo prompt. */
  amountValue: string;
  planName: string;
  network: string;
  momoNumber: string;
  accountName: string;
  /** What the farm puts as the payment reference (its farm name). */
  reference: string;
  instructions: string;
};

/** Copies text, falling back to a hidden textarea where the Clipboard API is unavailable (e.g. plain http). */
async function copyText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the textarea fallback.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** Shows "Copied" on the field that was just copied, for two seconds. */
function useCopied() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  const copy = async (key: string, text: string) => {
    const ok = await copyText(text);
    if (!ok) return false;
    setCopied(key);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 2000);
    return true;
  };
  return { copied, copy };
}

function DetailRow({
  label,
  value,
  copyValue,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copyValue?: string;
  copied: boolean;
  onCopy?: (text: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <dt className="text-xs text-fg-2">{label}</dt>
        <dd className="mt-0.5 break-words text-base font-semibold text-fg">{value}</dd>
      </div>
      {onCopy ? (
        <button
          type="button"
          onClick={() => onCopy(copyValue ?? value)}
          aria-label={copied ? `${label} copied` : `Copy ${label.toLowerCase()}`}
          className={cn(
            "flex h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
            copied
              ? "border-accent/40 bg-accent/10 text-accent"
              : "border-fg/[0.12] text-fg-2 hover:bg-fg/[0.06] hover:text-fg",
          )}
        >
          {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Mobile Money payment details in a popup, each with a copy button, shown
 * after a farm asks to pay manually.
 */
export function ManualPaymentDialog({
  open,
  onOpenChange,
  details,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  details: ManualPaymentDetails | null;
}) {
  const { copied, copy } = useCopied();
  const [copyFailed, setCopyFailed] = useState(false);

  if (!details) return null;

  const handleCopy = async (key: string, text: string) => {
    const ok = await copy(key, text);
    setCopyFailed(!ok);
  };

  const allDetails = [
    `Amount: ${details.amountLabel}`,
    details.network ? `Network: ${details.network}` : null,
    `MoMo number: ${details.momoNumber}`,
    details.accountName ? `Account name: ${details.accountName}` : null,
    details.reference ? `Reference: ${details.reference}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <Dialog
      isOpen={open}
      onOpenChange={onOpenChange}
      title="Pay by Mobile Money"
      description={`Send ${details.amountLabel} for ${details.planName}.`}
      footer={
        <>
          <Button variant="outline" onClick={() => handleCopy("all", allDetails)}>
            {copied === "all" ? <Check className="mr-1.5 h-4 w-4" aria-hidden /> : <Copy className="mr-1.5 h-4 w-4" aria-hidden />}
            {copied === "all" ? "Copied" : "Copy all details"}
          </Button>
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        </>
      }
    >
      <dl className="divide-y divide-fg/[0.08] rounded-xl border border-fg/[0.08] px-4">
        <DetailRow
          label="Amount"
          value={details.amountLabel}
          copyValue={details.amountValue}
          copied={copied === "amount"}
          onCopy={(text) => handleCopy("amount", text)}
        />
        {details.network ? <DetailRow label="Network" value={details.network} copied={false} /> : null}
        <DetailRow
          label="MoMo number"
          value={details.momoNumber}
          copyValue={details.momoNumber.replace(/\s+/g, "")}
          copied={copied === "number"}
          onCopy={(text) => handleCopy("number", text)}
        />
        {details.accountName ? (
          <DetailRow
            label="Account name"
            value={details.accountName}
            copied={copied === "name"}
            onCopy={(text) => handleCopy("name", text)}
          />
        ) : null}
        {details.reference ? (
          <DetailRow
            label="Reference"
            value={details.reference}
            copied={copied === "reference"}
            onCopy={(text) => handleCopy("reference", text)}
          />
        ) : null}
      </dl>

      {copyFailed ? (
        <p role="alert" className="mt-3 text-sm text-red-400">
          Could not copy. Press and hold the detail to copy it instead.
        </p>
      ) : null}

      <p className="mt-4 text-sm leading-6 text-fg-2">
        {details.instructions || "Send the amount by Mobile Money, then contact us so we can activate your plan."}
      </p>
      <p className="mt-2 text-sm leading-6 text-fg-2">
        Your plan starts once we confirm the payment. These details stay on this page if you close this window.
      </p>
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </Dialog>
  );
}
