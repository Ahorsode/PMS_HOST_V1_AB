'use client'

import { useEffect, type ReactNode } from 'react'
import { AnimatePresence, m } from 'framer-motion'
import { AlertTriangle, Loader2, Save } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * A save bar that appears only while there is something to save (or a save
 * is running or failed), instead of being pinned to the page all the time.
 * It also warns before leaving the page with unsaved changes.
 */
export function UnsavedChangesBar({
  isDirty,
  isSaving,
  error,
  message,
  saveDisabled,
  onSave,
  onDiscard,
}: {
  isDirty: boolean
  isSaving: boolean
  /** A failed save, or a reason the form cannot be saved yet. */
  error?: ReactNode
  /** Shown when there are changes and nothing is wrong. */
  message?: ReactNode
  saveDisabled?: boolean
  onSave: () => void
  onDiscard: () => void
}) {
  const visible = isDirty || isSaving || !!error

  useEffect(() => {
    if (!isDirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [isDirty])

  return (
    <AnimatePresence>
      {visible ? (
        <m.div
          role="region"
          aria-label="Unsaved changes"
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 24 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          // Clears the admin sidebar on large screens; full width with safe-area padding on phones.
          className="fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(env(safe-area-inset-bottom),12px)] sm:px-6 lg:left-64"
        >
          <div className="mx-auto flex max-w-3xl flex-col gap-3 rounded-xl border border-zinc-700 bg-zinc-900/95 p-3 shadow-[0_12px_32px_rgba(0,0,0,0.55)] backdrop-blur-xl sm:flex-row sm:items-center sm:justify-between sm:pl-4">
            <div className="min-w-0 text-sm" aria-live="polite">
              {error ? (
                <p className="flex items-start gap-2 font-semibold text-red-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>{error}</span>
                </p>
              ) : (
                message ?? <p className="text-zinc-200">You have unsaved changes.</p>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={onDiscard}
                disabled={isSaving || !isDirty}
                className="h-11 flex-1 rounded-lg border border-zinc-700 px-4 text-sm font-semibold text-zinc-300 transition-colors hover:border-zinc-500 hover:text-white disabled:opacity-50 sm:flex-none"
              >
                Discard
              </button>
              <button
                type="button"
                onClick={onSave}
                disabled={isSaving || !isDirty || saveDisabled}
                className={cn(
                  'inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-accent px-5 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none',
                )}
              >
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
                {isSaving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        </m.div>
      ) : null}
    </AnimatePresence>
  )
}
