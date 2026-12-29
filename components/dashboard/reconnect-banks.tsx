"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ChevronRight, Unplug } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { connectionMessage, needsReconnect, type ConnectionHealth } from "@/lib/connection-status"

interface BankConnection {
  id: string
  account_name: string | null
  institution_name: string | null
  connection: ConnectionHealth
}

// A bank whose access lapses silently stops importing, so ask before that happens
export function ReconnectBanks() {
  const [banks, setBanks] = useState<BankConnection[]>([])

  useEffect(() => {
    let cancelled = false
    fetch("/api/connected-accounts")
      .then(res => (res.ok ? res.json() : []))
      .then((all: BankConnection[]) => {
        if (!cancelled) setBanks(all.filter(b => needsReconnect(b.connection?.status)))
      })
      .catch(error => console.error("Error checking bank connections:", error))
    return () => { cancelled = true }
  }, [])

  return banks.map(bank => (
    <Link key={bank.id} href="/accounts" className="block">
      <Card className="rounded-xl transition-colors hover:bg-muted/50 active:bg-muted">
        <CardContent className="flex items-center gap-3 p-4">
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600">
            <Unplug className="h-4 w-4" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium">{bank.institution_name || bank.account_name || "Bank account"}</p>
            <p className="text-xs text-muted-foreground">{connectionMessage(bank.connection)}</p>
          </div>
          <ChevronRight className="h-4 w-4 text-muted-foreground flex-shrink-0" />
        </CardContent>
      </Card>
    </Link>
  ))
}
