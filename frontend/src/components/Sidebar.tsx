"use client"

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Sun, Moon, LogOut, User as UserIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth/context';
import { getFilteredNavLinks } from '@/lib/nav';

function normalizePath(path: string | null | undefined): string {
  if (!path) return '/';
  const trimmed = path.replace(/\/+$/, '');
  return trimmed || '/';
}

export function Sidebar({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const { user, role, signOut } = useAuth();

  useEffect(() => {
    setMounted(true);
  }, []);

  const normPath = normalizePath(pathname);
  if (normPath === '/login' || normPath === '/reset-password') {
    return null;
  }

  const navLinks = getFilteredNavLinks(role);
  const activeHref = navLinks
    .filter(({ href }) => normPath === href || normPath.startsWith(href + '/'))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  return (
    <aside
      aria-label="Sidebar navigation"
      className={cn(
        "border-r bg-sidebar md:sticky md:top-0 md:h-screen flex flex-col overflow-hidden",
        className
      )}
    >
      <div className="shrink-0 px-5 pt-5 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground text-lg font-bold shadow-sm shrink-0">
            E
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold tracking-tight leading-none">
              EduDuty
            </h2>
            <p className="text-xs text-muted-foreground mt-1 truncate">
              MST Operations Portal
            </p>
          </div>
        </div>
      </div>

      <nav aria-label="Primary navigation" className="flex-1 min-h-0 overflow-y-auto px-3 py-1 space-y-1">
        {navLinks.map(({ href, label, icon: Icon }) => {
          const active = href === activeHref;
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                active
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="shrink-0 p-4 border-t space-y-2 bg-sidebar">
        {user && (
          <div className="px-2 py-1.5 flex items-center gap-2 text-xs text-muted-foreground border-b pb-2 mb-2">
            <UserIcon className="h-4 w-4 shrink-0" />
            <div className="overflow-hidden min-w-0">
              <p className="font-medium text-foreground text-xs truncate">{user.email}</p>
              <p className="text-[10px] text-muted-foreground capitalize truncate">
                {role ? role.replace(/_/g, ' ') : 'User'}
              </p>
            </div>
          </div>
        )}
        {mounted && (
          <Button
            variant="outline"
            className="w-full justify-start gap-2"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            Toggle Theme
          </Button>
        )}
        {user && (
          <Button
            variant="ghost"
            className="w-full justify-start gap-2 text-destructive hover:text-destructive hover:bg-destructive/10"
            onClick={() => signOut()}
          >
            <LogOut className="h-4 w-4" />
            Sign Out
          </Button>
        )}
      </div>
    </aside>
  );
}
