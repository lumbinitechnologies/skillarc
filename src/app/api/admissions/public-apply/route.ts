import { hasInstitutionFeature } from "@/lib/institution-feature"
import { z } from "zod"
import { ApplicantUploadError, applicationSlotResult, parseApplicationFiles, submitApplication, submitApplicationSlot } from "@/modules/admissions/application-files"
import { applicationBatchLimit } from "@/modules/admissions/file-rules"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

import { academicTimeContext } from "@/lib/academic-time-zone"

async function availableIntakes(campus: string) {
  const db = createSupabaseAdminClient()
  const [cohorts, institution] = await Promise.all([
    db.from("intakes").select("id,name,start_date,end_date,institution_id,capacity,confirmed_count,admissions_open")
      .eq("institution_id", campus).order("start_date"),
    db.from("institutions").select("academic_time_zone").eq("id", campus).maybeSingle(),
  ])
  if (cohorts.error || institution.error) throw new Error("Unable to verify available cohorts")
  const today = academicTimeContext(institution.data?.academic_time_zone ?? "UTC", new Date()).today
  const available = cohorts.data.filter(row => row.admissions_open &&
    today && today <= row.end_date && (row.capacity === null || row.confirmed_count < row.capacity))
  return {
    intakeRequired: cohorts.data.length > 0,
    intakes: available.map(({ id, name, start_date, end_date, institution_id }) =>
      ({ id, name, start_date, end_date, institution_id })),
  }
}

// GET: Fetch institutions, programs, intakes, and active fee configurations for public apply form
export async function GET(request: NextRequest) {
  try {
    const admin = createSupabaseAdminClient()
    const { searchParams } = new URL(request.url)
    const slugOrId = searchParams.get("institution_id") || searchParams.get("institution_slug")

    // Fetch institutions
    const { data: enabled, error: instErr } = await admin.from("institutions")
      .select("id,name,domain,organizations!inner(features)")
      .contains("organizations.features", ["admissions_workflow"])
    const institutions = enabled?.map(({ id, name, domain }) => ({ id, name, domain })) ?? []
    if (instErr) throw instErr

    let targetInstitution = null
    if (slugOrId && institutions) {
      const clean = slugOrId.toLowerCase().trim()
      targetInstitution = institutions.find(
        (i) =>
          i.id.toLowerCase() === clean ||
          i.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") === clean ||
          i.name.toLowerCase().replace(/[^a-z0-9]+/g, "") === clean.replace(/[^a-z0-9]+/g, "") ||
          i.domain?.toLowerCase() === clean
      ) || null
    }

    const targetInstitutionId = targetInstitution?.id || (institutions && institutions.length > 0 ? institutions[0].id : null)

    if ((slugOrId && !targetInstitution) || !targetInstitutionId) {
      return NextResponse.json({ error: "Institution not found" }, { status: 404 })
    }
    // Fetch programs
    let progQuery = admin.from("programs").select("id, name, department_id, institution_id")
    if (targetInstitutionId) {
      progQuery = progQuery.eq("institution_id", targetInstitutionId)
    }
    const { data: programs } = await progQuery

    const { intakes, intakeRequired } = await availableIntakes(targetInstitutionId)
    const eligible = new Set(intakes.map(row => row.id))

    // Fetch active fee configurations
    let feeQuery = admin.from("admission_fee_configurations").select("id, institution_id, program_id, intake_id, amount, currency").eq("is_active", true)
    if (targetInstitutionId) {
      feeQuery = feeQuery.eq("institution_id", targetInstitutionId)
    }
    const { data: fees } = await feeQuery

    return NextResponse.json({
      institutions: institutions ?? [],
      targetInstitution: institutions?.find((i) => i.id === targetInstitutionId) ?? null,
      programs: programs ?? [],
      intakes,
      intakeRequired,
      fees: (fees ?? []).filter(row => eligible.has(row.intake_id)),
    })
  } catch (error: unknown) {
    console.error("Public apply meta error:", error)
    return NextResponse.json({ error: "Failed to load admission parameters" }, { status: 500 })
  }
}

// POST: Public submission of a student application
export async function POST(request: NextRequest) {
  try {
    const admin = createSupabaseAdminClient()
    if (Number(request.headers.get("content-length")) > applicationBatchLimit * 4 / 3 + 100000) {
      return NextResponse.json({ error: "The total attachment size exceeds 60 MiB." }, { status: 413 })
    }
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid application." }, { status: 400 })

    const {
      institution_id,
      institution_slug,
      program_id,
      intake_id,
      fee_configuration_id,
      first_name,
      last_name,
      email,
      phone,
      date_of_birth,
      gender,
      nationality,
      country_of_birth,
      address,
      usi,
      passport_number,
      passport_expiry,
      visa_type,
      visa_expiry,
      english_evidence_type,
      documents = [],
      upload_slot,
    } = body

    // 0. Resolve institution_id if slug provided
    let finalInstId = institution_id
    if (!finalInstId && institution_slug) {
      const slug = String(institution_slug).toLowerCase().trim()
      const { data: insts } = await admin.from("institutions").select("id, name, domain")
      const found = insts?.find(
        (i) =>
          i.id.toLowerCase() === slug ||
          i.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") === slug ||
          i.domain?.toLowerCase() === slug
      )
      if (found) finalInstId = found.id
    }

    if (!finalInstId || !program_id || !first_name || !last_name || !email) {
      return NextResponse.json(
        { error: "Institution, qualification, first name, last name, and email are required." },
        { status: 400 }
      )
    }

    const slot = z.object({ id: z.uuid(), secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).safeParse(upload_slot)
    if (upload_slot && !slot.success) return NextResponse.json({ error: "Invalid upload." }, { status: 400 })
    if (slot.success) {
      const previous = await applicationSlotResult(slot.data.id, slot.data.secret)
      if (previous.result) {
        const application = await admin.from("admissions_applications").select("institution_id,program_id,intake_id")
          .eq("id", slot.data.id).maybeSingle()
        if (application.error || !application.data || application.data.institution_id !== finalInstId) {
          return NextResponse.json({ error: "Invalid upload." }, { status: 400 })
        }
        const [programResult, intakeResult] = await Promise.all([
          admin.from("programs").select("name").eq("id", application.data.program_id).maybeSingle(),
          application.data.intake_id
            ? admin.from("intakes").select("name,start_date,end_date").eq("id", application.data.intake_id).maybeSingle()
            : Promise.resolve({ data: null }),
        ])
        return NextResponse.json({ success: true, referenceCode: previous.result.reference_number, applicationId: previous.result.id,
          application: { program_name: programResult.data?.name ?? "Selected qualification", intake_name: intakeResult.data?.name ?? "Standard Academic Intake",
            start_date: intakeResult.data?.start_date ?? null, end_date: intakeResult.data?.end_date ?? null } },
          { status: 201, headers: { "Cache-Control": "private, no-store" } })
      }
    }

    if (!(await hasInstitutionFeature(finalInstId, "admissions_workflow"))) {
      return NextResponse.json({ error: "Admissions is unavailable for this institution." }, { status: 403 })
    }
    const cleanEmail = String(email).trim().toLowerCase()
    const cleanFirst = String(first_name).trim()
    const cleanLast = String(last_name).trim()

    if (!z.email().safeParse(cleanEmail).success || cleanEmail.length > 254 ||
      typeof first_name !== "string" || typeof last_name !== "string" || typeof email !== "string" ||
      !cleanFirst || !cleanLast || cleanFirst.length > 100 || cleanLast.length > 100) {
      return NextResponse.json({ error: "Enter valid names and an email address." }, { status: 400 })
    }
    const files = parseApplicationFiles(documents)
    if (!files) {
      return NextResponse.json({ error: "Check attachment names, file types and sizes. Choose up to 12 PDF, Word, JPEG or PNG files, each up to 15 MiB and 60 MiB in total." }, { status: 400 })
    }

    // 1. Verify program exists for this institution
    const { data: program } = await admin
      .from("programs")
      .select("id, name")
      .eq("id", program_id)
      .eq("institution_id", finalInstId)
      .maybeSingle()

    if (!program) {
      return NextResponse.json({ error: "Selected qualification is invalid for this college." }, { status: 400 })
    }
    const { intakes, intakeRequired } = await availableIntakes(finalInstId)
    const chosen = intakes.find(row => row.id === intake_id)
    if ((intake_id || intakeRequired) && !chosen) {
      return NextResponse.json({ error: "This intake is closed or full. Choose an available intake." }, { status: 409 })
    }
    // Campuses without configured cohorts support an undated expression of interest.
    const intake = chosen ?? { id: null, name: "Standard Academic Intake", start_date: null, end_date: null }
    const finalIntakeId = intake.id
    let finalFeeId = null
    if (finalIntakeId) {
      const result = await admin.from("admission_fee_configurations").select("id")
        .eq("institution_id", finalInstId).eq("program_id", program_id)
        .eq("intake_id", finalIntakeId).eq("is_active", true)
        .order("version", { ascending: false }).limit(1).maybeSingle()
      if (result.error) throw result.error
      finalFeeId = result.data?.id ?? null
    }
    if (fee_configuration_id && fee_configuration_id !== finalFeeId) {
      return NextResponse.json({ error: "Fee configuration is no longer valid." }, { status: 409 })
    }

    const applicantDob = date_of_birth || body.dob || null
    const applicantGender = gender || null
    const applicantNationality = nationality || null
    const applicantCountryOfBirth = country_of_birth || body.countryOfBirth || null
    const applicantAddress = address || null
    const applicantUsi = usi || null
    const applicantPassportNumber = passport_number || null
    const applicantPassportExpiry = passport_expiry || null
    const applicantVisaType = visa_type || null
    const applicantVisaExpiry = visa_expiry || null
    const applicantEnglishEvidence = body.english_evidence || english_evidence_type || null

    const basePayload = {
      institution_id: finalInstId,
      program_id,
      intake_id: finalIntakeId,
      fee_configuration_id: finalFeeId,
      first_name: cleanFirst,
      last_name: cleanLast,
      email: cleanEmail,
      phone: phone ? String(phone).trim() : null,
      course_start_date: intake.start_date,
      course_end_date: intake.end_date,
      status: "APPLIED",
    }

    const fullPayload = {
      ...basePayload,
      date_of_birth: applicantDob,
      gender: applicantGender,
      nationality: applicantNationality,
      country_of_birth: applicantCountryOfBirth,
      address: applicantAddress,
      usi: applicantUsi,
      passport_number: applicantPassportNumber,
      passport_expiry: applicantPassportExpiry,
      visa_type: applicantVisaType,
      visa_expiry: applicantVisaExpiry,
      english_evidence: applicantEnglishEvidence,
    }

    if (slot.success && files.length) {
      return NextResponse.json({ error: "Invalid upload." }, { status: 400 })
    }
    const saved = slot.success
      ? await submitApplicationSlot(fullPayload, slot.data.id, slot.data.secret)
      : await submitApplication(fullPayload, files)
    return NextResponse.json({
      success: true,
      referenceCode: saved.reference_number,
      applicationId: saved.id,
      application: {
        program_name: program.name, intake_name: intake.name,
        start_date: intake.start_date, end_date: intake.end_date,
      },
    }, { status: 201, headers: { "Cache-Control": "private, no-store" } })
  } catch (err: unknown) {
    if (err instanceof ApplicantUploadError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    if (err && typeof err === "object" && "code" in err && err.code === "23514") {
      return NextResponse.json({ error: "Intake or application details changed. Refresh and retry." }, { status: 409 })
    }
    return NextResponse.json({ error: "Unable to submit your application. Please check the details and try again." }, { status: 500 })
  }
}
