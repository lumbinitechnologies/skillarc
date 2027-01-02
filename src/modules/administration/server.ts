import "server-only"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import type { Directory } from "./directory"

export async function directoryActor() {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active || actor.isImpersonating) return null
  if (actor.role === "SUPER_ADMIN" || (actor.role === "ORG_ADMIN" && actor.organization_id)) return actor
  return null
}

export async function fetchDirectory(role: string): Promise<Directory | null> {
  const client = await createSupabaseServerClient()
  const { data, error } = await client.rpc("administration_directory")
  if (error) throw new Error("Unable to read the administration directory.")
  return data?.role === role ? (data as Directory) : null
}
