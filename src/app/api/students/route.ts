import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { NextRequest, NextResponse } from "next/server"
import { ROLES } from "@/constants/roles"
import { inviteUser, resolveAppOrigin } from "@/lib/invite-user"
import { getCurrentUserContext } from "@/lib/user-context"

export async function GET(request: NextRequest) {
  try {
    const profile = await getCurrentUserContext()
    if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const canReadAll = new Set<string>([ROLES.SUPER_ADMIN, ROLES.ORG_ADMIN, ROLES.INSTITUTION_ADMIN, ROLES.HOD, ROLES.PROGRAM_HEAD, ROLES.FACULTY]).has(profile.role)
    if (!canReadAll && profile.role !== ROLES.STUDENT) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

    const isHod = profile.role === ROLES.HOD
    const useRosterPolicies = isHod || profile.role === ROLES.PROGRAM_HEAD || profile.role === ROLES.ORG_ADMIN
    if (useRosterPolicies && profile.isImpersonating) return NextResponse.json({ error: "Direct sign-in required" }, { status: 403 })
    const roster = useRosterPolicies ? await createSupabaseServerClient() : createSupabaseAdminClient()

    const { searchParams } = request.nextUrl
    const requestedInstitutionId = searchParams.get("institution_id")
    const isGlobalAdmin = new Set<string>([ROLES.SUPER_ADMIN, ROLES.ORG_ADMIN]).has(profile.role) || profile.isSuperAdmin
    if (!isGlobalAdmin && requestedInstitutionId && requestedInstitutionId !== profile.institution_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const institutionId = isGlobalAdmin ? requestedInstitutionId : profile.institution_id
    const requestedDepartment = searchParams.get("department_id")
    if (isHod && (!profile.department_id || (requestedDepartment && requestedDepartment !== profile.department_id))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    const departmentId = isHod ? profile.department_id : requestedDepartment
    const search = searchParams.get("search")
    const page   = Math.max(1, Number(searchParams.get("page")  ?? 1))
    const limit  = Math.min(100, Math.max(1, Number(searchParams.get("limit") ?? 25)))
    const from   = (page - 1) * limit
    const to     = from + limit - 1

    // Query students table (now separate from users)
    let query = roster
      .from("students")
      .select("id,institution_id,program_id,section_id,intake_id,semester,registration_number,admission_year,dob,gender", { count: "exact" })

    if (profile.role === ROLES.PROGRAM_HEAD) {
      const { data, error } = await roster.from("program_head_assignments")
        .select("program_id").eq("head_id", profile.id)
      if (error) throw error
      if (!data.length) return NextResponse.json({ students: [], totalCount: 0, page, limit })
      query = query.in("program_id", data.map(row => row.program_id))
    }
    if (profile.role === ROLES.STUDENT) query = query.eq("id", profile.id)

    if (institutionId) {
      query = query.eq("institution_id", institutionId)
    }

    if (departmentId) {
      const { data: deptPrograms } = await roster
        .from("programs")
        .select("id")
        .eq("department_id", departmentId)
      
      const programIds = (deptPrograms ?? []).map((p) => p.id)
      
      if (programIds.length > 0) {
        query = query.in("program_id", programIds)
      } else {
        return NextResponse.json({ students: [], totalCount: 0, page, limit })
      }
    }

    if (search) {
      // Find matching user IDs
      const { data: matchedUsers } = await roster
        .from("users")
        .select("id")
        .eq("role", ROLES.STUDENT)
        .or(`name.ilike.%${search}%,email.ilike.%${search}%`)

      const studentUserIds = (matchedUsers ?? []).map((u) => u.id)

      if (studentUserIds.length > 0) {
        query = query.or(`id.in.(${studentUserIds.map(id => `"${id}"`).join(",")}),registration_number.ilike.%${search}%`)
      } else {
        query = query.ilike("registration_number", `%${search}%`)
      }
    }

    query = query.order("id", { ascending: true })

    const { data: students, error, count } = await query.range(from, to)

    if (error) {
      console.error("Students query error:", error)
      throw new Error(`Failed to fetch students: ${error.message}`)
    }

    if (!students || students.length === 0) {
      return NextResponse.json({ students: [], totalCount: 0, page, limit })
    }

    const studentIds = students.map(s => s.id)
    const sectionIds = Array.from(new Set(students.map(s => s.section_id).filter(Boolean)))
    const programIds = Array.from(new Set(students.map(s => s.program_id).filter(Boolean)))

    const [usersRes, sectionsRes, programsRes] = await Promise.all([
      roster.from("users").select("id, name, email, role, phone, is_active").in("id", studentIds),
      sectionIds.length
        ? roster.from("sections").select("id, name, semester, program_id").in("id", sectionIds)
        : Promise.resolve({ data: [] }),
      programIds.length
        ? roster.from("programs").select("id, name").in("id", programIds)
        : Promise.resolve({ data: [] }),
    ])

    const users = usersRes.data || []
    const sections = sectionsRes.data || []
    const programs = programsRes.data || []

    // Merge student + user + section + program data
    const data = students.map(student => {
      const user = users.find(u => u.id === student.id)
      const sec = sections.find(s => s.id === student.section_id)
      const prog = programs.find(p => p.id === (sec?.program_id || student.program_id))

      return {
        ...student,
        name: user?.name || "Unknown",
        email: user?.email || "",
        phone: user?.phone || "",
        role: user?.role || "STUDENT",
        is_active: user?.is_active ?? true,
        section: sec
          ? {
              ...sec,
              program: prog ? { id: prog.id, name: prog.name } : null,
            }
          : null,
      }
    })

    return NextResponse.json({ students: data, totalCount: count ?? 0, page, limit })
  } catch (error) {
    console.error("Student fetch error:", error)
    const errorMessage = error instanceof Error ? error.message : String(error)
    return NextResponse.json({ 
      error: "Internal server error", 
      details: errorMessage 
    }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient()

    const profile = await getCurrentUserContext()
    if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    if (profile.role !== ROLES.INSTITUTION_ADMIN) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const body = await request.json()
    const {
      name,
      email,
      section_id,
      semester,
      program_id,
      institution_id,
      registration_number,
      admission_year,
      phone,
      dob,
      gender,
      parentName,
      parentEmail,
      parentRelationship,
      parentPhone,
    } = body

    if (!name || !email || !institution_id) {
      return NextResponse.json({ error: "Missing required fields (name, email, institution_id)" }, { status: 400 })
    }

    if (institution_id !== profile.institution_id) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const origin = resolveAppOrigin(request.headers)
    await inviteUser({
      email,
      role: ROLES.STUDENT,
      institutionId: institution_id,
      organizationId: profile.organization_id || "",
      origin,
    })

    const { data: invitedUser, error: invitedUserError } = await supabase
      .from("users")
      .select("id")
      .eq("email", email)
      .single()

    if (invitedUserError || !invitedUser) {
      throw new Error("Student invite was created but profile lookup failed")
    }

    const { data: userData, error: userError } = await supabase
      .from("users")
      .update({
        name,
        role: ROLES.STUDENT,
        institution_id,
        phone: phone || null,
      })
      .eq("id", invitedUser.id)
      .select()
      .single()

    if (userError) throw userError

    // Create student record
    const { data: student, error } = await supabase
      .from("students")
      .upsert([
        {
          id: invitedUser.id,
          institution_id,
          program_id: program_id || null,
          section_id: section_id || null,
          semester: semester || 1,
          registration_number: registration_number || null,
          admission_year: admission_year ? Number(admission_year) : new Date().getFullYear(),
          dob: dob || null,
          gender: gender || null,
        },
      ], { onConflict: "id" })
      .select()
      .single()

    if (error) throw error

    // Create / Link parent if details provided
    if (parentEmail && parentName) {
      const adminClient = createSupabaseAdminClient()

      // Check if parent already exists
      const { data: existingParent } = await adminClient
        .from("users")
        .select("id")
        .eq("email", parentEmail)
        .eq("role", ROLES.PARENT)
        .maybeSingle()

      let parentUserId = existingParent?.id

      if (!parentUserId) {
        // Use the same inviteUser flow as students/faculty so the parent
        // receives an email with a link to set their password
        try {
          const inviteResult = await inviteUser({
            email: parentEmail,
            role: ROLES.PARENT,
            institutionId: institution_id,
            organizationId: profile.organization_id || "",
            origin: resolveAppOrigin(request.headers),
            name: parentName,
          })
          parentUserId = inviteResult.userId ?? undefined

          // Patch the profile with full details (inviteUser sets name from email prefix)
          if (parentUserId) {
            await adminClient.from("users").update({
              name: parentName,
              phone: parentPhone || null,
            }).eq("id", parentUserId)
          }
        } catch (inviteErr) {
          console.error("Parent invite failed:", inviteErr)
          // Non-fatal — student was created successfully; parent can be linked later
        }
      }

      if (parentUserId) {
        const { data: existingRelation } = await adminClient
          .from("parent_student_relations")
          .select("id")
          .eq("parent_id", parentUserId)
          .eq("student_id", invitedUser.id)
          .maybeSingle()

        if (!existingRelation) {
          await adminClient.from("parent_student_relations").insert({
            parent_id: parentUserId,
            student_id: invitedUser.id,
            relationship: parentRelationship || "Guardian",
          })
        }
      }
    }

    return NextResponse.json({ ...userData, ...student })
  } catch (error: unknown) {
    console.error("Student creation error:", error)
    return NextResponse.json({ error: error instanceof Error ? error.message : "Internal server error" }, { status: 500 })
  }
}
