// Recent charges worth a second look: new recurring charges, possible double
// charges, and unusually large ones. Like subscriptions, these are worked out
// from transaction history on every read, so nothing is stored.

import {
  buildSubscriptionViews,
  CADENCES,
  detectStreams,
  EXCLUDED_CATEGORIES,
  HABIT_CATEGORIES,
  merchantKey,
  merchantName,
  type SubscriptionDecision,
  type SubscriptionTransaction,
} from "@/lib/subscriptions"

export type ChargeAlertKind = "duplicate" | "after-cancel" | "price-increase" | "above-usual" | "new-merchant" | "new-recurring"

export interface ChargeAlert {
  id: string // stable, so a dismissed alert stays dismissed
  kind: ChargeAlertKind
  merchant: string
  amount: number
  date: string
  // The amount to compare with: previous price or previous highest charge
  previousAmount: number | null
}

export type AlertTransaction = SubscriptionTransaction & {
  bank?: string | null
  plaid_details?: { pending?: boolean | null } | null
}

const RECENT_DAYS = 14
const DUPLICATE_MIN = 10
const NEW_MERCHANT_MIN = 200
const ABOVE_USUAL_MIN = 100
const ABOVE_USUAL_RATIO = 2
const ABOVE_USUAL_HISTORY = 3
// A bank needs this much history before a merchant can be called new
const MIN_HISTORY_DAYS = 90
// A recurring charge counts as new if it started within this many days
const NEW_RECURRING_DAYS = 120
const PAIR_AMOUNT_TOLERANCE = 0.05

const DAY_MS = 24 * 60 * 60 * 1000
const toDay = (date: string) => Date.parse(date.slice(0, 10)) / DAY_MS

interface Row {
  tx: AlertTransaction
  key: string
  day: number
  amount: number
}

export function detectChargeAlerts(
  transactions: AlertTransaction[],
  decisions: SubscriptionDecision[],
  todayDate = new Date()
): ChargeAlert[] {
  const today = Date.UTC(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()) / DAY_MS
  const isRecent = (day: number) => today - day <= RECENT_DAYS

  const bankStart = new Map<string, number>()
  const charges = new Map<string, Row[]>()
  const refunds = new Map<string, Row[]>()
  for (const tx of transactions) {
    if (tx.deleted) continue
    const day = toDay(tx.date)
    const bank = tx.bank || ""
    bankStart.set(bank, Math.min(bankStart.get(bank) ?? day, day))

    if (tx.hidden || (tx.personal_finance_category && EXCLUDED_CATEGORIES.has(tx.personal_finance_category))) continue
    const amount = Math.abs(Number(tx.amount))
    const key = merchantKey(merchantName(tx))
    if (!amount || key.length < 2) continue
    const byMerchant = tx.transaction_type === "credit" ? refunds : charges
    const row = { tx, key, day, amount }
    const rows = byMerchant.get(key)
    if (rows) rows.push(row)
    else byMerchant.set(key, [row])
  }
  const hasHistory = (row: Row) => row.day - bankStart.get(row.tx.bank || "")! >= MIN_HISTORY_DAYS

  const alerts: ChargeAlert[] = []
  const add = (kind: ChargeAlertKind, row: Row, previousAmount: number | null = null) => alerts.push({
    id: `${kind}:${row.tx.id}`,
    kind,
    merchant: merchantName(row.tx),
    amount: row.amount,
    date: row.tx.date.slice(0, 10),
    previousAmount,
  })

  const decidedKeys = new Set(decisions.map(d => d.merchant_key))
  const streams = detectStreams(transactions, todayDate)

  for (const [key, rows] of charges) {
    rows.sort((a, b) => a.day - b.day || a.tx.id.localeCompare(b.tx.id))
    // Regular charges have their own alerts; their price isn't a surprise
    const recurringIds = new Set(streams.filter(s => s.merchantKey === key).flatMap(s => s.charges.map(c => c.id)))

    rows.forEach((row, i) => {
      if (!isRecent(row.day)) return
      const before = rows.slice(0, i)

      // A pending charge can sit beside its posted copy for a day, so wait for both to post
      const twin = before.find(b =>
        b.amount === row.amount && (b.tx.bank || "") === (row.tx.bank || "") && row.day - b.day <= 1 &&
        !b.tx.plaid_details?.pending && !row.tx.plaid_details?.pending
      )
      const refunded = refunds.get(key)?.some(r => r.amount === row.amount && r.day >= row.day)
      if (twin && row.amount >= DUPLICATE_MIN && !refunded) return add("duplicate", row)

      if (before.length === 0) {
        if (row.amount >= NEW_MERCHANT_MIN && hasHistory(row)) add("new-merchant", row)
        return
      }
      const highest = Math.max(...before.map(b => b.amount))
      if (
        before.length >= ABOVE_USUAL_HISTORY && !recurringIds.has(row.tx.id) &&
        row.amount >= ABOVE_USUAL_MIN && row.amount >= highest * ABOVE_USUAL_RATIO
      ) add("above-usual", row, highest)
    })

    // Two matching charges a month apart, before there are enough to call it a subscription
    if (rows.length === 2 && !decidedKeys.has(key)) {
      const [first, second] = rows
      const monthApart = Math.abs(second.day - first.day - CADENCES.monthly.days) <= CADENCES.monthly.tolerance
      const sameAmount = Math.abs(second.amount - first.amount) <= second.amount * PAIR_AMOUNT_TOLERANCE
      const habit = HABIT_CATEGORIES.has(second.tx.personal_finance_category || "")
      if (isRecent(second.day) && monthApart && sameAmount && !habit && hasHistory(first)) add("new-recurring", second)
    }
  }

  const rowById = new Map([...charges.values()].flat().map(row => [row.tx.id, row]))
  // One alert per merchant per day is enough
  const alerted = new Set(alerts.map(a => `${a.merchant}|${a.date}`))
  // Views pair each decision with its own plan when a merchant bills several
  for (const sub of buildSubscriptionViews(streams, decisions)) {
    const latest = rowById.get(sub.charges[0]?.id)
    const first = rowById.get(sub.charges[sub.charges.length - 1]?.id)
    if (!latest || !first || !isRecent(latest.day) || alerted.has(`${merchantName(latest.tx)}|${latest.tx.date.slice(0, 10)}`)) continue

    if (sub.chargedAfterCancel) {
      add("after-cancel", latest)
    } else if (sub.status === "review") {
      if (today - first.day <= NEW_RECURRING_DAYS && hasHistory(first)) add("new-recurring", latest)
    } else if (sub.status === "tracked" && sub.priceChange && sub.priceChange.to > sub.priceChange.from && isRecent(toDay(sub.priceChange.since))) {
      add("price-increase", latest, sub.priceChange.from)
    }
  }

  return alerts.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
}
