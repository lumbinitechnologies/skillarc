"use server"

import { errorMessage as readErrorMessage } from "@/lib/error-message"

import { getCurrentUserContext } from "@/lib/user-context"
import { revalidatePath } from "next/cache"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { isAcademicTimeZone } from "@/lib/academic-time-zone"
import { isCalendarDate, uniqueLocalInstant } from "@/modules/mobile/student/academic-time"

interface CreateMeetingInput {
  title: string
  subject_id: string
  section_id: string
  meeting_type: "instant" | "scheduled"
  scheduled_start?: string | null
  scheduled_end?: string | null
}

async function classroomActor() {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active || !actor.institution_id || actor.isImpersonating) {
    throw new Error("Classroom unavailable")
  }
  return actor
}

export async function createMeetingAction(input: CreateMeetingInput) {
  try {
    const supabase = await createSupabaseServerClient()
    const actor = await classroomActor()
    if (!input.title?.trim() || !input.section_id || !input.subject_id || !["instant", "scheduled"].includes(input.meeting_type)) {
      throw new Error("Title and section are required")
    }
    let start: string | null = null
    let end: string | null = null
    if (input.meeting_type === "scheduled") {
      const { data: campus, error: campusError } = await supabase.from("institutions")
        .select("academic_time_zone").eq("id", actor.institution_id).single()
      const zone = campus?.academic_time_zone
      if (campusError || !isAcademicTimeZone(zone)) throw new Error("Campus time zone unavailable")
      const parse = (value: string | null | undefined) => {
        const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(value ?? "")
        if (!match || !isCalendarDate(match[1])) return null
        return uniqueLocalInstant(match[1], Number(match[2]) * 60 + Number(match[3]), zone)
      }
      const startMs = parse(input.scheduled_start)
      const endMs = parse(input.scheduled_end)
      if (startMs === null || endMs === null || startMs >= endMs) throw new Error("Enter unambiguous campus times with the end after the start")
      start = new Date(startMs).toISOString()
      end = new Date(endMs).toISOString()
    }
    const meetingCode = `meet-${crypto.randomUUID()}`

    const { data, error } = await supabase
      .from("meetings")
      .insert({
        institution_id: actor.institution_id,
        subject_id: input.subject_id,
        section_id: input.section_id,
        faculty_id: actor.id,
        meeting_code: meetingCode,
        title: input.title.trim(),
        meeting_provider: "jitsi",
        meeting_type: input.meeting_type,
        is_active: input.meeting_type === "instant", // active immediately if instant
        scheduled_start: start,
        scheduled_end: end,
        started_at: input.meeting_type === "instant" ? new Date().toISOString() : null,
      })
      .select()
      .single()

    if (error) throw error

    revalidatePath(`/dashboard/faculty/subjects/${input.subject_id}`)
    revalidatePath(`/dashboard/student/subjects/${input.subject_id}`)
    
    return { success: true, meeting: data }
  } catch (error: unknown) {
    console.error("Error creating meeting:", error)
    return { success: false, error: readErrorMessage(error) }
  }
}

export async function startScheduledMeetingAction(meetingId: string, subjectId: string) {
  try {
    await classroomActor()
    const supabase = await createSupabaseServerClient()
    const { data, error } = await supabase.rpc("start_scheduled_classroom", { p_meeting: meetingId })
    if (error) throw error
    revalidatePath(`/dashboard/faculty/subjects/${subjectId}`)
    revalidatePath(`/dashboard/student/subjects/${subjectId}`)
    return { success: true, meeting: data }
  } catch (error: unknown) {
    return { success: false, error: readErrorMessage(error) }
  }
}

export async function endMeetingAction(meetingId: string, subjectId: string) {
  try {
    const supabase = await createSupabaseServerClient()

    const actor = await classroomActor()
    const { data, error } = await supabase
      .from("meetings")
      .update({ is_active: false })
      .eq("faculty_id", actor.id)
      .eq("subject_id", subjectId)
      .eq("is_active", true)
      .eq("id", meetingId)
      .select()
      .single()

    if (error) throw error

    revalidatePath(`/dashboard/faculty/subjects/${subjectId}`)
    revalidatePath(`/dashboard/student/subjects/${subjectId}`)

    return { success: true, meeting: data }
  } catch (error: unknown) {
    console.error("Error ending meeting:", error)
    return { success: false, error: readErrorMessage(error) }
  }
}

export async function getMeetingByCodeAction(meetingCode: string) {
  try {
    await classroomActor()
    const supabase = await createSupabaseServerClient()

    // Fetch active meeting details along with subject name & section name
    const { data: meeting, error } = await supabase
      .from("meetings")
      .select(`
        *,
        subject:subjects(name, code),
        section:sections(name)
      `)
      .eq("meeting_code", meetingCode)
      .eq("is_active", true)
      .maybeSingle()

    if (error) throw error
    return { success: true, meeting }
  } catch (error: unknown) {
    console.error("Error fetching meeting:", error)
    return { success: false, error: readErrorMessage(error) }
  }
}

export async function getActiveMeetingsAction(subjectId: string, sectionId: string) {
  try {
    await classroomActor()
    const supabase = await createSupabaseServerClient()

    const { data: meetings, error } = await supabase
      .from("meetings")
      .select(`
        *,
        faculty:users!meetings_faculty_id_fkey(name)
      `)
      .eq("subject_id", subjectId)
      .eq("section_id", sectionId)
      .eq("is_active", true)

    if (error) throw error
    return { success: true, meetings: meetings || [] }
  } catch (error: unknown) {
    console.error("Error fetching active meetings:", error)
    return { success: false, error: readErrorMessage(error), meetings: [] }
  }
}

export async function postMeetingMessageAction(
  meetingId: string,
  message: string
) {
  try {
    await classroomActor()
    const supabase = await createSupabaseServerClient()

    const { data, error } = await supabase
      .from("meeting_messages")
      .insert({
        meeting_id: meetingId,
        message: message.trim(),
      })
      .select()
      .single()

    if (error) throw error
    return { success: true, message: data }
  } catch (error: unknown) {
    console.error("Error posting meeting message:", error)
    return { success: false, error: readErrorMessage(error) }
  }
}

export async function getMeetingMessagesAction(meetingId: string) {
  try {
    await classroomActor()
    const supabase = await createSupabaseServerClient()

    const { data: messages, error } = await supabase
      .from("meeting_messages")
      .select("*")
      .eq("meeting_id", meetingId)
      .order("created_at", { ascending: true })

    if (error) throw error
    return { success: true, messages: messages || [] }
  } catch (error: unknown) {
    console.error("Error fetching meeting messages:", error)
    return { success: false, error: readErrorMessage(error), messages: [] }
  }
}

export async function recordJoinMeetingAction(meetingId: string) {
  try {
    const actor = await classroomActor()
    const supabase = await createSupabaseServerClient()

    // Upsert participant record to register attendance join timestamps
    const { data, error } = await supabase
      .from("meeting_participants")
      .upsert({
        meeting_id: meetingId,
        user_id: actor.id,
        is_present: true,
      }, {
        onConflict: "meeting_id,user_id"
      })
      .select()
      .single()

    if (error) throw error
    return { success: true, participant: data }
  } catch (error: unknown) {
    console.error("Error recording join:", error)
    return { success: false, error: readErrorMessage(error) }
  }
}

export async function recordLeaveMeetingAction(meetingId: string) {
  try {
    const actor = await classroomActor()
    const supabase = await createSupabaseServerClient()

    const { data, error } = await supabase
      .from("meeting_participants")
      .update({
        is_present: false,
      })
      .eq("meeting_id", meetingId)
      .eq("user_id", actor.id)
      .select()
      .single()

    if (error) throw error
    return { success: true, participant: data }
  } catch (error: unknown) {
    console.error("Error recording leave:", error)
    return { success: false, error: readErrorMessage(error) }
  }
}

export async function getMeetingAnalyticsAction(meetingId: string) {
  try {
    await classroomActor()
    const supabase = await createSupabaseServerClient()

    // Fetch participant logs alongside user details
    const { data: logs, error } = await supabase
      .from("meeting_participants")
      .select(`
        *,
        user:users!meeting_participants_user_id_fkey(name, email, role)
      `)
      .eq("meeting_id", meetingId)

    if (error) throw error
    return { success: true, logs: logs || [] }
  } catch (error: unknown) {
    console.error("Error fetching meeting analytics:", error)
    return { success: false, error: readErrorMessage(error), logs: [] }
  }
}
