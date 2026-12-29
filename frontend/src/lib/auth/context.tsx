'use client'

import React, { createContext, useContext, useEffect, useState } from 'react'
import { User, Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase/client'
import { useRouter, usePathname } from 'next/navigation'
import { getApiBaseUrl, invalidateApiCache, setCachedAccessToken } from '@/lib/api'

interface AuthContextType {
  user: User | null
  session: Session | null
  loading: boolean
  role: string | null
  facultyId: number | null
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  loading: true,
  role: null,
  facultyId: null,
  signOut: async () => {},
})

const PUBLIC_ROUTES = ['/login', '/reset-password']

function normalizeRoute(path: string | null | undefined): string {
  if (!path) return '/'
  const trimmed = path.replace(/\/+$/, '')
  return trimmed || '/'
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [role, setRole] = useState<string | null>(null)
  const [facultyId, setFacultyId] = useState<number | null>(null)
  const router = useRouter()
  const pathname = usePathname()

  // 1. Initial Supabase session resolution
  useEffect(() => {
    let isMounted = true
    let lastMeToken: string | null = null
    const apiBase = getApiBaseUrl()

    const syncMeProfile = async (accessToken: string): Promise<boolean> => {
      if (lastMeToken === accessToken) return true
      try {
        const meRes = await fetch(`${apiBase}/auth/me`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        })
        if (meRes.ok && isMounted) {
          lastMeToken = accessToken
          const me = await meRes.json()
          if (me?.role) setRole(me.role)
          if (me && 'faculty_id' in me) setFacultyId(me.faculty_id ?? null)
          return Boolean(me?.role)
        }
      } catch {
        // Caller decides the fallback only after this authoritative check settles.
      }
      return false
    }

    supabase.auth
      .getSession()
      .then(async ({ data: { session: sbSession } }) => {
        if (!isMounted) return
        if (sbSession?.user) {
          setCachedAccessToken(
            sbSession.access_token,
            sbSession.expires_at ? sbSession.expires_at * 1000 : undefined
          )
          setSession(sbSession)
          setUser(sbSession.user)
          const appRole = sbSession.user.app_metadata?.role as string | undefined
          const resolvedFacId = (sbSession.user.app_metadata?.faculty_id as number | undefined) ?? null
          // Never flash a guessed VIEWER role while /auth/me is still resolving.
          setRole(appRole || null)
          setFacultyId(resolvedFacId)
          if (appRole) {
            setLoading(false)
            void syncMeProfile(sbSession.access_token)
          } else {
            const resolved = await syncMeProfile(sbSession.access_token)
            if (isMounted && !resolved) setRole('VIEWER')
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
      })
      .catch(() => {
        if (isMounted) setLoading(false)
      })

    // 2. Listen for Supabase auth state changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, sbSession) => {
      if (event === 'INITIAL_SESSION') return
      if (sbSession?.user) {
        if (event === 'SIGNED_IN') {
          invalidateApiCache()
        }
        setCachedAccessToken(
          sbSession.access_token,
          sbSession.expires_at ? sbSession.expires_at * 1000 : undefined
        )
        setSession(sbSession)
        setUser(sbSession.user)
        const userRole = sbSession.user.app_metadata?.role as string | undefined
        setRole(userRole || null)
        const facId = (sbSession.user.app_metadata?.faculty_id as number | undefined) ?? null
        setFacultyId(facId)
        if (userRole) {
          setLoading(false)
          void syncMeProfile(sbSession.access_token)
        } else {
          setLoading(true)
          void syncMeProfile(sbSession.access_token).then((resolved) => {
            if (!resolved) setRole('VIEWER')
            setLoading(false)
          })
          return
        }
      } else {
        lastMeToken = null
        setCachedAccessToken(null, 0)
        invalidateApiCache()
        setSession(null)
        setUser(null)
        setRole(null)
        setFacultyId(null)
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
      const isPublicRoute = PUBLIC_ROUTES.includes(normalizeRoute(pathname))
      if (!session && !isPublicRoute) {
        router.replace('/login')
      }
    }
  }, [loading, session, pathname, router])

  // 4. Sign-out clears Supabase session and client caches
  const signOut = async () => {
    try {
      await supabase.auth.signOut()
    } catch {
      // ignore
    }
    setCachedAccessToken(null, 0)
    invalidateApiCache()
    document.cookie = 'sb-access-token=; path=/; max-age=0'
    setUser(null)
    setSession(null)
    setRole(null)
    setFacultyId(null)
    router.push('/login')
  }

  return (
    <AuthContext.Provider value={{ user, session, loading, role, facultyId, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
