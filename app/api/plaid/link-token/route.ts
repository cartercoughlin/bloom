import { NextResponse } from 'next/server'
import { plaidClient } from '@/lib/plaid'
import { createClient } from '@/lib/supabase/server'
import { LinkTokenCreateRequest, Products, CountryCode } from 'plaid'

// POST /api/plaid/link-token  body: { connectionId?: string }
// With a connectionId, renews that existing connection instead of adding a new one.
export async function POST(req: Request) {
  try {
    // Check environment variables
    if (!process.env.PLAID_CLIENT_ID || !process.env.PLAID_SECRET) {
      console.error('Missing Plaid environment variables')
      return NextResponse.json({ 
        error: 'Plaid not configured. Please set PLAID_CLIENT_ID and PLAID_SECRET environment variables.' 
      }, { status: 500 })
    }

    const supabase = await createClient()
    
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { connectionId } = await req.json().catch(() => ({}))
    let accessToken: string | undefined
    if (connectionId) {
      const { data: item } = await supabase
        .from('plaid_items')
        .select('access_token')
        .eq('id', connectionId)
        .eq('user_id', user.id)
        .single()
      if (!item) {
        return NextResponse.json({ error: 'Connection not found' }, { status: 404 })
      }
      accessToken = item.access_token
    }

    // The installed Plaid SDK's types predate transactions.days_requested
    const request: LinkTokenCreateRequest & { transactions?: { days_requested: number } } = {
      user: {
        client_user_id: user.id,
      },
      client_name: 'Budget App',
      // Renewing keeps the connection's accounts and history, so it takes the existing
      // access token and no products
      ...(accessToken ? { access_token: accessToken } : {
        products: [Products.Transactions],
        // Plaid keeps only 90 days of history unless asked for more, and the limit can't be
        // raised once a bank is connected. 730 is the maximum; matches backfill-history.
        transactions: { days_requested: 730 },
      }),
      country_codes: [CountryCode.Us],
      language: 'en',
    }

    console.log('Creating Plaid link token for user:', user.id)
    const response = await plaidClient.linkTokenCreate(request)
    
    return NextResponse.json({ 
      link_token: response.data.link_token 
    })

  } catch (error: any) {
    console.error('Link token creation error:', error)
    
    // Log more details about the error
    if (error.response?.data) {
      console.error('Plaid API error details:', error.response.data)
      return NextResponse.json({ 
        error: `Plaid API error: ${error.response.data.error_message || 'Unknown error'}` 
      }, { status: 400 })
    }
    
    return NextResponse.json({ 
      error: error.message || 'Failed to create link token' 
    }, { status: 500 })
  }
}
