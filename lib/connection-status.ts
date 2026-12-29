// Some banks (Citi, Chase, Capital One and others) expire an app's access after a
// set time, often a year. Work out which connections need the user to sign in again.

export type ConnectionStatus = "ok" | "expiring" | "expired" | "unknown"

export interface ConnectionHealth {
  status: ConnectionStatus
  // When the bank's consent runs out; null when the bank doesn't set a date
  expiresAt: string | null
}

export const EXPIRY_WARNING_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const LOGIN_REQUIRED = "ITEM_LOGIN_REQUIRED"

interface PlaidItemInfo {
  consent_expiration_time?: string | null
  error?: { error_code?: string } | null
}

export function healthFromItem(item: PlaidItemInfo, now: Date = new Date()): ConnectionHealth {
  const expiresAt = item.consent_expiration_time || null
  if (item.error?.error_code === LOGIN_REQUIRED) return { status: "expired", expiresAt }
  if (!expiresAt) return { status: "ok", expiresAt }

  const msLeft = new Date(expiresAt).getTime() - now.getTime()
  if (msLeft <= 0) return { status: "expired", expiresAt }
  return { status: msLeft <= EXPIRY_WARNING_DAYS * DAY_MS ? "expiring" : "ok", expiresAt }
}

// Outages and rate limits also throw, and signing in again doesn't fix those
export function healthFromError(error: any): ConnectionHealth {
  const expired = error?.response?.data?.error_code === LOGIN_REQUIRED
  return { status: expired ? "expired" : "unknown", expiresAt: null }
}

export const needsReconnect = (status: ConnectionStatus) => status === "expiring" || status === "expired"

export function connectionMessage({ status, expiresAt }: ConnectionHealth, now: Date = new Date()): string | null {
  if (status === "expired") return "Stopped syncing. Reconnect to resume."
  if (status !== "expiring" || !expiresAt) return null
  const days = Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / DAY_MS)
  return `Access expires in ${days} day${days === 1 ? "" : "s"}. Reconnect to keep syncing.`
}
