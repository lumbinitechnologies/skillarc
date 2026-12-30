"use server"

import { revalidatePath } from "next/cache"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import type { ResultEvent, ResultChange } from "@/modules/gradebook/results"
import { dispatchNotification } from "@/lib/notification-service"

export async function authorizedResults(subjectId:string):Promise<ResultEvent[]> {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active || actor.isImpersonating) return []
  const session = await createSupabaseServerClient()
  const {data,error} = await session.rpc("academic_result_history",{p_subject:subjectId})
  if (error) throw new Error("Cannot load assessment history. Reload before grading.")
  return data ?? []
}

export async function saveResults(changes:ResultChange[]):Promise<
  {ok:true, events:ResultEvent[]} | {ok:false, error:string}
> {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active || actor.isImpersonating || !Array.isArray(changes) || !changes.length) {
    return { ok:false,error:"Sign in as the assigned instructor." }
  }
  const session = await createSupabaseServerClient()
  const {data,error} = await session.rpc("change_academic_results",{ p_changes:changes })
  if (error || !Array.isArray(data) || !data.length) {
    return {ok:false, error:error?.code==="40001"
      ? "The result or submission changed. Reload and review the new version."
      : "Unable to change these results. Check your assignment, score and current version."}
  }
  const events:ResultEvent[] = data
  for(const subject of new Set(events.map(row=>row.subject_id))) {
    revalidatePath(`/dashboard/faculty/subjects/${subject}`)
    revalidatePath(`/dashboard/student/subjects/${subject}`)
  }
  revalidatePath("/dashboard/student/report-card")
  revalidatePath("/dashboard/parent/grades")
  revalidatePath("/dashboard/parent/assignments")
  // Send only a generic notice following an accepted publication. Scores,
  // feedback and private drafts never appear in notification text.
  const recipients = new Set(events.filter(row=>row.action==="publish").map(row=>row.student_id))
  await Promise.allSettled([...recipients].map(userId=>dispatchNotification({
    userId,category:"grading",title:"Result published",
    message:"A course result is now available. Sign in to review it.",
    link:"/dashboard/student/grades",
  })))
  return {ok:true,events}
}
