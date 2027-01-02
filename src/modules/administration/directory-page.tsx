import { redirect } from "next/navigation"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import DirectoryBoard from "./directory-board"
import type { DirectoryView } from "./directory"
import { fetchDirectory } from "./server"

export async function DirectoryPage({ view }: { view: DirectoryView }) {
  const actor = await getCurrentUserContext()
  if (!actor) redirect("/auth/login")
  if (!actor.is_active) redirect("/auth/inactive")
  const required = view === "campuses" ? "ORG_ADMIN" : "SUPER_ADMIN"
  if (actor.role !== required) redirect("/dashboard")
  if (actor.isImpersonating) {
    // The underlying client is still elevated. Only render the chosen public
    // institution names here. The directory and all controls need a direct session.
    if (!actor.isSuperAdmin || view !== "campuses" || !actor.organization_id)
      return <p>Sign in directly to review this directory.</p>
    const client = await createSupabaseServerClient()
    const { data, error } = await client
      .from("institutions")
      .select("id,name")
      .eq("organization_id", actor.organization_id)
      .order("name")
    return (
      <main className="space-y-4 p-8">
        <h1 className="text-2xl font-bold">Organization preview</h1>
        <p>Sign in directly to manage institutions or administrators.</p>
        {error ? (
          <p role="alert">Unable to load institutions.</p>
        ) : (
          <ul>
            {data?.map((c) => (
              <li key={c.id}>{c.name}</li>
            ))}
          </ul>
        )}
      </main>
    )
  }
  const initial = await fetchDirectory(required).catch(() => null)
  if (!initial)
    return (
      <main className="space-y-3 p-8">
        <h1 className="text-2xl font-bold">Directory unavailable</h1>
        <p role="alert">
          We could not confirm your directory access. Refresh this page or contact your administrator.
        </p>
      </main>
    )
  return <DirectoryBoard initial={initial} view={view} />
}
