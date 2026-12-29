// The Transactions page loads only the most recent transactions. When a search
// or filter is on, this finds the older ones that match in the database.

import { fetchAllRows } from "@/lib/supabase/fetch-all"
import type { Category, Transaction } from "@/lib/transaction-display"
import type { Tag } from "@/lib/tags"

export interface TransactionFilters {
  search: string
  categoryId: string // "all", "uncategorized" or a category id
  tagId: string // "all", "untagged" or a tag id
  type: string // "all", "credit" or "debit"
  dateFrom: string | null // YYYY-MM-DD
  dateTo: string | null
  amountMin: number | null
  amountMax: number | null
}

export const TRANSACTION_COLUMNS = `
  *,
  categories (
    name,
    color,
    icon
  )
`

// Ids go in the request URL, so keep each list short
const IDS_PER_REQUEST = 100

// Characters with special meaning in a filter become "any one character". That can
// match slightly too much; the page applies the exact search to whatever comes back.
export const toPattern = (search: string) => `"%${search.trim().replace(/[%_*\\"(),]/g, "_")}%"`

export function searchClause(search: string, categories: Category[], accountNames: Map<string, string>): string {
  const term = search.trim().toLowerCase()
  const pattern = toPattern(search)
  const clauses = ["description", "merchant_name", "bank", "notes", "plaid_details->location->>city"]
    .map(column => `${column}.ilike.${pattern}`)

  const categoryIds = categories.filter(c => c.name.toLowerCase().includes(term)).map(c => c.id)
  if (categoryIds.length > 0) clauses.push(`category_id.in.(${categoryIds.join(",")})`)
  const accountIds = [...accountNames].filter(([, name]) => name.toLowerCase().includes(term)).map(([id]) => `"${id}"`)
  if (accountIds.length > 0) clauses.push(`plaid_account_id.in.(${accountIds.join(",")})`)
  return clauses.join(",")
}

export async function searchOlderTransactions(
  supabase: any,
  userId: string,
  filters: TransactionFilters,
  before: string, // date of the oldest transaction already loaded
  lookups: {
    categories: Category[]
    tags: Tag[]
    tagsByTransaction: Map<string, string[]>
    accountNames: Map<string, string>
  }
): Promise<Transaction[]> {
  const { search, categoryId, tagId, type, dateFrom, dateTo, amountMin, amountMax } = filters

  const run = (narrow: (query: any) => any) =>
    fetchAllRows<any>((from, to) => {
      let query = supabase
        .from("transactions")
        .select(TRANSACTION_COLUMNS)
        .eq("user_id", userId)
        .not("deleted", "is", true)
        // Includes that day, since only part of it may be loaded
        .lte("date", before)
      if (categoryId === "uncategorized") query = query.is("category_id", null)
      else if (categoryId !== "all") query = query.eq("category_id", categoryId)
      if (type !== "all") query = query.eq("transaction_type", type)
      if (dateFrom) query = query.gte("date", dateFrom)
      if (dateTo) query = query.lte("date", dateTo)
      if (amountMin !== null) query = query.gte("amount", amountMin)
      if (amountMax !== null) query = query.lte("amount", amountMax)
      return narrow(query).order("date", { ascending: false }).order("id").range(from, to)
    })

  // Tags live in their own table, so tagged transactions are looked up by id
  const runTagged = (tagIds: Set<string>) => {
    const ids = [...lookups.tagsByTransaction].filter(([, on]) => on.some(id => tagIds.has(id))).map(([id]) => id)
    const requests: Promise<any[]>[] = []
    for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
      requests.push(run(query => query.in("id", ids.slice(i, i + IDS_PER_REQUEST))))
    }
    return requests
  }

  const requests: Promise<any[]>[] = []
  if (tagId !== "all" && tagId !== "untagged") {
    requests.push(...runTagged(new Set([tagId])))
  } else if (search.trim()) {
    const clause = searchClause(search, lookups.categories, lookups.accountNames)
    requests.push(run(query => query.or(clause)))
    const term = search.trim().toLowerCase()
    requests.push(...runTagged(new Set(lookups.tags.filter(t => t.name.toLowerCase().includes(term)).map(t => t.id))))
  } else {
    requests.push(run(query => query))
  }

  const byId = new Map<string, any>()
  for (const row of (await Promise.all(requests)).flat()) byId.set(row.id, row)
  return [...byId.values()].map(row => ({
    ...row,
    account_name: row.plaid_account_id ? lookups.accountNames.get(row.plaid_account_id) || null : null,
    tag_ids: lookups.tagsByTransaction.get(row.id) || [],
  }))
}
