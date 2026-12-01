'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition, type ElementType, type ReactNode } from 'react'
import {
  Activity,
  BarChart3,
  CreditCard,
  Gauge,
  LayoutDashboard,
  Loader2,
  LogOut,
  Megaphone,
  Menu,
  Monitor,
  Server,
  Settings,
  ShieldCheck,
  Tags,
  Ticket,
  UserCog,
  UsersRound,
  X,
} from 'lucide-react'
import { logoutAdmin } from '@/lib/actions/admin-login-actions'
import { cn } from '@/lib/utils'
import { adminCan, ADMIN_ROLE_DETAILS, isAdminRole, type AdminPermission } from '@/lib/admin/admin-permissions'

type NavItem = { href: string; label: string; icon: ElementType; permission: AdminPermission }

/** Grouped so thirteen pages stay scannable in a sidebar or a phone menu. */
const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Farms',
    items: [
      { href: '/admin', label: 'Overview', icon: LayoutDashboard, permission: 'farms.view' },
      { href: '/admin/farms', label: 'Farms', icon: Server, permission: 'farms.view' },
      { href: '/admin/users', label: 'Users', icon: UsersRound, permission: 'farms.view' },
      { href: '/admin/usage', label: 'Usage', icon: BarChart3, permission: 'farms.view' },
      { href: '/admin/messages', label: 'Messages', icon: Megaphone, permission: 'farms.view' },
    ],
  },
  {
    label: 'Money',
    items: [
      { href: '/admin/payments', label: 'Payments', icon: CreditCard, permission: 'payments.manage' },
      { href: '/admin/licenses', label: 'Desktop licenses', icon: Monitor, permission: 'payments.manage' },
      { href: '/admin/plans', label: 'Plans & Pricing', icon: Tags, permission: 'pricing.manage' },
      { href: '/admin/promos', label: 'Promo codes', icon: Ticket, permission: 'pricing.manage' },
    ],
  },
  {
    label: 'System',
    items: [
      { href: '/admin/settings', label: 'Settings', icon: Settings, permission: 'settings.manage' },
      { href: '/admin/system', label: 'System status', icon: Gauge, permission: 'settings.manage' },
      { href: '/admin/admins', label: 'Admins', icon: UserCog, permission: 'admins.manage' },
      { href: '/admin/activity', label: 'Activity', icon: Activity, permission: 'farms.view' },
    ],
  },
]

// Overview is /admin itself; every other item also covers its sub-pages.
function isActiveHref(pathname: string, href: string) {
  return href === '/admin' ? pathname === '/admin' : pathname === href || pathname.startsWith(`${href}/`)
}

function Brand() {
  return (
    <Link href="/admin" className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-400/25 bg-emerald-500/10 text-emerald-300">
        <ShieldCheck className="h-5 w-5" />
      </span>
      <span className="flex flex-col leading-tight">
        <span className="text-sm font-bold tracking-tight text-white">Poultry Ledger</span>
        <span className="text-xs font-medium text-emerald-300/80">Admin console</span>
      </span>
    </Link>
  )
}

function NavLinks({ groups, pathname, onNavigate }: { groups: typeof NAV_GROUPS; pathname: string; onNavigate?: () => void }) {
  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <div key={group.label}>
          <p className="px-3 pb-1.5 text-xs font-medium text-zinc-500">{group.label}</p>
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon
              const active = isActiveHref(pathname, item.href)
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'group flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 lg:min-h-10',
                      active ? 'bg-emerald-500/15 text-emerald-100' : 'text-zinc-400 hover:bg-white/5 hover:text-white',
                    )}
                  >
                    <Icon className={cn('h-4 w-4 shrink-0', active ? 'text-emerald-300' : 'text-zinc-500 group-hover:text-zinc-300')} />
                    <span className="truncate">{item.label}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}

function AccountFooter({ adminName, adminRole, onNavigate }: { adminName?: string; adminRole?: string; onNavigate?: () => void }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  function handleLogout() {
    startTransition(async () => {
      try {
        const result = await logoutAdmin()
        router.push(result?.redirectTo || '/admin/login')
        router.refresh()
      } catch {
        router.push('/admin/login')
      }
    })
  }

  return (
    <div className="flex items-center gap-2 border-t border-zinc-800/80 pt-3">
      {adminName ? (
        <Link
          href="/admin/account"
          onClick={onNavigate}
          title="Your account: password, two-step sign-in, sessions"
          className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-lg px-3 hover:bg-white/5"
        >
          <span className="truncate text-sm font-bold text-white">{adminName}</span>
          <span className="truncate text-xs text-zinc-500">{isAdminRole(adminRole) ? ADMIN_ROLE_DETAILS[adminRole].label : 'Signed in'}</span>
        </Link>
      ) : (
        <span className="flex-1" />
      )}
      <button
        type="button"
        onClick={handleLogout}
        disabled={isPending}
        aria-label="Sign out"
        title="Sign out"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-zinc-700 text-zinc-300 transition-colors hover:border-red-500/40 hover:bg-red-950/40 hover:text-red-200 disabled:opacity-60"
      >
        {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
      </button>
    </div>
  )
}

/**
 * The admin console frame. Large screens get a fixed sidebar; phones and
 * tablets get a slim top bar naming the current page and a menu button that
 * opens the same grouped list as a drawer.
 */
export default function AdminShell({ adminName, adminRole, children }: { adminName?: string; adminRole?: string; children: ReactNode }) {
  const pathname = usePathname()
  const [menuOpen, setMenuOpen] = useState(false)
  const drawerRef = useRef<HTMLDivElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)

  const groups = NAV_GROUPS.map((group) => ({ ...group, items: group.items.filter((item) => adminCan(adminRole, item.permission)) })).filter(
    (group) => group.items.length > 0,
  )
  const currentLabel =
    groups.flatMap((group) => group.items).find((item) => isActiveHref(pathname, item.href))?.label ??
    (pathname.startsWith('/admin/account') ? 'Your account' : 'Admin console')

  // Close the menu after navigating.
  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  // While the drawer is open: lock page scroll, close on Escape, keep focus inside.
  useEffect(() => {
    if (!menuOpen) return
    const button = menuButtonRef.current
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    drawerRef.current?.querySelector<HTMLElement>('a, button')?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        return
      }
      if (event.key !== 'Tab' || !drawerRef.current) return
      const focusable = Array.from(drawerRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', onKey)
      button?.focus({ preventScroll: true })
    }
  }, [menuOpen])

  // The login screen renders its own full-page layout; no console frame there.
  if (pathname.startsWith('/admin/login')) return <>{children}</>

  return (
    <>
      {/* Sidebar: large screens */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-zinc-800/80 bg-zinc-950 lg:flex">
        <div className="px-4 pb-4 pt-5">
          <Brand />
        </div>
        <nav aria-label="Admin" className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pb-4">
          <NavLinks groups={groups} pathname={pathname} />
        </nav>
        <div className="px-3 pb-4">
          <AccountFooter adminName={adminName} adminRole={adminRole} />
        </div>
      </aside>

      {/* Top bar: phones and tablets */}
      <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-zinc-800/80 bg-zinc-950/90 px-3 backdrop-blur-xl lg:hidden">
        <button
          ref={menuButtonRef}
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls="admin-menu"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-zinc-300 hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
        >
          <Menu className="h-5 w-5" />
        </button>
        <p className="min-w-0 flex-1 truncate text-base font-semibold text-white">{currentLabel}</p>
        <Link
          href="/admin"
          aria-label="Admin overview"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-emerald-300 hover:bg-white/5"
        >
          <ShieldCheck className="h-5 w-5" />
        </Link>
      </header>

      {/* Drawer: phones and tablets */}
      {menuOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden" role="presentation">
          <div className="absolute inset-0 bg-black/70" onClick={() => setMenuOpen(false)} aria-hidden />
          <div
            ref={drawerRef}
            id="admin-menu"
            role="dialog"
            aria-modal="true"
            aria-label="Admin menu"
            className="absolute inset-y-0 left-0 flex w-[min(20rem,85vw)] flex-col border-r border-zinc-800 bg-zinc-950 pb-[env(safe-area-inset-bottom)] shadow-[8px_0_32px_rgba(0,0,0,0.5)] motion-safe:animate-[admin-drawer-in_180ms_cubic-bezier(0.22,1,0.36,1)]"
          >
            <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-4">
              <Brand />
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Close menu"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/5 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav aria-label="Admin" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
              <NavLinks groups={groups} pathname={pathname} onNavigate={() => setMenuOpen(false)} />
            </nav>
            <div className="px-3 pb-4">
              <AccountFooter adminName={adminName} adminRole={adminRole} onNavigate={() => setMenuOpen(false)} />
            </div>
          </div>
        </div>
      ) : null}

      <div className="lg:pl-64">{children}</div>
    </>
  )
}
