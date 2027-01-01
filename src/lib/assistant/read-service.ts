import type { SupabaseClient } from "@supabase/supabase-js"

import { ACADEMIC_CONTEXT_LIMITS, fetchAcademicContext } from "@/lib/academic-context"
import type { AssistantPrincipal, AssistantReadResult, AssistantReadScope, SourceCitation } from "@/lib/assistant/types"
import { knowledgeEmbeddingDimensions, knowledgeEmbeddingProfile, knowledgeSearchEnabled } from "@/lib/knowledge/config"

/**
 * The only dashboard-data entry point exposed to assistant orchestration.
 *
 * The existing context builder already contains role-specific queries and
 * bounded output. Keeping it behind this service prevents the model and tools
 * from acquiring a generic Supabase/SQL capability while it is being replaced
 * by narrower read methods.
 */
export async function readAuthorizedDashboard(
  supabase: SupabaseClient,
  principal: AssistantPrincipal,
  scope: AssistantReadScope = "all",
  dashboardSession?: SupabaseClient,
): Promise<AssistantReadResult> {
  if (principal.isImpersonating) return { context: null, sources: [] }

  if (scope === "profile") {
    return {
      context: [
        "Current SkillArc profile:",
        `- Name: ${principal.name || "Name unavailable"}`,
        `- Role: ${principal.role}`,
        `- User scope: ${principal.userId}`,
        `- Institution scope: ${principal.institutionId ?? "none"}`,
        `- Organisation scope: ${principal.organizationId ?? "none"}`,
        `- Department scope: ${principal.departmentId ?? "none"}`,
      ].join("\n"),
      sources: [{
        id: "current-profile",
        title: "Your SkillArc account profile",
        sourceType: "dashboard",
        href: "/dashboard/account/profile",
      }],
    }
  }

  const academicProfile = {
    id: principal.userId,
    role: principal.role,
    organization_id: principal.organizationId,
    institution_id: principal.institutionId,
    department_id: principal.departmentId,
    name: principal.name || "the current user",
  }
  const context = dashboardSession && principal.actorUserId === principal.userId
    ? await fetchAcademicContext(dashboardSession, academicProfile, scope, principal)
    : null
  const domain = await readAuthorizedDomainData(supabase, principal, scope, dashboardSession)

  return {
    context: [context, (scope === "timetable" || scope === "all") ? "For the current timetable and campus closures, open the timetable in your dashboard." : null, domain.context].filter(Boolean).join("\n").slice(0, 10000) || null,
    sources: [...(context
      ? [
          {
            id: "dashboard-context",
            title: "Your SkillArc dashboard",
            sourceType: "dashboard" as const,
            href: "/dashboard",
          },
        ]
      : []), ...domain.sources],
  }
}

async function readAuthorizedDomainData(
  supabase: SupabaseClient,
  principal: AssistantPrincipal,
  scope: AssistantReadScope,
  dashboardSession?: SupabaseClient,
): Promise<AssistantReadResult> {
  const ownSession = !!dashboardSession && !principal.isImpersonating && principal.actorUserId === principal.userId
  const lines: string[] = []
  const sources: SourceCitation[] = []
  const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === "object"))
    : []

  if (ownSession && ["FACULTY", "HOD", "PROGRAM_HEAD"].includes(principal.role) && scope === "faculty_submission_counts") {
    const { data: assignmentData } = await dashboardSession
      .from("assignments")
      .select("id, title, subjects(name)")
      .eq("faculty_id", principal.userId)
      .limit(ACADEMIC_CONTEXT_LIMITS.maxAssignments)
    const assignments = rows(assignmentData)
    const assignmentIds = assignments.map((assignment) => String(assignment.id)).filter(Boolean)
    const { data: submissionData } = assignmentIds.length
      ? await dashboardSession
          .from("submissions")
          .select("assignment_id")
          .in("assignment_id", assignmentIds)
          .limit(ACADEMIC_CONTEXT_LIMITS.maxRows)
      : { data: [] }
    const counts = new Map<string, number>()
    for (const submission of rows(submissionData)) {
      const id = String(submission.assignment_id ?? "")
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    if (!assignments.length) return { context: null, sources: [] }
    return {
      context: [
        "Faculty assignment submission counts:",
        ...assignments.map((assignment) => {
          const subject = assignment.subjects && typeof assignment.subjects === "object"
            ? assignment.subjects as Record<string, unknown>
            : {}
          return `- ${String(assignment.title ?? "Assignment")} (${String(subject.name ?? "Unknown subject")}): ${counts.get(String(assignment.id)) ?? 0} submission${(counts.get(String(assignment.id)) ?? 0) === 1 ? "" : "s"}`
        }),
      ].join("\n").slice(0, 3500),
      sources: [{
        id: "faculty-submission-counts",
        title: "Your SkillArc assignment submissions",
        sourceType: "dashboard",
        href: "/dashboard/faculty/subjects",
      }],
    }
  }

  if (principal.role === "STUDENT" && (scope === "all" || ["admissions", "placements", "project_groups"].includes(scope))) {
    if ((scope === "all" || scope === "admissions") && principal.features?.includes("admissions_workflow")) {
      lines.push("\nAdmissions: Use the application tracker to verify your registered email and view your application status.")
      sources.push({ id: "student-admissions", title: "Application tracker", sourceType: "dashboard", href: "/dashboard/student/admissions" })
    }
    const [placementResult, groupResult] = await Promise.all([
      ownSession && principal.features?.includes("placements") && (scope === "all" || scope === "placements")
        ? dashboardSession
            .from("applications")
            .select("status, job_post:job_post_id!inner(title, deadline, institution_id, company:company_id(name))")
            .eq("student_id", principal.userId)
            .eq("job_post.institution_id", principal.institutionId)
            .limit(12)
        : Promise.resolve({ data: [], error: null }),
      ownSession && (scope === "all" || scope === "project_groups")
        ? dashboardSession
            .from("group_members")
            .select("group_id, project_groups(id, group_name, project:projects(title, faculty_id))")
            .eq("student_id", principal.userId)
            .limit(12)
        : Promise.resolve({ data: [], error: null }),
    ])
    const placements = rows(placementResult.data).filter((row) => {
      const job = row.job_post && typeof row.job_post === "object" ? row.job_post as Record<string, unknown> : null
      return job?.institution_id === principal.institutionId
    })
    if (placements.length) {
      lines.push("\nPlacement applications:", ...placements.map((row) => {
        const job = row.job_post && typeof row.job_post === "object" ? row.job_post as Record<string, unknown> : {}
        const company = job.company && typeof job.company === "object" ? job.company as Record<string, unknown> : {}
        return `- ${String(company.name ?? "Company")} — ${String(job.title ?? "Role")}: ${String(row.status ?? "status unavailable")}`
      }))
      sources.push({ id: "student-placements", title: "Your SkillArc placement applications", sourceType: "dashboard", href: "/dashboard/placements" })
    }
    const groups = rows(groupResult.data)
    if (groups.length) {
      lines.push("\nProject groups:", ...groups.map((row) => {
        const group = row.project_groups && typeof row.project_groups === "object" ? row.project_groups as Record<string, unknown> : {}
        const project = group.project && typeof group.project === "object" ? group.project as Record<string, unknown> : {}
        return `- ${String(project.title ?? "Project")}: ${String(group.group_name ?? "Group")}`
      }))
      sources.push({ id: "student-project-groups", title: "Your SkillArc project groups", sourceType: "dashboard", href: "/dashboard/project-groups" })
    }
  }

  if (ownSession && ["FACULTY", "HOD", "PROGRAM_HEAD"].includes(principal.role) && (scope === "all" || scope === "project_groups")) {
    const { data } = await dashboardSession
      .from("projects")
      .select("id, title, description, created_at, project_groups(id, group_name)")
      .eq("faculty_id", principal.userId)
      .order("created_at", { ascending: false })
      .limit(12)
    const projects = rows(data)
    if (projects.length) {
      lines.push("\nPublished project teams:", ...projects.map((row) => {
        const groups = rows(row.project_groups)
        return `- ${String(row.title ?? "Project")} (${groups.length} group${groups.length === 1 ? "" : "s"})`
      }))
      sources.push({ id: "faculty-project-groups", title: "Your SkillArc project groups", sourceType: "dashboard", href: "/dashboard/project-groups" })
    }
  }

  if (["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"].includes(principal.role) && (scope === "all" || ["admissions", "placements"].includes(scope))) {
    const [admissionResult, jobsResult] = await Promise.all([
      principal.institutionId && principal.features?.includes("admissions_workflow") && (scope === "all" || scope === "admissions")
        ? supabase
            .from("admissions_applications")
            .select("status")
            .eq("institution_id", principal.institutionId)
            .limit(100)
        : Promise.resolve({ data: [], error: null }),
      ownSession && principal.features?.includes("placements") && (scope === "all" || scope === "placements")
        ? dashboardSession
            .from("job_posts")
            .select("title, deadline, companies(name)")
            .eq("institution_id", principal.institutionId)
            .order("deadline", { ascending: true })
            .limit(20)
        : Promise.resolve({ data: [], error: null }),
    ])
    const admissions = rows(admissionResult.data)
    if (admissions.length) {
      const counts = new Map<string, number>()
      for (const row of admissions) {
        const status = String(row.status ?? "UNKNOWN")
        counts.set(status, (counts.get(status) ?? 0) + 1)
      }
      lines.push("\nAdmission application counts:", ...[...counts.entries()].map(([status, count]) => `- ${status}: ${count}`))
      sources.push({ id: "institution-admissions", title: "Institution admissions dashboard", sourceType: "dashboard", href: "/dashboard/institution-admin" })
    }
    const jobs = rows(jobsResult.data)
    if (jobs.length) {
      lines.push("\nPlacement opportunities:", ...jobs.map((row) => {
        const company = row.companies && typeof row.companies === "object" ? row.companies as Record<string, unknown> : {}
        return `- ${String(company.name ?? "Company")}: ${String(row.title ?? "Role")} (deadline ${String(row.deadline ?? "not specified")})`
      }))
      sources.push({ id: "institution-placements", title: "Institution placement dashboard", sourceType: "dashboard", href: "/dashboard/placements" })
    }
  }

  return { context: lines.join("\n").slice(0, 3500) || null, sources }
}

export async function searchPermittedDocuments(
  supabase: SupabaseClient,
  principal: AssistantPrincipal,
  query: string,
  searchClient: SupabaseClient = supabase,
  embedQuery: (value: string) => Promise<number[]> = defaultQueryEmbedding,
): Promise<AssistantReadResult> {
  if (principal.isImpersonating || !knowledgeSearchEnabled() || !principal.organizationId || !principal.institutionId) return { context: null, sources: [] }
  if (!query.trim()) return { context: null, sources: [] }

  let queryEmbedding: number[]
  try {
    queryEmbedding = await embedQuery(query.trim())
    if (queryEmbedding.length !== knowledgeEmbeddingDimensions()) return { context: null, sources: [] }
  } catch {
    return { context: null, sources: [] }
  }

  const { data, error } = await searchClient.rpc("match_knowledge_chunks", {
    query_embedding: queryEmbedding,
    match_threshold: 0.25,
    match_count: 5,
    p_user_id: principal.userId,
    p_organization_id: principal.organizationId,
    p_institution_id: principal.institutionId,
    p_department_id: principal.departmentId,
    p_role: principal.role,
    // Compatibility parameters only; the RPC derives relationships from current data.
    p_subject_ids: [],
    p_section_ids: [],
    p_embedding_profile: knowledgeEmbeddingProfile(),
  })
  if (error || !Array.isArray(data)) return { context: null, sources: [] }

  // The RPC is the authorization boundary and performs scope predicates
  // before vector ranking. Do not re-query the table or trust browser data.
  const permitted = (data as unknown as Record<string, unknown>[]).slice(0, 5)

  const sources: SourceCitation[] = permitted.map((row) => {
    const document = row.document && typeof row.document === "object" ? row.document as Record<string, unknown> : {}
    return {
      id: String(row.id),
      title: String(row.title ?? row.original_filename ?? document.title ?? document.original_filename ?? "Academic document"),
      sourceType: "document",
      snippet: String(row.content ?? "").slice(0, 320),
      documentId: String(row.document_id),
      chunkIndex: Number(row.chunk_index ?? 0),
      score: Number(row.similarity ?? 0),
    }
  })

  return {
    context: permitted.length
      ? permitted.map((row) => `[${String(row.document_id)} chunk ${String(row.chunk_index)}]\n${String(row.content ?? "")}`).join("\n\n").slice(0, 6000)
      : null,
    sources,
  }
}

async function defaultQueryEmbedding(value: string): Promise<number[]> {
  // Keep the native ONNX runtime out of routes when document search is
  // disabled. The embedding package is optional at request time and loads
  // libonnxruntime.so through @huggingface/transformers only when needed.
  const { embedKnowledgeQuery } = await import("@/lib/knowledge/embeddings")
  return embedKnowledgeQuery(value)
}
