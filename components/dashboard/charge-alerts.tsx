"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { PrivateAmount } from "@/components/private-amount"
import { useCachedData } from "@/hooks/use-cached-data"
import { storage } from "@/lib/capacitor"
import type { ChargeAlert } from "@/lib/charge-alerts"
import { fetchSubscriptions, SUBSCRIPTIONS_CACHE_KEY } from "@/lib/subscriptions"
import { parseLocalDate } from "@/lib/transaction-display"

const DISMISSED_KEY = "dismissed-charge-alerts"
const MAX_SHOWN = 3
// Alerts only cover recent charges, so old dismissals can be dropped
const MAX_DISMISSED = 200

function reason({ kind, previousAmount }: ChargeAlert) {
  const previous = <PrivateAmount amount={previousAmount ?? 0} />
  switch (kind) {
    case "duplicate": return "Possible double charge"
    case "after-cancel": return "Charged after you cancelled"
    case "price-increase": return <>Price went up from {previous}</>
    case "above-usual": return <>Your highest there before was {previous}</>
    case "new-merchant": return "Large first charge from this merchant"
    case "new-recurring": return "New recurring charge"
  }
}

// Recent charges to check: new subscriptions, double charges and unusual amounts
export function ChargeAlerts() {
  const { data } = useCachedData(SUBSCRIPTIONS_CACHE_KEY, fetchSubscriptions)
  // null until loaded, so dismissed alerts don't flash up first
  const [dismissed, setDismissed] = useState<string[] | null>(null)

  useEffect(() => {
    storage.get(DISMISSED_KEY)
      .then(saved => setDismissed(saved ? JSON.parse(saved) : []))
      .catch(() => setDismissed([]))
  }, [])

  // Data cached before this feature has no alerts
  const alerts = (data?.alerts || []).filter(a => dismissed && !dismissed.includes(a.id))
  if (alerts.length === 0) return null

  const dismiss = (id: string) => {
    const next = [...(dismissed || []), id].slice(-MAX_DISMISSED)
    setDismissed(next)
    storage.set(DISMISSED_KEY, JSON.stringify(next)).catch(error => console.error("Error saving dismissed alert:", error))
  }

  return (
    <Card className="rounded-xl">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Charges to check</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 pb-4">
        {alerts.slice(0, MAX_SHOWN).map(alert => (
          <div key={alert.id} className="flex items-center gap-2">
            <Link href="/transactions" className="flex-1 min-w-0">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="font-medium truncate">{alert.merchant}</span>
                <PrivateAmount amount={alert.amount} className="tabular-nums flex-shrink-0" />
              </div>
              <p className="text-xs text-muted-foreground">
                {parseLocalDate(alert.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · {reason(alert)}
              </p>
            </Link>
            <Button variant="ghost" size="icon" aria-label={`Dismiss ${alert.merchant} alert`} onClick={() => dismiss(alert.id)}>
              <X className="h-4 w-4 text-muted-foreground" />
            </Button>
          </div>
        ))}
        {alerts.length > MAX_SHOWN && (
          <p className="text-xs text-muted-foreground">{alerts.length - MAX_SHOWN} more</p>
        )}
      </CardContent>
    </Card>
  )
}
