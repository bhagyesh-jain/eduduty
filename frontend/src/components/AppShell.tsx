'use client'

import React from 'react'
import { usePathname } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { useAuth } from '@/lib/auth/context'
import { Sidebar } from '@/components/Sidebar'
import { MobileNav } from '@/components/MobileNav'

const PUBLIC_ROUTES = ['/login', '/reset-password']

function normalizePath(path: string | null | undefined): string {
  if (!path) return '/'
  const trimmed = path.replace(/\/+$/, '')
  return trimmed || '/'
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const { session, loading, role } = useAuth()

  const normPath = normalizePath(pathname)
  const isPublicRoute = PUBLIC_ROUTES.includes(normPath)

  if (isPublicRoute) {
    return <main className="min-h-screen flex-1 min-w-0">{children}</main>
  }

  if (loading || !session || !role) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-background p-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground text-lg font-bold shadow-sm">
            E
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span>{loading || (session && !role) ? 'Verifying session...' : 'Redirecting to sign in...'}</span>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-screen w-full flex-col md:flex-row">
      <MobileNav />
      <Sidebar className="w-64 flex-shrink-0 hidden md:flex" />
      <main className="flex-1 min-w-0 p-4 sm:p-6 md:p-8">{children}</main>
    </div>
  )
}
