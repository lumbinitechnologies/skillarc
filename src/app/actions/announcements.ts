"use server"

import { revalidatePath } from "next/cache"
import type { CourseAnnouncement } from "@/lib/academic-content-types"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"
import { dispatchBatchNotifications } from "@/lib/notification-service"

type StreamOperation = "read" | "post" | "reply" | "remove"
type Options = { p_body?: string; p_sections?: string[]; p_id?: string; p_title?: string }

// Both tables are server-only. The database checks the current course, full
// audience and authenticated actor together with each read or write.
async function stream(subjectId: string, operation: StreamOperation, options: Options = {}) {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active || actor.isImpersonating) return null
  const {data,error} = await createSupabaseAdminClient().rpc("course_stream", {
    p_actor:actor.id, p_subject:subjectId, p_operation:operation, ...options,
  })
  return error ? null : data
}

function refresh(subjectId: string) {
  revalidatePath(`/dashboard/faculty/subjects/${subjectId}`)
  revalidatePath(`/dashboard/student/subjects/${subjectId}`)
}

export async function getSubjectAnnouncementsAction(subjectId: string): Promise<CourseAnnouncement[]> {
  const result = await stream(subjectId,"read")
  return Array.isArray(result) ? result : []
}

export async function createSubjectAnnouncementAction(input: {
  subject_id: string
  title: string
  description: string
  section_ids: string[]
}) {
  const { subject_id, section_ids, title, description } = input
  const posts = await stream(subject_id,"post",{
    p_sections:section_ids, p_title:title, p_body:description,
  })
  const announcement: CourseAnnouncement | undefined = posts?.[0]
  if (!announcement) return {success:false,error:"Check your assigned sections and announcement, then retry."}
  try {
    const {data} = await createSupabaseAdminClient().rpc("course_notification_recipients",{
      p_subject:subject_id,p_sections:section_ids,
    })
    if (data?.length) {
      await dispatchBatchNotifications(
        data.map((recipient: { id:string }) => recipient.id), "announcements",
        "New course announcement", `A new announcement "${announcement.title}" has been posted for your class.`,
        `/dashboard/student/subjects/${subject_id}`
      )
    }
  } catch {
    console.warn("Course announcement notification unavailable")
  }
  refresh(subject_id)
  return {success:true,announcement}
}

export async function replyToAnnouncementAction(data: {
  announcement_id:string
  subject_id:string
  content:string
}) {
  const reply: NonNullable<CourseAnnouncement["replies"]>[number] | null = await stream(data.subject_id,"reply",{
    p_id:data.announcement_id, p_body:data.content,
  })
  if (!reply) return {success:false,error:"Check your course access and reply, then retry."}
  refresh(data.subject_id)
  return {success:true,reply}
}

export async function deleteSubjectAnnouncementAction(announcementId: string, subjectId: string) {
  const removed = await stream(subjectId, "remove", {p_id:announcementId})
  if (removed !== announcementId) return {success:false,error:"Only the assigned author can remove this post."}
  refresh(subjectId)
  return {success:true}
}
