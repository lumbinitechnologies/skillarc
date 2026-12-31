import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { mayChoose, privateHeaders, rejectPreview } from "@/modules/administration/preview-access"

export async function GET() {
  try {
    if (!(await mayChoose())) return rejectPreview()
    const db = createSupabaseAdminClient()
    const [organizations, institutions] = await Promise.all([
      db.from("organizations").select("id,name").order("name").order("id"),
      db.from("institutions").select("id,name,organization_id").order("name").order("id"),
    ])
    if (organizations.error || institutions.error) return rejectPreview(503)
    return Response.json(
      { organizations: organizations.data, institutions: institutions.data },
      { headers: privateHeaders },
    )
  } catch {
    return rejectPreview(503)
  }
}
