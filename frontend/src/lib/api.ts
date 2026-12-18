import { supabase } from '@/lib/supabase/client'

export interface ApiFetchOptions extends RequestInit {
  /** Bypass client-side GET cache and force a fresh network request */
  bypassCache?: boolean
}

const FRESH_TTL_MS = 30_000 // 30 seconds fresh
const STALE_TTL_MS = 5 * 60_000 // 5 minutes stale-while-revalidate

interface CacheEntry {
  data: unknown
  status: number
  timestamp: number
}

const jsonCache = new Map<string, CacheEntry>()
const inFlightGets = new Map<string, Promise<Response>>()
let cacheEpoch = 0

let cachedAccessToken: string | null = null
let cachedTokenExpiresAt = 0 // ms epoch

/**
 * Resolve the backend API base URL cleanly, avoiding localhost IPv6 delays when
 * accessing via 127.0.0.1 while preserving NEXT_PUBLIC_API_URL in production.
 */
export function getApiBaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_API_URL
  if (envUrl) {
    return envUrl.replace(/\/$/, '')
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname
    if (host === '127.0.0.1' || host === 'localhost') {
      return `http://${host}:8000`
    }
  }
  return 'http://127.0.0.1:8000'
}

/**
 * Update the lightweight in-memory access token cache (called by AuthProvider).
 */
export function setCachedAccessToken(token: string | null, expiresAtMs?: number | null): void {
  cachedAccessToken = token
  cachedTokenExpiresAt = token ? (expiresAtMs ?? Date.now() + 55 * 60_000) : 0
}

/**
 * Normalize an API endpoint to a canonical cache key (e.g. "/dashboard/stats").
 */
function normalizeEndpoint(endpoint: string): string {
  if (endpoint.startsWith('http')) return endpoint
  const clean = endpoint.replace(/^\/api(?=\/|$)/, '')
  return clean.startsWith('/') ? clean : `/${clean}`
}

/**
 * Read a cached JSON payload for a GET endpoint if present and within maxAgeMs.
 */
export function getCachedJson<T = unknown>(endpoint: string, maxAgeMs: number = STALE_TTL_MS): T | null {
  const key = normalizeEndpoint(endpoint)
  const entry = jsonCache.get(key)
  if (!entry) return null
  const age = Date.now() - entry.timestamp
  if (age > STALE_TTL_MS) {
    jsonCache.delete(key)
    return null
  }
  if (age > maxAgeMs) return null
  return entry.data as T
}

/**
 * Manually store a JSON payload in the client-side GET cache.
 */
export function setCachedJson<T = unknown>(endpoint: string, data: T): void {
  const key = normalizeEndpoint(endpoint)
  jsonCache.set(key, {
    data,
    status: 200,
    timestamp: Date.now(),
  })
}

/**
 * Invalidate cached GET responses (and matching in-flight GETs), optionally scoped by prefix.
 */
export function invalidateApiCache(prefix?: string): void {
  cacheEpoch += 1
  if (!prefix) {
    jsonCache.clear()
    inFlightGets.clear()
    return
  }
  const normPrefix = normalizeEndpoint(prefix)
  for (const key of Array.from(jsonCache.keys())) {
    if (key.startsWith(normPrefix)) {
      jsonCache.delete(key)
    }
  }
  for (const key of Array.from(inFlightGets.keys())) {
    if (key.startsWith(normPrefix)) {
      inFlightGets.delete(key)
    }
  }
}

function buildJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/**
 * Retrieve current valid access token from in-memory cache, stored demo session, or Supabase session.
 */
export async function getAccessToken(): Promise<string | null> {
  // 1. Fast in-memory token cache
  if (cachedAccessToken && (cachedTokenExpiresAt === 0 || cachedTokenExpiresAt > Date.now() + 5000)) {
    return cachedAccessToken
  }

  // 2. Synchronous localStorage demo session check before hitting Supabase client
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem('eduduty_auth_session')
      if (stored) {
        const parsed = JSON.parse(stored)
        if (parsed?.access_token && parsed?.expires_at && parsed.expires_at > Date.now()) {
          setCachedAccessToken(parsed.access_token, parsed.expires_at)
          return parsed.access_token as string
        } else {
          localStorage.removeItem('eduduty_auth_session')
        }
      }
    } catch {
      // storage parsing error
    }
  }

  // 3. Fallback to native Supabase session
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (session?.access_token) {
      setCachedAccessToken(
        session.access_token,
        session.expires_at ? session.expires_at * 1000 : undefined
      )
      return session.access_token
    }
  } catch {
    // Supabase client error or unreachable
  }

  return null
}

async function prepareFetchArgs(endpoint: string, options: ApiFetchOptions) {
  const token = await getAccessToken()
  const headers = new Headers(options.headers || {})

  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json')
  }

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  const normalized = normalizeEndpoint(endpoint)
  const url = endpoint.startsWith('http') ? endpoint : `${getApiBaseUrl()}${normalized}`
  const fetchOptions: ApiFetchOptions = { ...options, headers }
  delete fetchOptions.bypassCache
  return { url, cacheKey: normalized, fetchOptions: fetchOptions as RequestInit }
}

function executeInFlightGet(url: string, cacheKey: string, fetchOptions: RequestInit): Promise<Response> {
  const existing = inFlightGets.get(cacheKey)
  if (existing) {
    return existing.then((res) => res.clone())
  }

  const epochAtStart = cacheEpoch
  const promise = (async () => {
    const res = await fetch(url, fetchOptions)
    if (res.ok) {
      const contentType = res.headers.get('content-type') || ''
      if (contentType.includes('application/json')) {
        try {
          const data = await res.clone().json()
          if (epochAtStart === cacheEpoch) {
            jsonCache.set(cacheKey, {
              data,
              status: res.status,
              timestamp: Date.now(),
            })
          }
        } catch {
          // Non-JSON body; skip JSON cache
        }
      }
    }
    return res
  })().finally(() => {
    if (inFlightGets.get(cacheKey) === promise) {
      inFlightGets.delete(cacheKey)
    }
  })

  inFlightGets.set(cacheKey, promise)
  return promise.then((res) => res.clone())
}

/**
 * Centralized, authenticated API fetch client with GET SWR caching & in-flight deduplication.
 * Attaches Bearer JWT token, sets standard headers, and normalizes API paths.
 */
export async function apiFetch(endpoint: string, options: ApiFetchOptions = {}): Promise<Response> {
  const method = (options.method || 'GET').toUpperCase()
  const isGet = method === 'GET'
  const bypass = Boolean(options.bypassCache || options.cache === 'no-store' || options.signal)
  const cacheKey = normalizeEndpoint(endpoint)

  if (isGet && !bypass) {
    const entry = jsonCache.get(cacheKey)
    if (entry) {
      const age = Date.now() - entry.timestamp
      if (age < FRESH_TTL_MS) {
        return buildJsonResponse(entry.data, entry.status)
      }
      if (age < STALE_TTL_MS) {
        // Stale-while-revalidate: serve stale immediately and refresh in background
        if (!inFlightGets.has(cacheKey)) {
          void prepareFetchArgs(endpoint, options)
            .then(({ url, fetchOptions }) => executeInFlightGet(url, cacheKey, fetchOptions))
            .catch(() => {})
        }
        return buildJsonResponse(entry.data, entry.status)
      }
      jsonCache.delete(cacheKey)
    }
  }

  const { url, fetchOptions } = await prepareFetchArgs(endpoint, options)

  if (isGet && !options.signal) {
    return executeInFlightGet(url, cacheKey, fetchOptions)
  }

  const response = await fetch(url, fetchOptions)

  // Automatically invalidate GET cache after any mutating request
  if (!isGet && method !== 'HEAD') {
    invalidateApiCache()
  }

  return response
}

/**
 * Extract clean, human-readable error messages from FastAPI responses.
 * Handles { detail: string }, { detail: { error: { message } } }, and raw status codes.
 */
export async function getApiErrorMessage(res: Response, fallback = `Request failed (HTTP ${res.status})`): Promise<string> {
  try {
    const data = await res.json()
    if (typeof data?.detail === 'string') return data.detail
    if (Array.isArray(data?.detail)) {
      return data.detail.map((e: { msg?: string }) => e.msg || JSON.stringify(e)).join(', ')
    }
    if (data?.detail?.error?.message) return data.detail.error.message
    if (data?.error?.message) return data.error.message
    if (data?.message) return data.message
    return fallback
  } catch {
    return fallback
  }
}

/**
 * Fetch an API endpoint with auth, throw a clean Error on failure, and return parsed JSON.
 */
export async function apiFetchJson<T = unknown>(endpoint: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase()
  const bypass = Boolean(options.bypassCache || options.cache === 'no-store' || options.signal)

  if (method === 'GET' && !bypass) {
    const cacheKey = normalizeEndpoint(endpoint)
    const entry = jsonCache.get(cacheKey)
    if (entry) {
      const age = Date.now() - entry.timestamp
      if (age < FRESH_TTL_MS) {
        return entry.data as T
      }
      if (age < STALE_TTL_MS) {
        if (!inFlightGets.has(cacheKey)) {
          void prepareFetchArgs(endpoint, options)
            .then(({ url, fetchOptions }) => executeInFlightGet(url, cacheKey, fetchOptions))
            .catch(() => {})
        }
        return entry.data as T
      }
      jsonCache.delete(cacheKey)
    }
  }

  const res = await apiFetch(endpoint, options)
  if (!res.ok) {
    throw new Error(await getApiErrorMessage(res))
  }
  return res.json() as Promise<T>
}

/**
 * Open or download an authenticated binary file (PDF / Excel) via Bearer JWT fetch + Blob URL.
 */
export async function openAuthenticatedFile(endpoint: string, downloadFilename?: string): Promise<void> {
  const res = await apiFetch(endpoint, { bypassCache: true })
  if (!res.ok) {
    throw new Error(await getApiErrorMessage(res))
  }
  const blob = await res.blob()
  const blobUrl = URL.createObjectURL(blob)
  if (downloadFilename) {
    const a = document.createElement('a')
    a.href = blobUrl
    a.download = downloadFilename
    document.body.appendChild(a)
    a.click()
    a.remove()
  } else {
    window.open(blobUrl, '_blank', 'noopener,noreferrer')
  }
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
}
