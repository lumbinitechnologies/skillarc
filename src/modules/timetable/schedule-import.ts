import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { BulkImportRow } from "@/lib/bulk-import"
import { RowError } from "@/modules/institutions/catalog-import"

const text = (value:unknown) => typeof value==="string" || typeof value==="number" ? String(value).trim() : ""
const literal = (name:string) => name.replace(/[\\%_]/g,"\\$&")
const days = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]

// Course mappings affect access. Match complete campus-local keys, never the
// first partial name or an unqualified instructor from another institution.
export async function importSchedule(
  db: SupabaseClient, client: SupabaseClient, campus:string, organization:string,
  entity:"faculty-subjects"|"timetable", rows:BulkImportRow[],
) {
  const totals = {createdCount:0,updatedCount:0,skippedCount:0,failedRows:0,warnings:[] as string[]}
  const applied = new Map<string,string>()
  async function save(row:BulkImportRow) {
    const email = text(row.faculty_email || row.email)
    const name = text(row.faculty_name || row.faculty || (entity==="faculty-subjects" ? row.name : ""))
    const code = text(row.subject_code || row.code || row.course_code)
    const title = text(row.subject_name || row.course_name)
    const sectionName = text(row.section_name)
    const programName = text(row.program_name)
    const departmentName = text(row.department_name)
    const term = text(row.semester)
    if (term && !/^[1-9]\d*$/.test(term)) throw new RowError("Check the semester.")
    if (!code && !title) throw new RowError("Enter a subject code or name.")
    if (entity==="timetable" && !sectionName) throw new RowError("Enter the complete section name.")
    if (entity==="faculty-subjects" && !email && !name) throw new RowError("Enter a faculty email or name.")

    let facultyId:string|null=null
    if (email || name) {
      let people=db.from("users").select("id").eq("institution_id",campus).eq("organization_id",organization)
        .eq("is_active",true).in("role",["FACULTY","HOD","PROGRAM_HEAD"])
      if (email) people=people.ilike("email",literal(email))
      if (name) people=people.ilike("name",literal(name))
      const person=await people.maybeSingle()
      if (person.error || !person.data) throw new RowError("Identify one active campus instructor.")
      facultyId=person.data.id
    }

    let subjects=db.from("subjects").select("id,program_id,semester").eq("institution_id",campus)
    if (code) subjects=subjects.ilike("code",literal(code))
    if (title) subjects=subjects.ilike("name",literal(title))
    if (term) subjects=subjects.eq("semester",Number(term))
    const subject=await subjects.maybeSingle()
    if (subject.error || !subject.data) throw new RowError("Identify one campus subject and semester.")
    const course=subject.data
    let sectionId:string|null=null
    if (sectionName) {
      let groups=db.from("sections").select("id,program_id").eq("institution_id",campus)
        .ilike("name",literal(sectionName)).eq("semester",course.semester)
      if (course.program_id) groups=groups.eq("program_id",course.program_id)
      if (programName || departmentName) {
        let programs=db.from("programs").select("id").eq("institution_id",campus)
        if (programName) programs=programs.ilike("name",literal(programName))
        if (departmentName) {
          const dept=await db.from("departments").select("id").eq("institution_id",campus)
            .ilike("name",literal(departmentName)).maybeSingle()
          if (dept.error || !dept.data) throw new RowError("Identify one department.")
          programs=programs.eq("department_id",dept.data.id)
        }
        const links=await programs
        if (links.error || !links.data.length) throw new RowError("Check program and department.")
        groups=groups.in("program_id",links.data.map(p=>p.id))
      }
      const group=await groups.maybeSingle()
      if (group.error || !group.data) throw new RowError("Identify one matching section for this subject.")
      sectionId=group.data.id
    }
    if (entity==="faculty-subjects") {
      const match={institution_id:campus,faculty_id:facultyId,subject_id:course.id}
      const previous=await db.from("faculty_subjects").select("*").match(match).maybeSingle()
      if (previous.error) throw previous.error
      const current=previous.data
      const year=text(row.academic_year) || current?.academic_year || null
      const values={section_id:sectionId ?? current?.section_id ?? null,
        semester:term ? Number(term) : current?.semester ?? course.semester,academic_year:year}
      const key=facultyId+"/"+course.id
      const signature=JSON.stringify(values)
      if (applied.has(key) && applied.get(key)!==signature)
        throw new RowError("Conflicting assignments in this file.")
      if (current?.section_id && sectionId && current.section_id!==sectionId)
        throw new RowError("Review the existing section before reassigning an instructor.")
      if (current && Object.entries(values).every(([field,value])=>current[field]===value))
        return "skipped"
      let result
      if (!current) result=await db.from("faculty_subjects").insert({...match,...values}).select("id").single()
      else {
        let replace=db.from("faculty_subjects").update(values).match(match).eq("id",current.id)
        for (const key of ["section_id","semester","academic_year"]) {
          replace=current[key]==null ? replace.is(key,null) : replace.eq(key,current[key])
        }
        result=await replace.select("id").single()
      }
      if (result.error) throw result.error
      applied.set(key,signature)
      return current ? "updated" : "created"
    }

    const day=days.find(d=>d.toLowerCase()===text(row.day).toLowerCase())
    const label=text(row.period).replace(/^P/i,"")
    if (!day || !/^[1-9]\d*$/.test(label)) throw new RowError("Enter a weekday and positive period.")
    const period=Number(label)
    const semester=course.semester
    const week=text(row.week_number)
    let weekId:string|null=null
    if (week) {
      if (!/^[1-9]\d*$/.test(week)) throw new RowError("Check the week number.")
      const published=await db.from("timetable_weeks").select("id").match({
        institution_id:campus,section_id:sectionId,semester,week_number:Number(week),
      }).maybeSingle()
      if (published.error || !published.data) throw new RowError("Check the section and published week.")
      weekId=published.data.id
    }
    const cell={section_id:sectionId,semester,day,period}
    const slots=db.from("timetable_slots").select("*").eq("institution_id",campus).match(cell)
    const previous=await (weekId ? slots.eq("week_id",weekId) : slots.is("week_id",null)).maybeSingle()
    if (previous.error) throw previous.error
    const current=previous.data
    const key=JSON.stringify({...cell,weekId})
    const booking={
      subject_id:course.id,faculty_id:facultyId ?? (current?.subject_id===course.id ? current.faculty_id : null),
      room:text(row.room) || current?.room || null,
    }
    const signature=JSON.stringify(booking)
    if (applied.has(key) && applied.get(key)!==signature) throw new RowError("Conflicting rows in this period.")
    if (current && Object.entries(booking).every(([field,value])=>current[field]===value)) {
      applied.set(key,signature)
      return "skipped"
    }
    if (current && (current.subject_id!==course.id || current.delivery_mode!=="ON_CAMPUS"))
      throw new RowError("Edit the existing class in the builder before importing this change.")
    const {error}=await client.rpc("change_timetable_slot",{p_change:{
      ...booking,...cell,week_id:weekId,id:current?.id,updated_at:current?.updated_at,notes:current?.notes,
    }})
    if (error) {
      if (error.code==="23505") throw new RowError("Room or faculty member is already booked.")
      if (error.code==="42501") throw new RowError("Check teaching assignment, section and week.")
      if (error.code==="40001") throw new RowError("Timetable changed. Check this period and retry.")
      if (error.code==="22023") throw new RowError("Check the period, selected week and room.")
      throw error
    }
    applied.set(key,signature)
    return current ? "updated" : "created"
  }

  for (const [index,row] of rows.entries()) {
    try {
      const result=await save(row)
      if (result==="created") totals.createdCount++
      else if (result==="updated") totals.updatedCount++
      else totals.skippedCount++
    } catch (error) {
      totals.failedRows++
      const reason=error instanceof RowError ? error.message : "Unable to save this row. Check the fields and retry."
      totals.warnings.push("Row "+(index+2)+" — "+reason)
    }
  }
  return totals
}
