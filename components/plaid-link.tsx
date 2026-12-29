'use client'

import { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'

interface PlaidLinkProps {
  onSuccess?: () => void
  // Renew this existing connection (plaid_items.id) instead of adding a new bank
  connectionId?: string
}

declare global {
  interface Window {
    Plaid: {
      create: (config: any) => {
        open: () => void
        exit: () => void
      }
    }
  }
}

// Shared by every button on the page; Plaid's script should only be loaded once
let plaidScript: Promise<void> | undefined
function loadPlaidScript() {
  if (window.Plaid) return Promise.resolve()
  plaidScript ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'
    script.onload = () => resolve()
    script.onerror = () => {
      plaidScript = undefined
      reject(new Error('Plaid script failed to load'))
    }
    document.head.appendChild(script)
  })
  return plaidScript
}

export function PlaidLink({ onSuccess, connectionId }: PlaidLinkProps) {
  const [loading, setLoading] = useState(false)
  const [plaidLoaded, setPlaidLoaded] = useState(false)

  useEffect(() => {
    loadPlaidScript().then(() => setPlaidLoaded(true), () => toast.error('Plaid could not be loaded'))
  }, [])

  const createLinkToken = async () => {
    try {
      setLoading(true)
      
      const response = await fetch('/api/plaid/link-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId }),
      })

      if (!response.ok) {
        throw new Error('Failed to create link token')
      }

      const data = await response.json()
      
      // Open Plaid Link once token is ready
      if (plaidLoaded && window.Plaid) {
        openPlaidLink(data.link_token)
      }
    } catch (error) {
      console.error('Error creating link token:', error)
      toast.error('Failed to initialize account connection')
      setLoading(false)
    }
  }

  const openPlaidLink = (token: string) => {
    if (!window.Plaid) {
      toast.error('Plaid not loaded')
      setLoading(false)
      return
    }

    const handler = window.Plaid.create({
      token,
      onSuccess: async (public_token: string) => {
        // A renewed connection keeps its access token, so there's nothing to exchange
        if (connectionId) {
          setLoading(false)
          onSuccess?.()
          return
        }

        try {
          const response = await fetch('/api/plaid/exchange-token', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ public_token }),
          })

          if (!response.ok) {
            throw new Error('Failed to connect account')
          }

          toast.success('Account connected successfully!')
          onSuccess?.()
        } catch (error) {
          console.error('Error connecting account:', error)
          toast.error('Failed to connect account')
        } finally {
          setLoading(false)
        }
      },
      onExit: (err: any) => {
        if (err) {
          console.error('Plaid Link error:', err)
          toast.error('Failed to connect account')
        }
        setLoading(false)
      },
    })

    handler.open()
  }

  return (
    <Button
      onClick={createLinkToken}
      disabled={loading || !plaidLoaded}
      size={connectionId ? 'sm' : 'default'}
      className={connectionId ? undefined : 'w-full sm:w-auto'}
    >
      {loading ? 'Connecting...' : connectionId ? 'Reconnect' : 'Connect Bank Account'}
    </Button>
  )
}
