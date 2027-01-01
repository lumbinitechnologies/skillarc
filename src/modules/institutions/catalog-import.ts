import type { SupabaseClient } from "@supabase/supabase-js"
import { ROLES } from "@/constants/roles"
import type { BulkImportRow } from "@/lib/bulk-import"

type Result = "created" | "updated" | "skipped"
type CatalogItem = "departments" | "programs" | "sections" | "subjects"
export class RowError extends Error {}
const clean = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value).trim() : ""
const like = (name: string) => name.replace(/[\\%_]/g, "\\$&")
const positive = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0

// Match complete names before considering a single partial match. Never
// silently choose one of two departments or attach a row to a guessed campus.
export async function findCatalogLink(
  db: SupabaseClient,
  campus: string,
  kind: "departments" | "programs",
  name: string,
  department?: string,
): Promise<string> {
  for (const pattern of [like(name), `%${like(name)}%`]) {
    let query = db.from(kind).select("id").eq("institution_id", campus).ilike("name", pattern)
    if (department) query = query.eq("department_id", department)
    const { data, error } = await query.limit(2)
    if (error) throw error
    if (data.length > 1) throw new RowError(`Ambiguous ${kind.slice(0, -1)}. Use the full name.`)
    if (data.length === 1) return data[0].id
  }
  throw new RowError(`Unknown ${kind.slice(0, -1)}.`)
}

export async function importCatalog(
  db: SupabaseClient, campus: string, organization: string, entity: CatalogItem, rows: BulkImportRow[],
) {
  const totals = { createdCount: 0, updatedCount: 0, skippedCount: 0, failedRows: 0, warnings: [] as string[] }
  const seen = new Set<string>()

  async function save(row: BulkImportRow): Promise<Result> {
    const name = clean(row?.name)
    if (!name) throw new RowError("Name is required.")
    const department = clean(row.department_name)
    const degree = clean(row.program_name)
    const semester = clean(row.semester)
    const code = clean(row.code)
    const values: Record<string, string | number | null> = { name }
    let query = db.from(entity).select("*").eq("institution_id", campus)
    let key = name.toLowerCase()
    if (entity === "subjects") {
      if (!code) throw new RowError("Subject code is required.")
      const type = clean(row.subject_type).toUpperCase()
      if (type && !["THEORY", "LAB", "ELECTIVE"].includes(type)) throw new RowError("Invalid subject type.")
      const credits = clean(row.credits)
      if (credits && !/^\d+$/.test(credits)) throw new RowError("Invalid credits.")
      if (semester && !positive(semester)) throw new RowError("Invalid semester.")
      const program = degree ? await findCatalogLink(db, campus, "programs", degree) : null
      query = query.ilike("code", like(code))
      if (program) query = query.eq("program_id", program)
      key = code.toLowerCase() + "/" + program
      values.code = code
      if (program) values.program_id = program
      if (type) values.subject_type = type
      if (credits) values.credits = Number(credits)
      if (semester) values.semester = Number(semester)
    } else {
      query = query.ilike("name", like(name))
      if (entity === "programs") {
        if (department) values.department_id = await findCatalogLink(db, campus, "departments", department)
        values.organization_id = organization
      }
      if (entity === "sections") {
        if (!positive(semester) || !degree) throw new RowError("Enter the program name and a positive semester.")
        const departmentId = department ? await findCatalogLink(db, campus, "departments", department) : undefined
        const program = await findCatalogLink(db, campus, "programs", degree, departmentId)
        values.program_id = program
        values.semester = Number(semester)
        query = query.eq("program_id", program).eq("semester", values.semester)
        key += "/" + program + "/" + values.semester

      }
    }
    if (seen.has(key)) return "skipped"
    const { data: matches, error } = await query.limit(2)
    if (error) throw error
    if (matches.length > 1) throw new RowError("Multiple matching records. Check the program and name.")
    const existing = matches[0]
    const advisor = entity === "sections" ? clean(row.faculty_advisor_email) : ""
    if (advisor) {
      // Retaining an existing incompatible assignment is not a new appointment.
      const current = existing?.faculty_advisor_id
        ? await db.from("users").select("id,email").eq("id", existing.faculty_advisor_id).maybeSingle()
        : null
      if (current?.error) throw current.error
      if (current?.data?.email?.toLowerCase() !== advisor.toLowerCase()) {
        const { data, error } = await db.from("users").select("id").eq("institution_id", campus)
          .eq("is_active", true).eq("role", ROLES.FACULTY)
          .ilike("email", like(advisor)).maybeSingle()
        if (error || !data) throw new RowError("Advisor must be an active Faculty member at this campus.")
        values.faculty_advisor_id = data.id
      }
    }
    if (existing) {
      seen.add(key)
      if (entity === "departments") return "skipped"
      if (entity !== "subjects") delete values.name
      if (Object.entries(values).every(([field, value]) => existing[field] === value)) return "skipped"
      const updated = await db.from(entity).update(values).eq("institution_id", campus).eq("id", existing.id)
        .select("id").single()
      if (updated.error) throw updated.error
      return "updated"
    }
    if (entity === "subjects" && !values.subject_type) values.subject_type = "THEORY"
    const inserted = await db.from(entity).insert({ ...values, institution_id: campus }).select("id").single()
    if (inserted.error) throw inserted.error
    seen.add(key)
    return "created"
  }

  for (const [index, row] of rows.entries()) {
    try {
      const result = await save(row)
      if (result === "created") totals.createdCount++
      if (result === "updated") totals.updatedCount++
      if (result === "skipped") totals.skippedCount++
    } catch (error) {
      totals.failedRows++
      const reason = error instanceof RowError ? error.message : "Record could not be saved. Check the fields and retry."
      totals.warnings.push(`Row ${index + 2} — ${reason}`)
    }
  }
  return totals
}
