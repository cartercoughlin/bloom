'use client'

import { useState, useEffect } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { CreditCard, Plus, Trash2, RefreshCw } from 'lucide-react'
import { PlaidLink } from './plaid-link'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { PrivateAmount } from './private-amount'
import { useRouter } from 'next/navigation'
import { cache, isBrowserOnly } from '@/lib/capacitor'
import { connectionMessage, needsReconnect, type ConnectionHealth } from '@/lib/connection-status'
import { useAppData } from '@/contexts/app-data-context'

interface ConnectedAccount {
  id: string
  item_id: string
  account_name: string | null
  institution_name: string | null
  sync_transactions: boolean
  sync_balances: boolean
  created_at: string
  updated_at: string
  total_balance: number
  account_count: number
  last_balance_update: string | null
  connection: ConnectionHealth
}

const RECONNECTED_MESSAGES = {
  syncing: 'Reconnected. Getting new charges...',
  synced: 'Reconnected. The newest charges can take up to a day to appear.',
  failed: "Reconnected, but not every bank synced. Bloom will try again tonight.",
}

export function ConnectedAccounts() {
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshingBalances, setRefreshingBalances] = useState(false)
  const [showManualControls, setShowManualControls] = useState(false)
  // Connections renewed on this visit, so the row can say so while the sync runs and after
  const [reconnected, setReconnected] = useState<Record<string, 'syncing' | 'synced' | 'failed'>>({})
  const router = useRouter()
  const appData = useAppData()

  useEffect(() => {
    // Only show manual refresh buttons in regular web browser
    // (not in PWA or mobile app where auto-sync handles it)
    setShowManualControls(isBrowserOnly())
  }, [])

  const loadAccounts = async () => {
    try {
      // Use the API endpoint to fetch accounts with balance info
      const response = await fetch('/api/connected-accounts')
      if (!response.ok) {
        throw new Error('Failed to fetch connected accounts')
      }
      const data = await response.json()
      setAccounts(data || [])
    } catch (error) {
      console.error('Error loading accounts:', error)
    } finally {
      setLoading(false)
    }
  }

  const updateSyncPreference = async (id: string, field: 'sync_transactions' | 'sync_balances', value: boolean, accountName: string) => {
    // If turning off, show confirmation and delete existing data
    if (!value) {
      const dataType = field === 'sync_transactions' ? 'transactions' : 'account balances'
      const confirmed = window.confirm(
        `This will remove all existing ${dataType} from ${accountName}. Are you sure you want to continue?`
      )
      
      if (!confirmed) return
      
      try {
        const supabase = createClient()

        const { data: { user } } = await supabase.auth.getUser()
        if (!user) throw new Error("Not authenticated")

        // Get the item_id for this plaid item
        const { data: item } = await supabase
          .from('plaid_items')
          .select('item_id')
          .eq('id', id)
          .eq('user_id', user.id)
          .single()

        if (!item) {
          throw new Error('Account not found')
        }
        
        if (field === 'sync_transactions') {
          // First, let's see what bank names exist
          const { data: existingTransactions } = await supabase
            .from('transactions')
            .select('bank, description')
            .eq('user_id', user.id)
            .limit(10)

          console.log('Existing transactions:', existingTransactions)
          console.log('Looking for bank name:', accountName)

          // Delete transactions by matching bank name (contains account name)
          const { data: deletedTransactions, error: deleteError } = await supabase
            .from('transactions')
            .delete()
            .eq('user_id', user.id)
            .ilike('bank', `%${accountName}%`)
            .select()

          console.log('Deleted transactions:', deletedTransactions)
          console.log('Delete error:', deleteError)
        } else {
          // First, let's see what account names exist
          const { data: existingBalances } = await supabase
            .from('account_balances')
            .select('account_name')
            .eq('user_id', user.id)

          console.log('Existing balances:', existingBalances)
          console.log('Looking for account name:', accountName)

          // Delete account balances by matching account name
          const { data: deletedBalances, error: deleteError } = await supabase
            .from('account_balances')
            .delete()
            .eq('user_id', user.id)
            .ilike('account_name', `%${accountName}%`)
            .select()

          console.log('Deleted balances:', deletedBalances)
          console.log('Delete error:', deleteError)
        }
        
        // Update the preference
        const { error } = await supabase
          .from('plaid_items')
          .update({ [field]: value })
          .eq('id', id)
          .eq('user_id', user.id)

        if (error) throw error
        
        toast.success(`${field === 'sync_transactions' ? 'Transaction' : 'Balance'} sync disabled and existing data removed`)
        loadAccounts()
      } catch (error) {
        console.error('Error updating sync preference:', error)
        toast.error('Failed to update sync preference')
      }
      return
    }

    // For enabling, just update the preference
    try {
      const supabase = createClient()

      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error("Not authenticated")

      const { error } = await supabase
        .from('plaid_items')
        .update({ [field]: value })
        .eq('id', id)
        .eq('user_id', user.id)

      if (error) throw error

      loadAccounts()
    } catch (error) {
      console.error('Error updating sync preference:', error)
      toast.error('Failed to update sync preference')
    }
  }

  const removeAccount = async (id: string, accountName: string) => {
    try {
      const supabase = createClient()

      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error("Not authenticated")

      // Get the item_id before deleting
      const { data: item } = await supabase
        .from('plaid_items')
        .select('item_id')
        .eq('id', id)
        .eq('user_id', user.id)
        .single()

      if (!item) {
        throw new Error('Account not found')
      }

      // Delete related data first
      await Promise.all([
        // Delete transactions from this account
        supabase
          .from('transactions')
          .delete()
          .eq('user_id', user.id)
          .eq('bank', accountName),

        // Delete account balances
        supabase
          .from('account_balances')
          .delete()
          .eq('user_id', user.id)
          .like('account_name', `%${accountName}%`)
      ])

      // Delete the plaid item
      const { error } = await supabase
        .from('plaid_items')
        .delete()
        .eq('id', id)
        .eq('user_id', user.id)

      if (error) throw error

      toast.success('Account and all related data removed')
      loadAccounts()
    } catch (error) {
      console.error('Error removing account:', error)
      toast.error('Failed to remove account')
    }
  }

  const refreshBalances = async () => {
    setRefreshingBalances(true)
    try {
      const response = await fetch('/api/sync-balances', {
        method: 'POST',
      })

      if (!response.ok) {
        throw new Error('Failed to refresh balances')
      }

      const result = await response.json()

      if (result.success) {
        toast.success(`Successfully refreshed ${result.syncedAccounts} account${result.syncedAccounts !== 1 ? 's' : ''}`)

        // Clear cached data to ensure net worth page updates
        await cache.remove('dashboard-data')
        await cache.remove('account-balances')
        await cache.remove('net-worth-data')

        // Reload accounts to show updated balances
        loadAccounts()

        // Trigger router refresh to update server-rendered pages
        router.refresh()
      } else {
        throw new Error(result.message || 'Failed to refresh balances')
      }
    } catch (error) {
      console.error('Error refreshing balances:', error)
      toast.error('Failed to refresh balances')
    } finally {
      setRefreshingBalances(false)
    }
  }

  useEffect(() => {
    loadAccounts()
  }, [])

  const handlePlaidSuccess = async () => {
    toast.success('Account connected successfully! Syncing data...')

    // Wait for the exchange-token sync to complete
    await new Promise(resolve => setTimeout(resolve, 2000))

    // Refetch every screen with the new account's transactions
    appData.markStale()

    // Refresh the page and load accounts
    router.refresh()
    await loadAccounts()

    toast.success('Account synced and ready!')
  }

  const handleReconnected = async (id: string) => {
    setReconnected(prev => ({ ...prev, [id]: 'syncing' }))
    let synced = false
    try {
      const response = await fetch('/api/sync-transactions', { method: 'POST' })
      const result = await response.json()
      if (!result.success) throw new Error(result.error || result.message)
      synced = true
    } catch (error) {
      console.error('Error syncing after reconnect:', error)
    }
    setReconnected(prev => ({ ...prev, [id]: synced ? 'synced' : 'failed' }))
    appData.markStale()
    router.refresh()
    await loadAccounts()
  }

  if (loading) {
    return <div>Loading accounts...</div>
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CreditCard className="h-5 w-5" />
          Connected Accounts
        </CardTitle>
        <CardDescription>
          Manage your connected bank accounts
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {accounts.length === 0 ? (
          <p className="text-muted-foreground text-sm">No accounts connected yet.</p>
        ) : (
          <div className="space-y-2">
            {accounts.map((account) => (
              <div key={account.id} className="p-4 border rounded-lg space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    <p className="font-medium">{account.institution_name || account.account_name || 'Bank Account'}</p>
                    <p className="text-sm text-muted-foreground">
                      Connected {new Date(account.created_at).toLocaleDateString()}
                      {account.connection?.status === 'ok' && account.connection.expiresAt && (
                        <> · Access until {new Date(account.connection.expiresAt).toLocaleDateString()}</>
                      )}
                    </p>
                    {account.account_count > 0 && (
                      <p className="mt-1 text-sm font-medium text-green-600">
                        Total: <PrivateAmount amount={account.total_balance} className="inline" /> ({account.account_count} account{account.account_count !== 1 ? 's' : ''})
                      </p>
                    )}
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="outline" size="sm">
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Remove Account</AlertDialogTitle>
                        <AlertDialogDescription>
                          This will permanently delete this account connection and all associated transactions and balances. This action cannot be undone.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction 
                          onClick={() => removeAccount(account.id, account.institution_name || account.account_name || 'Bank Account')}
                          variant="destructive"
                        >
                          Delete Account
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>

                {reconnected[account.id] ? (
                  <p role="status" className={`text-sm ${reconnected[account.id] === 'failed' ? 'text-amber-700 dark:text-amber-400' : 'text-green-600'}`}>
                    {RECONNECTED_MESSAGES[reconnected[account.id]]}
                  </p>
                ) : needsReconnect(account.connection?.status) && (
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm text-amber-700 dark:text-amber-400">{connectionMessage(account.connection)}</p>
                    <PlaidLink connectionId={account.id} onSuccess={() => handleReconnected(account.id)} />
                  </div>
                )}

                {showManualControls && (
                  <div className="flex gap-6 text-sm">
                    <div className="flex items-center space-x-2">
                      <Switch
                        id={`transactions-${account.id}`}
                        checked={account.sync_transactions}
                        onCheckedChange={(checked) => updateSyncPreference(
                          account.id,
                          'sync_transactions',
                          checked,
                          account.institution_name || account.account_name || 'Bank Account'
                        )}
                      />
                      <Label htmlFor={`transactions-${account.id}`}>Sync Transactions</Label>
                    </div>

                    <div className="flex items-center space-x-2">
                      <Switch
                        id={`balances-${account.id}`}
                        checked={account.sync_balances}
                        onCheckedChange={(checked) => updateSyncPreference(
                          account.id,
                          'sync_balances',
                          checked,
                          account.institution_name || account.account_name || 'Bank Account'
                        )}
                      />
                      <Label htmlFor={`balances-${account.id}`}>Sync Balances</Label>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="pt-4 border-t">
          <div className="flex flex-col sm:flex-row gap-2">
            <PlaidLink onSuccess={handlePlaidSuccess} />
            {showManualControls && (
              <Button
                onClick={refreshBalances}
                disabled={refreshingBalances || accounts.length === 0}
                variant="outline"
                className="w-full sm:w-auto"
              >
                <RefreshCw className={`h-4 w-4 mr-2 ${refreshingBalances ? 'animate-spin' : ''}`} />
                {refreshingBalances ? 'Refreshing...' : 'Refresh Balances'}
              </Button>
            )}
          </div>
          {!showManualControls && accounts.length > 0 && (
            <p className="text-xs text-muted-foreground mt-2">
              Automatic sync: Transactions daily, Balances weekly
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
