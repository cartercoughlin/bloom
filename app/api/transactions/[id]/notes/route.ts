import { createClient } from "@/lib/supabase/server"
import { NextRequest, NextResponse } from "next/server"
import { MAX_NOTE_LENGTH } from "@/lib/transaction-display"

// PUT /api/transactions/:id/notes { notes }; an empty note clears it
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { notes } = await request.json()
    if (typeof notes !== "string") {
      return NextResponse.json({ error: "Notes must be text" }, { status: 400 })
    }
    const trimmed = notes.trim()
    if (trimmed.length > MAX_NOTE_LENGTH) {
      return NextResponse.json({ error: `Notes can be up to ${MAX_NOTE_LENGTH} characters` }, { status: 400 })
    }

    const { data, error } = await supabase
      .from("transactions")
      .update({ notes: trimmed || null })
      .eq("id", id)
      .eq("user_id", user.id)
      .select("id, notes")
      .maybeSingle()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (!data) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 })
    }
    return NextResponse.json(data)
  } catch (error) {
    console.error("Error updating transaction notes:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
