import "server-only"

import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"
import { normalizePrivateStoragePath } from "@/lib/private-storage"
import { localSimulationEnabled, simulateLocal } from "@/lib/local-simulation"
import { isCourseText } from "@/lib/course-file"
import { calculateSimilarityScore } from "@/lib/course-overlap"

type Database = ReturnType<typeof createSupabaseAdminClient>
type Source = { id: string; revision: number; path: string | null }
type Input = { members: Source[]; ai: boolean; key: string; revision: number }
const maximumSources = 100
const maximumBytes = 5 * 1024 * 1024
const maximumText = 16_000

// Paths come from certified account-owned objects joined to the current
// response in course_comparison. Never retrieve a supplied URL or fallback
// to filenames, feedback, grades or a guessed authorship score.
async function attachment(db: Database, path: string | null) {
  if (!path || normalizePrivateStoragePath(path) !== path) return ""
  const {data, error} = await db.storage.from("assignments").download(path)
  if (error || !data) throw new Error("File unavailable")
  if (!data.size || data.size > maximumBytes) return ""
  try {
    if (isCourseText(path)) {
      return new TextDecoder("utf-8",{fatal:true}).decode(await data.arrayBuffer()).slice(0,maximumText)
    }
    if (/\.pdf$/i.test(path)) {
      const {extractText} = await import("unpdf")
      const result = await extractText(new Uint8Array(await data.arrayBuffer()), {mergePages:true})
      return result.text.slice(0,maximumText)
    }
    if (/\.docx$/i.test(path)) {
      const {extractRawText} = await import("mammoth")
      const result = await extractRawText({buffer:Buffer.from(await data.arrayBuffer())})
      return result.value.slice(0,maximumText)
    }
  } catch {
    // Damaged, encrypted or unsupported material needs manual review.
    return ""
  }
  return ""
}

const denied = {success:false, status:403, error:"Review unavailable for this submission."} as const
const changed = {success:false, status:409, error:"Submission changed. Reload to see the current version."} as const
const interrupted = {success:false, status:503, error:"Comparison interrupted. Try again."} as const
const unavailable = (code?: string) => code === "40001" ? changed : code === "42501" ? denied : interrupted
const manual = (error: string) => ({success:false, status:422, error} as const)

export async function compareSubmission(submissionId: string, revision: number) {
  try {
    const actor = await getCurrentUserContext()
    if (!actor?.is_active || actor.isImpersonating || !["FACULTY","HOD","PROGRAM_HEAD"].includes(actor.role)) {
      return denied
    }
    if (typeof submissionId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(submissionId)
        || !Number.isSafeInteger(revision) || revision < 1) {
      return {success:false, status:400, error:"Select a current submission and version."} as const
    }
    const db = createSupabaseAdminClient()
    const args = {p_actor:actor.id, p_submission:submissionId, p_revision:revision}
    const {data,error} = await db.rpc("course_comparison",args)
    if (error || !data) return unavailable(error?.code)
    const input: Input = data
    if (input.members.length > maximumSources) return manual("This class needs manual review due to its size.")
    const target = input.members.find(m => m.id === submissionId)
    if (!target) return denied
    const {data:answers,error:lookup} = await db.from("submissions")
      .select("id,revision,code_content").in("id",input.members.map(m=>m.id))
    if (lookup || !answers) return interrupted
    if (input.members.some(m=>!answers.some(a=>a.id===m.id && a.revision===m.revision))) return changed
    const text = async (source: Source) => {
      const content = answers.find(a => a.id===source.id)?.code_content ?? ""
      const extra = await attachment(db,source.path)
      return (content.trim()+"\n"+extra.trim()).trim().slice(0,maximumText)
    }
    const answer = await text(target)
    if (!answer) return manual("No readable text in this submission. Please review it manually.")
    let count = 0
    let rate = 0
    for (const member of input.members) {
      if (member.id === target.id) continue
      const other = await text(member)
      if (!other) continue
      rate = Math.max(rate,calculateSimilarityScore(answer,other))
      count++
    }
    if (!count) return manual("No other readable submissions. Please review this work manually.")

    const simulated = input.ai && localSimulationEnabled()
    if (simulated) {
      // The fixture receives a count only, even when a second integration
      // is enabled. Its result is never an academic judgment.
      const check = await simulateLocal("comparison",{count})
      if (!check || typeof check!=="object" || !("simulated" in check) || check.simulated!==true) return interrupted
    }
    const {data:recorded,error:failure} = await db.rpc("course_comparison",{
      ...args, p_key:input.key, p_rate:rate, p_compared:count,
    })
    if (failure || !recorded) return unavailable(failure?.code)
    return {success:true, status:200, rate:Number(recorded.rate), compared:Number(recorded.compared), simulated} as const
  } catch {
    return interrupted
  }
}
