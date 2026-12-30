import { NextRequest, NextResponse } from "next/server"
import { getCurrentUserContext } from "@/lib/user-context"
import { importCatalog } from "@/modules/institutions/catalog-import"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { ROLES } from "@/constants/roles"
import { importIdentities } from "@/modules/institutions/identity-import"
import { hasInstitutionFeature } from "@/lib/institution-feature"
import { resolveAppOrigin } from "@/lib/invite-user"

function escapeLike(value: string): string {
  // Escape SQL LIKE wildcards so user input doesn't corrupt ilike patterns
  return value.replace(/%/g, "\\%").replace(/_/g, "\\_")
}

export async function POST(request: NextRequest) {
  try {
    const actor = await getCurrentUserContext()
    if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 })
    if (!actor.is_active || actor.isImpersonating ||
        ![ROLES.SUPER_ADMIN, ROLES.ORG_ADMIN, ROLES.INSTITUTION_ADMIN].some(role => role === actor.role)) {
      return forbidden()
    }
    const body = await request.json().catch(() => null)
    const { entity, rows } = body ?? {}
    const institution_id = body?.institution_id || actor.institution_id
    if (!entity || !Array.isArray(rows) || !rows.length || !institution_id ||
        rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
      return NextResponse.json({ error: "Invalid import payload" }, { status: 400 })
    }
    if (actor.role === ROLES.INSTITUTION_ADMIN && actor.institution_id !== institution_id) return forbidden()
    const admin = createSupabaseAdminClient()
    const { data: campus } = await admin.from("institutions").select("organization_id")
      .eq("id", institution_id).maybeSingle()
    if (!campus?.organization_id || (actor.role !== ROLES.SUPER_ADMIN &&
      actor.organization_id !== campus.organization_id)) return forbidden()
    const profile = { ...actor, organization_id: campus.organization_id }
    if (["departments", "programs", "sections", "subjects"].includes(entity)) {
      const result = await importCatalog(admin, institution_id, campus.organization_id, entity, rows)
      return NextResponse.json({ success: !result.failedRows, ...result })
    }

    if (entity === "students" || entity === "faculty" || entity === "parents") {
      if (entity === "students" && !(await hasInstitutionFeature(institution_id, "direct_onboarding", campus.organization_id))) {
        return forbidden()
      }
      const result = await importIdentities({
        db: admin, institutionId: institution_id, organizationId: campus.organization_id,
        origin: resolveAppOrigin(request.headers),
      }, entity, rows)
      return NextResponse.json({ success: !result.failedRows, ...result })
    }

    let createdCount = 0
    if (entity === "faculty-subjects") {
      for (const row of rows) {
        const facultyEmail = String(row.faculty_email || row.email || "").trim()
        const facultyName = String(row.faculty_name || row.faculty || row.name || "").trim()
        const subjectCode = String(row.subject_code || row.code || row.course_code || "").trim()
        const subjectName = String(row.subject_name || row.subject || row.course || row.course_name || "").trim()
        if ((!facultyEmail && !facultyName) || (!subjectCode && !subjectName)) continue

        try {
          let facultyId: string | null = null
          if (facultyEmail) {
            const { data: faculty } = await admin
              .from("users")
              .select("id")
              .eq("institution_id", institution_id)
              .in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD])
              .eq("email", facultyEmail)
              .limit(1)
              .maybeSingle()
            facultyId = faculty?.id ?? null
            if (!facultyId) console.warn(`[bulk-import] No faculty found with email: ${facultyEmail}`)
          }
          
          if (!facultyId && facultyName) {
            // 1. Try exact match on name
            const { data: exactFaculty } = await admin
              .from("users")
              .select("id")
              .eq("institution_id", institution_id)
              .in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD])
              .ilike("name", facultyName)
              .limit(1)
              .maybeSingle()
            if (exactFaculty?.id) {
              facultyId = exactFaculty.id
            } else {
              // 2. Try fuzzy match on name
              const { data: fuzzyFaculty } = await admin
                .from("users")
                .select("id")
                .eq("institution_id", institution_id)
                .in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD])
                .ilike("name", `%${facultyName}%`)
                .limit(1)
                .maybeSingle()
              facultyId = fuzzyFaculty?.id ?? null
            }
            if (!facultyId) console.warn(`[bulk-import] No faculty found with name matching: ${facultyName}`)
          }

          let subjectId: string | null = null
          if (subjectCode) {
            const { data: subject } = await admin
              .from("subjects")
              .select("id")
              .eq("institution_id", institution_id)
              .ilike("code", subjectCode)
              .limit(1)
              .maybeSingle()
            subjectId = subject?.id ?? null
          }
          
          if (!subjectId && subjectName) {
            // 1. Try exact match on subject name
            const { data: exactSubject } = await admin
              .from("subjects")
              .select("id")
              .eq("institution_id", institution_id)
              .ilike("name", subjectName)
              .limit(1)
              .maybeSingle()
            if (exactSubject?.id) {
              subjectId = exactSubject.id
            } else {
              // 2. Try fuzzy match on subject name
              const { data: fuzzySubject } = await admin
                .from("subjects")
                .select("id")
                .eq("institution_id", institution_id)
                .ilike("name", `%${subjectName}%`)
                .limit(1)
                .maybeSingle()
              subjectId = fuzzySubject?.id ?? null
            }
          }

          if (facultyId && subjectId) {
            let sectionId: string | null = null
            const sectionName = String(row.section_name || "").trim()
            if (sectionName) {
              const { data: section } = await admin
                .from("sections")
                .select("id")
                .eq("institution_id", institution_id)
                .ilike("name", `%${sectionName}%`)
                .maybeSingle()
              sectionId = section?.id ?? null
            }

            const semester = row.semester ? Number(row.semester) : null
            const academicYear = row.academic_year ? String(row.academic_year).trim() : null

            const { data: existingMap } = await admin
              .from("faculty_subjects")
              .select("id")
              .eq("institution_id", institution_id)
              .eq("faculty_id", facultyId)
              .eq("subject_id", subjectId)
              .maybeSingle()

            if (!existingMap) {
              await admin.from("faculty_subjects").insert({
                institution_id: institution_id,
                faculty_id: facultyId,
                subject_id: subjectId,
                section_id: sectionId,
                semester: semester,
                academic_year: academicYear,
              })
            } else if (sectionId || semester || academicYear) {
              await admin.from("faculty_subjects").update({
                section_id: sectionId ?? undefined,
                semester: semester ?? undefined,
                academic_year: academicYear ?? undefined,
              }).eq("id", existingMap.id)
            }
            createdCount += 1
          }
        } catch (rowError) {
          console.error(`[bulk-import] Failed to import faculty-subject mapping:`, rowError)
        }
      }

    // ─────────────────────────────────────────────────────────────
    // 5. PARENTS
    // ─────────────────────────────────────────────────────────────
    } else if (entity === "timetable") {
      let failedRows = 0
      const missingSections = new Set<string>()
      const missingSubjects = new Set<string>()
      for (const row of rows) {
        const day = String(row.day || "").trim()
        const rawPeriod = String(row.period || "").trim()
        const periodNum = Number(rawPeriod.toUpperCase().replace(/[^0-9]/g, "") || rawPeriod)
        const period = Number.isFinite(periodNum) ? periodNum : 0
        const sectionName = String(row.section_name || "").trim()
        const subjectCode = String(row.subject_code || row.subject_name || "").trim()
        const facultyEmail = String(row.faculty_email || "").trim()
        const facultyName = String(row.faculty_name || "").trim()
        const departmentName = String(row.department_name || "").trim()
        const programName = String(row.program_name || "").trim()
        const room = row.room ? String(row.room).trim() : null
        if (!day || period <= 0 || !sectionName || !subjectCode) {
          failedRows++
          continue
        }

        try {
          // Narrow section lookup by program/department/semester when provided
          // Escape special SQL LIKE wildcards in user-provided strings
          const safeSection = escapeLike(sectionName)
          const safeProgramName = escapeLike(programName)
          const safeDeptName = escapeLike(departmentName)

          let sectionQuery = admin
            .from("sections")
            .select("id, semester, name")
            .eq("institution_id", institution_id)
            .ilike("name", `%${safeSection}%`)

          if (row.semester) {
            sectionQuery = sectionQuery.eq("semester", Number(row.semester))
          }

          if (safeProgramName || safeDeptName) {
            let programQuery = admin
              .from("programs")
              .select("id")
              .eq("institution_id", institution_id)

            if (safeProgramName) {
              programQuery = programQuery.ilike("name", `%${safeProgramName}%`)
            }

            if (safeDeptName) {
              const { data: matchedDepts } = await admin
                .from("departments")
                .select("id")
                .eq("institution_id", institution_id)
                .ilike("name", `%${safeDeptName}%`)
                .limit(1)
              const deptId = matchedDepts?.[0]?.id
              if (deptId) {
                programQuery = programQuery.eq("department_id", deptId)
              }
            }

            const { data: matchedPrograms } = await programQuery
            const programIds = (matchedPrograms ?? []).map((p) => p.id)
            if (programIds.length > 0) {
              sectionQuery = sectionQuery.in("program_id", programIds)
            }
          }

          const { data: matchedSections } = await sectionQuery.limit(1)
          let section = matchedSections?.[0]

          // Fallback: if semester narrowed too strictly and returned nothing, try without semester constraint
          if (!section?.id && row.semester) {
            const { data: fallbackSections } = await admin
              .from("sections")
              .select("id, semester, name")
              .eq("institution_id", institution_id)
              .ilike("name", `%${safeSection}%`)
              .limit(1)
            section = fallbackSections?.[0]
          }

          // Subject lookup: try exact code match first (safest), then case-insensitive code, then name
          // Avoid injecting subjectCode into raw .or() filter strings — special chars break the query
          let matchedSubjects: { id: string }[] | null = null

          // 1. Exact code match (fastest, handles special chars safely)
          const { data: exactCodeSubjects } = await admin
            .from("subjects")
            .select("id")
            .eq("institution_id", institution_id)
            .eq("code", subjectCode.toUpperCase())
            .limit(1)
          matchedSubjects = exactCodeSubjects && exactCodeSubjects.length > 0 ? exactCodeSubjects : null

          // 2. Case-insensitive code match
          if (!matchedSubjects) {
            const safeCode = escapeLike(subjectCode)
            const { data: ilikeCodeSubjects } = await admin
              .from("subjects")
              .select("id")
              .eq("institution_id", institution_id)
              .ilike("code", safeCode)
              .limit(1)
            matchedSubjects = ilikeCodeSubjects && ilikeCodeSubjects.length > 0 ? ilikeCodeSubjects : null
          }

          // 3. Partial code match (fuzzy)
          if (!matchedSubjects) {
            const safeCode = escapeLike(subjectCode)
            const { data: partialCodeSubjects } = await admin
              .from("subjects")
              .select("id")
              .eq("institution_id", institution_id)
              .ilike("code", `%${safeCode}%`)
              .limit(1)
            matchedSubjects = partialCodeSubjects && partialCodeSubjects.length > 0 ? partialCodeSubjects : null
          }

          // 4. Name match (fallback when column is subject_name)
          if (!matchedSubjects) {
            const safeName = escapeLike(subjectCode)
            const { data: nameSubjects } = await admin
              .from("subjects")
              .select("id")
              .eq("institution_id", institution_id)
              .ilike("name", `%${safeName}%`)
              .limit(1)
            matchedSubjects = nameSubjects && nameSubjects.length > 0 ? nameSubjects : null
          }

          const subject = matchedSubjects?.[0]

          if (!section?.id) {
            missingSections.add(sectionName)
            console.warn(`[bulk-import] Timetable row: section not found: ${sectionName}`)
            failedRows++
            continue
          }
          if (!subject?.id) {
            missingSubjects.add(subjectCode)
            console.warn(`[bulk-import] Timetable row: subject not found: ${subjectCode} — import it first via Subjects CSV`)
            failedRows++
            continue
          }

          let facultyId: string | null = null
          if (facultyEmail) {
            const { data: facultyUsers } = await admin
              .from("users")
              .select("id")
              .eq("institution_id", institution_id)
              .ilike("email", facultyEmail)
              .limit(1)
            facultyId = facultyUsers?.[0]?.id ?? null
          }
          if (!facultyId && (facultyName || facultyEmail)) {
            const nameToFind = facultyName || facultyEmail
            const { data: facultyUsers } = await admin
              .from("users")
              .select("id")
              .eq("institution_id", institution_id)
              .ilike("name", `%${nameToFind}%`)
              .limit(1)
            facultyId = facultyUsers?.[0]?.id ?? null
          }

          const semesterVal = row.semester ? Number(row.semester) : (section.semester ?? 1)
          const normalizedDay = day.charAt(0).toUpperCase() + day.slice(1).toLowerCase()

          // Check if slot already exists in this logical cell (institution, section, day, period)
          const { data: existingSlots } = await admin
            .from("timetable_slots")
            .select("id")
            .eq("institution_id", institution_id)
            .eq("section_id", section.id)
            .eq("day", normalizedDay)
            .eq("period", period)
            .limit(1)
          const existingSlot = existingSlots?.[0]

          const slotPayload: Record<string, unknown> = {
            subject_id: subject.id,
            faculty_id: facultyId,
            semester: semesterVal,
          }
          if (room) {
            slotPayload.room = room
          }

          if (existingSlot?.id) {
            const { error: updErr } = await admin
              .from("timetable_slots")
              .update(slotPayload)
              .eq("id", existingSlot.id)
            if (updErr) {
              console.error("[bulk-import] Failed to update timetable slot:", updErr)
              failedRows++
              continue
            }
          } else {
            const { error: insErr } = await admin
              .from("timetable_slots")
              .insert({
                institution_id: institution_id,
                organization_id: profile.organization_id,
                section_id: section.id,
                day: normalizedDay,
                period,
                ...slotPayload,
              })
            if (insErr) {
              console.error("[bulk-import] Failed to insert timetable slot:", insErr)
              failedRows++
              continue
            }
          }

          createdCount += 1
        } catch (rowError) {
          console.error(`[bulk-import] Failed to import timetable row:`, rowError)
          failedRows++
        }
      }

      if (createdCount === 0 && failedRows > 0) {
        const parts: string[] = []
        if (missingSections.size > 0) {
          parts.push(`Sections not found: ${[...missingSections].join(", ")}`)
        }
        if (missingSubjects.size > 0) {
          parts.push(`Subject codes not found (import via Subjects CSV first): ${[...missingSubjects].join(", ")}`)
        }
        const detail = parts.length > 0 ? parts.join(" | ") : "Please verify section names and subject codes match your institution."
        return NextResponse.json(
          { error: `No timetable slots could be imported. ${detail}` },
          { status: 400 }
        )
      }

      // Partial success: return warnings for what failed
      if (failedRows > 0) {
        const warnings: string[] = []
        if (missingSections.size > 0) warnings.push(`Sections not found: ${[...missingSections].join(", ")}`)
        if (missingSubjects.size > 0) warnings.push(`Subject codes not found: ${[...missingSubjects].join(", ")}`)
        return NextResponse.json({ createdCount, failedRows, warnings })
      }
    // ─────────────────────────────────────────────────────────────
    // ─────────────────────────────────────────────────────────────
    } else {
      return NextResponse.json({ error: "Unsupported entity" }, { status: 400 })
    }

    return NextResponse.json({ success: true, createdCount })
  } catch (error) {
    console.error("Bulk import error:", error)
    return NextResponse.json({ error: error instanceof Error ? error.message : "Internal server error" }, { status: 500 })
  }
}
