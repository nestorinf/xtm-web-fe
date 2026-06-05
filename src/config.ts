const stripWrappingQuotes = (value: string) => value.replace(/^['"]+|['"]+$/g, '')

const normalizeApiBase = (value: string) => {
  const trimmed = stripWrappingQuotes(String(value || '').trim())
  if (!trimmed) return '/api'
  return trimmed.replace(/\/+$/, '')
}

const joinUrlPath = (base: string, segment: string) => {
  const cleanBase = normalizeApiBase(base)
  const cleanSegment = segment.startsWith('/') ? segment : `/${segment}`
  return `${cleanBase}${cleanSegment}`.replace(/\/+$/, '')
}

const appendGatewayNamespace = (base: string, namespace: string) => {
  const normalized = normalizeApiBase(base)
  if (normalized.endsWith(`/${namespace}`)) return normalized
  if (normalized.endsWith('/api')) return joinUrlPath(normalized, namespace)
  return normalized
}

const GATEWAY_API_URL = normalizeApiBase(import.meta.env.VITE_API_URL || '/api')

export const API_URL = normalizeApiBase(appendGatewayNamespace(GATEWAY_API_URL, 'bk'))
export const AUTH_API_URL = normalizeApiBase(appendGatewayNamespace(GATEWAY_API_URL, 'auth'))

const normalizeUrlBase = (value: string, fallback: string) => {
  const trimmed = stripWrappingQuotes(String(value || '').trim())
  if (!trimmed) return fallback
  return trimmed.replace(/\/+$/, '')
}

const fallbackSocketOrigin =
  typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost:3200'

export const NOTIFICATION_API_URL = normalizeApiBase(
  appendGatewayNamespace(GATEWAY_API_URL, 'notification')
)
export const NOTIFICATION_SOCKET_URL = normalizeUrlBase(
  import.meta.env.VITE_NOTIFICATIONS_SOCKET_URL || import.meta.env.VITE_NOTIFICATION_SOCKET_URL || fallbackSocketOrigin,
  fallbackSocketOrigin
)
export const NOTIFICATION_SOCKET_PATH = String(
  import.meta.env.VITE_NOTIFICATIONS_SOCKET_PATH || import.meta.env.VITE_NOTIFICATION_SOCKET_PATH || '/socket.io'
)

const maybeRewriteLocalhostForRemoteClient = (rawUrl: string) => {
  if (typeof window === 'undefined') return rawUrl
  try {
    const parsed = new URL(rawUrl, window.location.origin)
    const isLocalhostTarget =
      parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1'
    const browserHost = window.location.hostname
    const browserIsRemoteHost =
      browserHost !== 'localhost' && browserHost !== '127.0.0.1' && browserHost !== '::1'
    if (isLocalhostTarget && browserIsRemoteHost) {
      parsed.hostname = browserHost
      return parsed.toString().replace(/\/+$/, '')
    }
  } catch {
    // keep raw url
  }
  return rawUrl
}

export const NOTIFICATION_SOCKET_RUNTIME_URL = maybeRewriteLocalhostForRemoteClient(NOTIFICATION_SOCKET_URL)

export const getApiUrl = (endpoint: string) => {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
  const cleanEndpoint = path.startsWith('/api/') ? path.replace('/api', '') : path

  // Do not use URL(base, path) here with leading slash endpoints:
  // it can drop "/api" from base (e.g. ".../api" + "/auth" => ".../auth").
  // String concatenation keeps the intended backend prefix.
  return `${API_URL}${cleanEndpoint}`
}

export const getAuthApiUrl = (endpoint: string) => {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
  let cleanEndpoint = path.startsWith('/api/') ? path.replace('/api', '') : path
  if (AUTH_API_URL.endsWith('/auth') && cleanEndpoint.startsWith('/auth/')) {
    cleanEndpoint = cleanEndpoint.replace('/auth', '')
  }
  return `${AUTH_API_URL}${cleanEndpoint}`
}

export const getNotificationApiUrl = (endpoint: string) => {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`
  const cleanEndpoint = path.startsWith('/api/') ? path.replace('/api', '') : path
  return `${NOTIFICATION_API_URL}${cleanEndpoint}`
}
