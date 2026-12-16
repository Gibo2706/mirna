import { useState } from 'react';
import { BarChart3, CalendarRange, Home, MoreHorizontal, Plus, Target } from 'lucide-react';
import { matchPath, NavLink, Outlet, useLocation } from 'react-router';
import type { FinanceSnapshot } from '@/domain/types';
import { cn } from '@/lib/cn';
import { QuickAddSheet } from '@/features/transactions/QuickAddSheet';

const nav = [
  { to: '/', label: 'Početna', icon: Home, end: true },
  { to: '/month', label: 'Mesec', icon: CalendarRange },
  { to: '/goals', label: 'Ciljevi', icon: Target },
  { to: '/forecast', label: 'Prognoza', icon: BarChart3 },
  { to: '/more', label: 'Više', icon: MoreHorizontal },
];

const quickAddRoutes = ['/', '/month'] as const;

export const AppShell = ({ snapshot }: { snapshot: FinanceSnapshot }) => {
  const location = useLocation();
  const [quickAddLocationKey, setQuickAddLocationKey] = useState<string | null>(null);
  const showQuickAdd = quickAddRoutes.some((path) =>
    matchPath({ path, end: true }, location.pathname),
  );
  const quickAddOpen = showQuickAdd && quickAddLocationKey === location.key;

  return (
    <>
      <nav
        aria-label="Glavna navigacija"
        className="fixed inset-x-0 bottom-0 z-40 border-t bg-surface pb-[env(safe-area-inset-bottom)] md:sticky md:top-0 md:bottom-auto md:border-t-0 md:border-b md:pb-0"
      >
        <div className="mx-auto flex h-17 max-w-lg items-center justify-evenly md:h-18 md:max-w-6xl md:justify-start md:gap-1 md:px-8 lg:gap-3">
          <div className="mr-5 hidden items-center gap-2.5 text-xl font-extrabold tracking-tight md:flex lg:mr-10">
            <img src="/app-icon.svg" width="34" height="34" alt="" />
            Mirna
          </div>
          {nav.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  'flex h-full min-w-11 flex-col items-center justify-center gap-1 border-t-2 text-xs font-semibold transition-colors md:flex-row md:gap-2 md:border-t-0 md:border-b-2 md:px-2 md:text-sm lg:px-3',
                  isActive
                    ? 'border-accent font-extrabold text-accent'
                    : 'border-transparent text-muted hover:text-foreground',
                )
              }
            >
              <Icon size={21} strokeWidth={2} className="md:hidden lg:block lg:size-[18px]" />
              {label}
            </NavLink>
          ))}
          {showQuickAdd ? (
            <button
              className="flex size-11 shrink-0 items-center justify-center gap-2 rounded-full bg-accent text-white transition-colors hover:brightness-105 active:scale-95 md:ml-auto md:w-auto md:rounded-xl md:px-4 md:text-sm md:font-bold dark:text-background"
              onClick={() => setQuickAddLocationKey(location.key)}
              aria-label="Dodaj transakciju"
            >
              <Plus size={24} className="md:size-5" />
              <span className="hidden md:inline">
                Dodaj<span className="hidden lg:inline"> transakciju</span>
              </span>
            </button>
          ) : null}
        </div>
      </nav>
      <Outlet />
      <QuickAddSheet
        open={quickAddOpen}
        onOpenChange={(open) => setQuickAddLocationKey(open ? location.key : null)}
        snapshot={snapshot}
      />
    </>
  );
};
