import "server-only"
import { revalidateTag } from "next/cache"
import { z } from "zod"
import { ROLES } from "@/constants/roles"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"

const id = z.guid()
const optionalLink = z.union([id, z.literal("").transform(() => null), z.null()]).optional()
const label = z.string().trim().min(1)
const fields = {
  departments: z.object({ name: label }),
  programs: z.object({ name: label, department_id: optionalLink }),
  sections: z.object({
    name: label,
    program_id: id,
    semester: z.number().int().positive(),
    faculty_advisor_id: optionalLink,
  }),
  subjects: z.object({
    name: label,
    program_id: optionalLink,
    code: label,
    semester: z.number().int().positive().optional(),
    credits: z.number().int().nonnegative().optional(),
    subject_type: z.enum(["THEORY", "LAB", "ELECTIVE"]).optional(),
  }),
}
type Catalog = keyof typeof fields
const projection = {
  departments: "*",
  programs: "*,department:department_id(id,name)",
  sections: "*,faculty_advisor:faculty_advisor_id(id,name,email)",
  subjects: "*,program:program_id(id,name,department:department_id(id,name))",
}
const forbidden = () => Response.json({ error: "Forbidden" }, { status: 403 })
const invalid = () => Response.json({ error: "Check the catalog fields." }, { status: 400 })
const conflict = () => Response.json({ error: "This record already exists or is in use." }, { status: 409 })
const unavailable = () => Response.json({ error: "Unable to save the catalog." }, { status: 503 })

/** Only these four catalog routes can write here. The campus and organization
 * come from the verified actor. Filter every target and foreign key before
 * writing because the catalog tables only expose reads to authenticated users. */
export async function changeCatalog(request: Request, table: Catalog, recordId?: string) {
  const actor = await getCurrentUserContext()
  if (!actor) return Response.json({ error: "Unauthorized" }, { status: 401 })
  const campus = actor.institution_id
  if (!campus || !actor.organization_id || !actor.is_active || actor.isImpersonating ||
      actor.role !== ROLES.INSTITUTION_ADMIN) return forbidden()
  if (recordId !== undefined && !id.safeParse(recordId).success) return invalid()
  const db = createSupabaseAdminClient()
  const owner = await db.from("institutions").select("id").eq("id", campus)
    .eq("organization_id", actor.organization_id).maybeSingle()
  if (owner.error) return unavailable()
  if (!owner.data) return forbidden()
  const creating = request.method === "POST"
  if (creating === Boolean(recordId)) return invalid()
  if (request.method === "DELETE" && recordId) {
    const result = await db.from(table).delete().eq("institution_id", campus)
      .eq("id", recordId).select("id").maybeSingle()
    if (result.error) return result.error.code === "23503" ? conflict() : unavailable()
    if (!result.data) return forbidden()
    revalidateTag(table, "minutes")
    return Response.json({ success: true })
  }
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid()
  if (body.institution_id !== undefined && body.institution_id !== campus ||
      body.organization_id != null && body.organization_id !== actor.organization_id) return forbidden()
  const schema = fields[table]
  const parsed = (creating ? schema : schema.partial()).safeParse(body)
  if (!parsed.success || !Object.keys(parsed.data).length) return invalid()
  const values = parsed.data
  const bulk = body.program_ids !== undefined
  if (bulk && (!creating || table !== "subjects" || body.program_id != null ||
      !z.array(id).min(1).safeParse(body.program_ids).success)) return invalid()
  const programs = new Set<string>(bulk ? body.program_ids : [])
  if ("program_id" in values && typeof values.program_id === "string") programs.add(values.program_id)
  if (programs.size) {
    const result = await db.from("programs").select("id").eq("institution_id", campus).in("id", [...programs])
    if (result.error) return unavailable()
    if (result.data.length !== programs.size) return forbidden()
  }
  if ("department_id" in values && typeof values.department_id === "string") {
    const department = await db.from("departments").select("id").eq("institution_id", campus)
      .eq("id", values.department_id).maybeSingle()
    if (department.error) return unavailable()
    if (!department.data) return forbidden()
  }
  if ("faculty_advisor_id" in values && typeof values.faculty_advisor_id === "string") {
    // Unchanged legacy assignments remain editable; only a new selection must qualify.
    const current = recordId ? await db.from("sections").select("faculty_advisor_id")
      .eq("institution_id", campus).eq("id", recordId).maybeSingle() : null
    if (current?.error) return unavailable()
    if (recordId && !current?.data) return forbidden()
    const unchanged = current?.data?.faculty_advisor_id === values.faculty_advisor_id
    const advisor = unchanged ? null : await db.from("users").select("id").eq("institution_id", campus)
      .eq("id", values.faculty_advisor_id).eq("is_active", true)
      .eq("role", ROLES.FACULTY).maybeSingle()
    if (advisor?.error) return unavailable()
    if (!unchanged && !advisor?.data) return forbidden()
  }
  if (table === "departments" || table === "programs") {
    let current
    if (recordId) {
      const record = await db.from(table).select("*").eq("institution_id", campus).eq("id", recordId).maybeSingle()
      if (record.error) return unavailable()
      if (!record.data) return forbidden()
      current = record.data
    }
    const name = values.name ?? current?.name
    if (!name) return invalid()
    const pattern = name.replace(/[\\%_]/g, "\\$&")
    let check = db.from(table).select("id").eq("institution_id", campus).ilike("name", pattern)
    if (table === "programs") {
      const dept = "department_id" in values ? values.department_id : current?.department_id
      check = dept ? check.eq("department_id", dept) : check.is("department_id", null)
    }
    if (recordId) check = check.neq("id", recordId)
    const existing = await check.limit(1)
    if (existing.error) return unavailable()
    if (existing.data.length) return conflict()
  }
  const row = { ...values, institution_id: campus,
    ...(table === "programs" ? { organization_id: actor.organization_id } : {}) }
  const operation = recordId
    ? db.from(table).update(values).eq("id", recordId).eq("institution_id", campus)
    : db.from(table).insert(bulk ? [...programs].map(program_id => ({ ...row, program_id })) : row)
  const result = await operation.select(projection[table])
  if (result.error) {
    if (result.error.code === "23505") return conflict()
    return result.error.code.startsWith("23") ? invalid() : unavailable()
  }
  if (!result.data.length) return forbidden()
  revalidateTag(table, "minutes")
  return Response.json(bulk ? result.data : result.data[0])
}
