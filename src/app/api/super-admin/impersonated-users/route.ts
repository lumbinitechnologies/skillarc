import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { lookupFilter } from "@/modules/administration/preview"
import { mayChoose, privateHeaders, rejectPreview } from "@/modules/administration/preview-access"

export async function GET(request: Request) {
  try {
    if (!(await mayChoose())) return rejectPreview()
    const params = new URL(request.url).searchParams
    const parsed = lookupFilter.safeParse(Object.fromEntries(params))
    if (!parsed.success || new Set(params.keys()).size !== params.size) return rejectPreview(400)
    const { role, organization_id, institution_id, search } = parsed.data
    const db = createSupabaseAdminClient()
    const scope = institution_id
      ? await db
          .from("institutions")
          .select("id")
          .eq("id", institution_id)
          .eq("organization_id", organization_id)
          .maybeSingle()
      : await db.from("organizations").select("id").eq("id", organization_id).maybeSingle()
    if (scope.error) return rejectPreview(503)
    if (!scope.data) return rejectPreview(404)
    let members = db
      .from("users")
      .select("id,name")
      .eq("is_active", true)
      .eq("role", role)
      .eq("organization_id", organization_id)
    members = institution_id ? members.eq("institution_id", institution_id) : members.is("institution_id", null)
    // No email filters or raw query expressions. Treat search as literal text.
    if (search) {
      if (/[@*\p{Cc}]/u.test(search)) return rejectPreview(400)
      members = members.not("name", "like", "%@%").ilike("name", "%" + search.replace(/[\\_%]/g, "\\$&") + "%")
    }
    const { data, error } = await members.order("name").order("id").limit(51)
    if (error) return rejectPreview(503)
    const users = data
      .slice(0, 50)
      .map(({ id, name }) => ({ id, name: name && !name.includes("@") ? name : "Unnamed account" }))
    return Response.json({ users, more: data.length > 50 }, { headers: privateHeaders })
  } catch {
    return rejectPreview(503)
  }
}
