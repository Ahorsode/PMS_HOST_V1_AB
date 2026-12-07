'use client'

import React from 'react';
import { Bird, ShieldAlert } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { cn } from '@/lib/utils';
import { g } from '@/components/ui/graphite';

export type DeathSource = 'active' | 'quarantine';

interface DeathSourceDialogProps {
  isOpen: boolean;
  /** How many birds are being recorded as dead. */
  count: number;
  /** Birds still in the main flock. */
  activeCount: number;
  /** Birds in quarantine (isolation) for this flock. */
  quarantineCount: number;
  saving?: boolean;
  onChoose: (source: DeathSource) => void;
  onCancel: () => void;
}

const nf = (n: number) => n.toLocaleString();
const birds = (n: number) => `${nf(n)} ${n === 1 ? 'bird' : 'birds'}`;

/**
 * The last step before deaths are saved: did these birds die in the active
 * flock or in quarantine? Each answer takes them off a different count.
 */
export function DeathSourceDialog({
  isOpen,
  count,
  activeCount,
  quarantineCount,
  saving = false,
  onChoose,
  onCancel,
}: DeathSourceDialogProps) {
  const options: {
    source: DeathSource;
    icon: React.ElementType;
    title: string;
    available: number;
    note: string;
  }[] = [
    {
      source: 'active',
      icon: Bird,
      title: 'Active flock',
      available: activeCount,
      note: `${birds(activeCount)} in the flock now`,
    },
    {
      source: 'quarantine',
      icon: ShieldAlert,
      title: 'Quarantine',
      available: quarantineCount,
      note: quarantineCount > 0 ? `${birds(quarantineCount)} in quarantine now` : 'No birds in quarantine',
    },
  ];

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && !saving && onCancel()}
      title="Where did they die?"
      description={`Recording ${birds(count)} as dead`}
    >
      <div className="space-y-3 pb-2">
        <ul className="space-y-2">
          {options.map(({ source, icon: Icon, title, available, note }) => {
            const tooMany = count > available;
            return (
              <li key={source}>
                <button
                  type="button"
                  disabled={saving || tooMany}
                  onClick={() => onChoose(source)}
                  className={cn(
                    g.tile,
                    g.focus,
                    'flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-raised disabled:cursor-not-allowed disabled:opacity-50',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg',
                      source === 'active' ? 'bg-accent/10 text-accent' : 'bg-yolk/10 text-yolk',
                    )}
                  >
                    <Icon className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('block text-sm font-medium', g.text)}>{title}</span>
                    <span className={cn('block text-xs', g.secondary)}>
                      {tooMany && available > 0 ? `Only ${birds(available)} here` : note}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <button type="button" onClick={onCancel} disabled={saving} className={cn(g.buttonQuiet, 'w-full')}>
          {saving ? 'Saving…' : 'Go back'}
        </button>
      </div>
    </Dialog>
  );
}
