'use client'

import { useCallback, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Repeat, Tags } from "lucide-react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { createClient } from "@/lib/supabase/client"
import { TransactionsTable } from "@/components/transactions-table"
import type { Transaction, Category } from "@/lib/transaction-display"
import { SyncButton } from "@/components/sync-button"
import { Skeleton } from "@/components/ui/skeleton"
import { PullToRefresh } from "@/components/pull-to-refresh"
import { useAppData, CACHE_KEYS } from "@/contexts/app-data-context"
import { useCachedData } from "@/hooks/use-cached-data"
import { fetchAllRows } from "@/lib/supabase/fetch-all"
import { isMissingTagTables, type Tag } from "@/lib/tags"
import { searchOlderTransactions, TRANSACTION_COLUMNS, type TransactionFilters } from "@/lib/transaction-search"

// The page opens with this many recent transactions; searching looks through all of them
const RECENT_LIMIT = 1000

// Tags and which transactions carry them. Separate from the transactions
// query so the page still loads before migrations/add-tags.sql has run.
async function loadTags(supabase: any, userId: string) {
  const empty = { tags: [] as Tag[], byTransaction: new Map<string, string[]>(), available: false }
  const { data: tags, error } = await supabase
    .from("tags")
    .select("id, name, color, target_amount")
    .eq("user_id", userId)
    .order("name")
  if (error) {
    if (!isMissingTagTables(error)) console.error("Error loading tags:", error)
    return empty
  }
  try {
    const links = await fetchAllRows<{ transaction_id: string; tag_id: string }>((from, to) =>
      supabase
        .from("transaction_tags")
        .select("transaction_id, tag_id")
        .eq("user_id", userId)
        .order("transaction_id")
        .order("tag_id")
        .range(from, to)
    )
    const byTransaction = new Map<string, string[]>()
    for (const l of links) {
      ;(byTransaction.get(l.transaction_id) || byTransaction.set(l.transaction_id, []).get(l.transaction_id)!).push(l.tag_id)
    }
    return { tags: (tags || []) as Tag[], byTransaction, available: true }
  } catch (linkError) {
    console.error("Error loading transaction tags:", linkError)
    return { ...empty, tags: (tags || []) as Tag[], available: true }
  }
}

// Account names by Plaid account id
async function loadAccountNames(supabase: any, userId: string) {
  const { data } = await supabase
    .from("account_balances")
    // `*` so custom_name is picked up once its migration has run
    .select("*")
    .eq("user_id", userId)
    .not("plaid_account_id", "is", null)
  return new Map<string, string>((data || []).map((a: any) => [a.plaid_account_id, a.custom_name || a.account_name]))
}

interface TransactionsPageData {
  transactions: Transaction[]
  // Whether there are more transactions than the recent ones loaded here
  hasOlder?: boolean
  categories: Category[]
  tags: Tag[]
  // false until migrations/add-tags.sql has run
  tagsAvailable: boolean
}

export default function TransactionsPage() {
  const router = useRouter()
  const appData = useAppData()

  const fetchTransactions = useCallback(async (): Promise<TransactionsPageData | null> => {
    const supabase = createClient()

    const { data: { user }, error: userError } = await supabase.auth.getUser()
    if (userError || !user) {
      router.push("/auth/login")
      return null
    }

    const [transactionsResult, categoriesResult, accountNames, tagData] = await Promise.all([
      // `*` rather than a column list so plaid_details is included once its
      // migration has run, without breaking the page before then
      supabase
        .from("transactions")
        .select(TRANSACTION_COLUMNS)
        .eq("user_id", user.id)
        .or("deleted.is.null,deleted.eq.false")
        .order("date", { ascending: false })
        .limit(RECENT_LIMIT),

      supabase
        .from("categories")
        .select("*")
        .eq("user_id", user.id)
        .order("name"),

      loadAccountNames(supabase, user.id),

      loadTags(supabase, user.id),
    ])

    return {
      hasOlder: (transactionsResult.data || []).length === RECENT_LIMIT,
      transactions: (transactionsResult.data || []).map((tx: any) => ({
        ...tx,
        account_name: tx.plaid_account_id ? accountNames.get(tx.plaid_account_id) || null : null,
        tag_ids: tagData.byTransaction.get(tx.id) || [],
      })) as Transaction[],
      categories: categoriesResult.data || [],
      tags: tagData.tags,
      tagsAvailable: tagData.available,
    }
  }, [router])

  const { data, loading, refreshing, refresh, mutate } = useCachedData(CACHE_KEYS.transactions, fetchTransactions)

  // Older transactions matching the current search, kept apart from the recent ones
  const [older, setOlder] = useState<Transaction[]>([])
  const [olderStatus, setOlderStatus] = useState<"idle" | "loading" | "failed">("idle")
  const searchIdRef = useRef(0)
  const dataRef = useRef(data)
  dataRef.current = data

  // null when no search or filter is on
  const handleFiltersChange = useCallback(async (filters: TransactionFilters | null) => {
    const searchId = ++searchIdRef.current
    const current = dataRef.current
    if (!filters || !current || current.hasOlder === false || current.transactions.length === 0) {
      setOlder([])
      setOlderStatus("idle")
      return
    }
    setOlderStatus("loading")
    try {
      const supabase = createClient()
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error("Not signed in")
      const [accountNames, tagData] = await Promise.all([loadAccountNames(supabase, user.id), loadTags(supabase, user.id)])
      const before = current.transactions.reduce((min, tx) => (tx.date < min ? tx.date : min), current.transactions[0].date)
      const matches = await searchOlderTransactions(supabase, user.id, filters, before, {
        categories: current.categories,
        tags: tagData.tags,
        tagsByTransaction: tagData.byTransaction,
        accountNames,
      })
      // A newer search has started since
      if (searchId !== searchIdRef.current) return
      setOlder(matches)
      setOlderStatus("idle")
    } catch (error) {
      if (searchId !== searchIdRef.current) return
      console.error("Error searching older transactions:", error)
      setOlder([])
      setOlderStatus("failed")
    }
  }, [])

  const transactions = useMemo(() => {
    const recent = data?.transactions || []
    if (older.length === 0) return recent
    const loaded = new Set(recent.map(tx => tx.id))
    return [...recent, ...older.filter(tx => !loaded.has(tx.id))]
  }, [data?.transactions, older])

  const handleTransactionsChange = useCallback(
    (updater: (transactions: Transaction[]) => Transaction[]) => {
      mutate(prev => ({ ...prev, transactions: updater(prev.transactions) }))
      setOlder(updater)
    },
    [mutate]
  )

  const handleCategoriesChange = useCallback(
    (updater: (categories: Category[]) => Category[]) =>
      mutate(prev => ({ ...prev, categories: updater(prev.categories) })),
    [mutate]
  )

  const handleTagsChange = useCallback(
    (updater: (tags: Tag[]) => Tag[]) =>
      mutate(prev => ({ ...prev, tags: updater(prev.tags || []) })),
    [mutate]
  )

  // Tag totals on the Tags page refetch the next time it's shown
  const handleTagDataChanged = useCallback(
    () => appData.markStale([CACHE_KEYS.tags]),
    [appData.markStale]
  )

  // Budgets, dashboard and subscriptions refetch the next time they're shown
  const handleBudgetDataChanged = useCallback(
    () => appData.markStale([CACHE_KEYS.budgets, CACHE_KEYS.dashboard, CACHE_KEYS.subscriptions]),
    [appData.markStale]
  )

  if (loading && !data) {
    return (
      <div className="px-2 sm:px-6 max-w-full pb-20 sm:pb-6">
        <div className="flex items-center justify-between mt-3 mb-2">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-8 w-20" />
        </div>
        <div className="space-y-3">
          {[...Array(8)].map((_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="px-2 sm:px-6 max-w-full pb-20 sm:pb-6">
      <PullToRefresh onRefresh={refresh} />
      <div className="flex items-center justify-between mt-3 mb-2">
        <h1 className="text-lg sm:text-2xl font-bold text-green-600 flex items-center gap-2">
          Transactions
          {refreshing && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </h1>
        <div className="flex items-center gap-2">
          <Link href="/tags">
            <Button variant="outline" className="text-xs md:text-sm h-8 md:h-10 px-3">
              <Tags className="mr-1 h-3.5 w-3.5" />
              Tags
            </Button>
          </Link>
          <Link href="/subscriptions" aria-label="Subscriptions">
            <Button variant="outline" className="text-xs md:text-sm h-8 md:h-10 px-3">
              <Repeat className="h-3.5 w-3.5 sm:mr-1" />
              <span className="hidden sm:inline">Subscriptions</span>
            </Button>
          </Link>
          <SyncButton />
        </div>
      </div>
      <TransactionsTable
        transactions={transactions}
        onFiltersChange={handleFiltersChange}
        olderStatus={olderStatus}
        categories={data?.categories || []}
        onTransactionsChange={handleTransactionsChange}
        onCategoriesChange={handleCategoriesChange}
        onBudgetDataChanged={handleBudgetDataChanged}
        tags={data?.tags || []}
        tagsAvailable={data?.tagsAvailable ?? false}
        onTagsChange={handleTagsChange}
        onTagDataChanged={handleTagDataChanged}
      />
    </div>
  )
}
