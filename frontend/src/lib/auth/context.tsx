'use client'

import React, { createContext, useContext, useEffect, useState } from 'react'
import { User, Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase/client'
import { useRouter, usePathname } from 'next/navigation'
import { getApiBaseUrl, invalidateApiCache, setCachedAccessToken } from '@/lib/api'

export interface DemoAccount {
  email: string
  name: string
  role: string
  description: string
}

interface AuthContextType {
  user: User | null
  session: Session | null
  loading: boolean
  role: string | null
  facultyId: number | null
  signOut: () => Promise<void>
  loginWithDemo: (email: string) => Promise<void>
  demoAuthAvailable: boolean
  demoAccounts: DemoAccount[]
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  loading: true,
  role: null,
  facultyId: null,
  signOut: async () => {},
  loginWithDemo: async () => {},
  demoAuthAvailable: false,
  demoAccounts: [],
})

const PUBLIC_ROUTES = ['/login']
const AUTH_STATUS_CACHE_KEY = 'eduduty_auth_status'

interface StoredDemoSession {
  access_token: string
  expires_at: number
  user: {
    id: string
    email: string
    faculty_id?: number | null
    user_metadata?: {
      name?: string
      role?: string
      faculty_id?: number | null
    }
  }
  role: string
}

let cachedAuthStatus: { demo_auth_enabled: boolean; demo_accounts: DemoAccount[] } | null = null

function readValidDemoSession(): StoredDemoSession | null {
  if (typeof window === 'undefined') return null
  try {
    const stored = localStorage.getItem('eduduty_auth_session')
    if (!stored) return null
    const parsed = JSON.parse(stored) as StoredDemoSession
    if (parsed?.access_token && parsed?.expires_at && parsed.expires_at > Date.now()) {
      return parsed
    }
    localStorage.removeItem('eduduty_auth_session')
  } catch {
    // ignore corrupted local storage
  }
  return null
}

function buildDemoSessionObj(parsed: StoredDemoSession): Session {
  return {
    access_token: parsed.access_token,
    token_type: 'bearer',
    expires_in: Math.floor((parsed.expires_at - Date.now()) / 1000),
    expires_at: parsed.expires_at,
    user: parsed.user,
  } as unknown as Session
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [role, setRole] = useState<string | null>(null)
  const [facultyId, setFacultyId] = useState<number | null>(null)
  const [demoAuthAvailable, setDemoAuthAvailable] = useState(false)
  const [demoAccounts, setDemoAccounts] = useState<DemoAccount[]>([])
  const router = useRouter()
  const pathname = usePathname()

  // 1. Fetch authentication status only on /login (and cache it in memory + sessionStorage)
  useEffect(() => {
    if (pathname !== '/login') return

    if (cachedAuthStatus) {
      setDemoAuthAvailable(Boolean(cachedAuthStatus.demo_auth_enabled))
      setDemoAccounts(cachedAuthStatus.demo_accounts || [])
      return
    }

    if (typeof window !== 'undefined') {
      try {
        const cached = sessionStorage.getItem(AUTH_STATUS_CACHE_KEY)
        if (cached) {
          const parsed = JSON.parse(cached)
          cachedAuthStatus = parsed
          setDemoAuthAvailable(Boolean(parsed.demo_auth_enabled))
          setDemoAccounts(parsed.demo_accounts || [])
          return
        }
      } catch {
        // ignore sessionStorage error
      }
    }

    let cancelled = false
    fetch(`${getApiBaseUrl()}/auth/status`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          cachedAuthStatus = data
          try {
            sessionStorage.setItem(AUTH_STATUS_CACHE_KEY, JSON.stringify(data))
          } catch {
            // ignore storage quota errors
          }
          setDemoAuthAvailable(Boolean(data.demo_auth_enabled))
          setDemoAccounts(data.demo_accounts || [])
        }
      })
      .catch(() => {
        // Backend not reachable yet or offline
      })

    return () => {
      cancelled = true
    }
  }, [pathname])

  // 2. Initial session resolution (synchronously hydrate valid demo session first)
  useEffect(() => {
    let isMounted = true
    let lastMeToken: string | null = null
    const apiBase = getApiBaseUrl()
    const demo = readValidDemoSession()

    const syncMeProfile = async (accessToken: string) => {
      if (lastMeToken === accessToken) return
      lastMeToken = accessToken
      try {
        const meRes = await fetch(`${apiBase}/auth/me`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
        if (meRes.ok && isMounted) {
          const me = await meRes.json()
          if (me?.role) setRole(me.role)
          if (me && 'faculty_id' in me) setFacultyId(me.faculty_id ?? null)
        }
      } catch {
        // Fallback to authoritative app_metadata claims if backend is unreachable during boot
      }
    }

    if (demo) {
      setCachedAccessToken(demo.access_token, demo.expires_at)
      setUser(demo.user as unknown as User)
      setSession(buildDemoSessionObj(demo))
      setRole(demo.role)
      const facId = demo.user?.faculty_id ?? demo.user?.user_metadata?.faculty_id ?? null
      setFacultyId(facId)
      setLoading(false)
    } else {
      // Check Supabase native session only when no active demo session exists
      supabase.auth.getSession().then(async ({ data: { session: sbSession } }) => {
        if (!isMounted) return
        if (sbSession?.user) {
          setCachedAccessToken(
            sbSession.access_token,
            sbSession.expires_at ? sbSession.expires_at * 1000 : undefined
          )
          setSession(sbSession)
          setUser(sbSession.user)
          const appRole = sbSession.user.app_metadata?.role as string | undefined
          const resolvedRole = appRole || 'VIEWER'
          const resolvedFacId = (sbSession.user.app_metadata?.faculty_id as number | undefined) ?? null
          setRole(resolvedRole)
          setFacultyId(resolvedFacId)
          if (appRole) {
            setLoading(false)
            void syncMeProfile(sbSession.access_token)
          } else {
            await syncMeProfile(sbSession.access_token)
            if (isMounted) setLoading(false)
          }
          return
        }

        setCachedAccessToken(null, 0)
        setSession(null)
        setUser(null)
        setRole(null)
        setFacultyId(null)
        setLoading(false)
      }).catch(() => {
        if (isMounted) setLoading(false)
      })
    }

    // Listen for Supabase auth state changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, sbSession) => {
      if (event === 'INITIAL_SESSION') return
      if (sbSession?.user) {
        if (event === 'SIGNED_IN') {
          localStorage.removeItem('eduduty_auth_session')
          invalidateApiCache()
        }
        setCachedAccessToken(
          sbSession.access_token,
          sbSession.expires_at ? sbSession.expires_at * 1000 : undefined
        )
        setSession(sbSession)
        setUser(sbSession.user)
        const userRole = (sbSession.user.app_metadata?.role as string | undefined) || 'VIEWER'
        setRole(userRole)
        const facId = (sbSession.user.app_metadata?.faculty_id as number | undefined) ?? null
        setFacultyId(facId)
        void syncMeProfile(sbSession.access_token)
      } else {
        // If not an active demo session, clear state
        if (!readValidDemoSession()) {
          lastMeToken = null
          setCachedAccessToken(null, 0)
          invalidateApiCache()
          setSession(null)
          setUser(null)
          setRole(null)
          setFacultyId(null)
        }
      }
      setLoading(false)
    })

    return () => {
      isMounted = false
      subscription.unsubscribe()
    }
  }, [])

  // 3. Protected route guard
  useEffect(() => {
    if (!loading) {
      const isPublicRoute = PUBLIC_ROUTES.includes(pathname)
      if (!session && !isPublicRoute) {
        router.push('/login')
      }
    }
  }, [loading, session, pathname, router])

  // 4. Sign-in with development demo account (strictly calls server /auth/demo-login)
  const loginWithDemo = async (email: string) => {
    const res = await fetch(`${getApiBaseUrl()}/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err?.detail?.error?.message ?? err?.detail ?? 'Demo login failed')
    }

    const data = await res.json()
    const demoSession: StoredDemoSession = {
      access_token: data.access_token,
      expires_at: Date.now() + (data.expires_in * 1000),
      user: {
        id: data.user.id,
        email: data.user.email,
        faculty_id: data.user.faculty_id ?? null,
        user_metadata: {
          name: data.user.name,
          role: data.user.role,
          faculty_id: data.user.faculty_id ?? null,
        },
      },
      role: data.user.role,
    }

    invalidateApiCache()
    setCachedAccessToken(data.access_token, demoSession.expires_at)
    localStorage.setItem('eduduty_auth_session', JSON.stringify(demoSession))
    document.cookie = `sb-access-token=${data.access_token}; path=/; max-age=${data.expires_in}; SameSite=Lax`

    setUser(demoSession.user as unknown as User)
    setSession(buildDemoSessionObj(demoSession))
    setRole(data.user.role)
    setFacultyId(data.user.faculty_id ?? null)
    router.push('/dashboard')
  }

  // 5. Sign-out clears both Supabase and demo sessions
  const signOut = async () => {
    try {
      await supabase.auth.signOut()
    } catch {
      // ignore
    }
    setCachedAccessToken(null, 0)
    invalidateApiCache()
    localStorage.removeItem('eduduty_auth_session')
    document.cookie = 'sb-access-token=; path=/; max-age=0'
    setUser(null)
    setSession(null)
    setRole(null)
    setFacultyId(null)
    router.push('/login')
  }

  return (
    <AuthContext.Provider value={{ user, session, loading, role, facultyId, signOut, loginWithDemo, demoAuthAvailable, demoAccounts }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
