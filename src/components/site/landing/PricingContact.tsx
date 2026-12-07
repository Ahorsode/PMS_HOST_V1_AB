import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { ContactRow, contactRows, type LandingContact } from './ContactRows';
import { MobileSectionHead } from './MobileSections';

/** What every farm gets, listed where the price cards used to be. */
const included = [
  'Egg, feed and mortality logging',
  'Houses, flocks and quarantine',
  'Sales, customers and suppliers',
  'Inventory and feed formulation',
  'Finance, reports and analytics',
  'Staff accounts with their own permissions',
];

/**
 * The pricing section without price cards: the free trial, what is included,
 * and every way to reach us for plans and prices.
 */
export function PricingContact({ contact, trialDays }: { contact: LandingContact; trialDays: number }) {
  const rows = contactRows(contact);
  const intro = `Every new farm gets all features free for ${trialDays} days. For plans and prices, get in touch and we will help you pick what fits your farm and your team.`;

  return (
    <>
      {/* Phones */}
      <div className="md:hidden">
        <MobileSectionHead label="Pricing" title={`Try everything free for ${trialDays} days.`}>
          {intro}
        </MobileSectionHead>
        <ul className="mt-5 space-y-2">
          {rows.map((row, index) => (
            <li key={row.key}>
              <ContactRow row={row} primary={index === 0} />
            </li>
          ))}
        </ul>
        <div className="mt-5 rounded-2xl border border-ql-line bg-ql-surface px-4 py-3 font-ql-sans">
          <p className="font-ql-mono text-[10px] uppercase tracking-[0.08em] text-ql-muted">Every farm gets</p>
          <ul className="mt-2 space-y-2">
            {included.map((item) => (
              <li key={item} className="flex items-start gap-2.5 text-[13px] text-ql-text">
                <Check aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ql-mint" strokeWidth={2.5} />
                {item}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Tablet and desktop */}
      <div className="hidden md:block">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-lg font-extrabold uppercase tracking-[0.2em] text-emerald-300 sm:text-xl">Pricing</p>
          <h2 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl">Try everything free for {trialDays} days.</h2>
          <p className="mt-4 text-base text-white/65 sm:text-lg">{intro}</p>
        </div>

        <div className="mx-auto mt-12 grid max-w-5xl gap-6 lg:grid-cols-[1.1fr_0.9fr]">
          <div className="rounded-3xl border border-emerald-400/30 bg-gradient-to-br from-emerald-500/15 via-[#0a1510] to-[#0a1510] p-8">
            <h3 className="text-xl font-bold">Talk to us about plans and prices</h3>
            <p className="mt-2 text-sm text-white/65">We reply on WhatsApp, by phone and by email.</p>
            <ul className="mt-6 space-y-3">
              {rows.map((row) => (
                <li key={row.key}>
                  <a
                    href={row.href}
                    target={row.external ? '_blank' : undefined}
                    rel={row.external ? 'noopener noreferrer' : undefined}
                    className="group flex items-center gap-4 rounded-2xl border border-white/10 bg-black/20 px-5 py-4 transition-colors hover:border-emerald-400/40 hover:bg-emerald-500/[0.08]"
                  >
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-400/10 text-emerald-300">
                      <row.icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold uppercase tracking-wider text-white/50">{row.label}</span>
                      <span className="block truncate text-base font-bold text-white">{row.value}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-sm font-bold text-emerald-300">
                      {row.action}
                      <ArrowUpRight aria-hidden="true" className="h-4 w-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-3xl border border-white/10 bg-[#0a1510]/70 p-8">
            <h3 className="text-xl font-bold">Every farm gets</h3>
            <ul className="mt-6 space-y-3">
              {included.map((item) => (
                <li key={item} className="flex items-start gap-3 text-sm text-white/80">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-400/15 text-emerald-300">
                    <Check aria-hidden="true" className="h-3 w-3" strokeWidth={2.5} />
                  </span>
                  {item}
                </li>
              ))}
            </ul>
            <p className="mt-6 border-t border-white/10 pt-5 text-sm text-white/55">
              Works on phone and desktop. Sign in with your phone number or Google.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
