"use server"

import { createSupabaseServerClient } from "@/lib/supabase-server"
import { localSimulationEnabled,simulateLocal } from "@/lib/local-simulation"

export interface CodeExecutionResponse {
  success: false
  errorType: "unavailable"
  errorMessage: string
  results: []
  allPassed: false
  totalPassed: 0
  totalTests: 0
  logs: string[]
}

/**
 * Code submitted by students is never executed by the application server.
 * Keep this action as an explicit compatibility response until an isolated,
 * reviewed execution service is available.
 */
export async function verifyCodeAction(): Promise<CodeExecutionResponse> {
  return {
    success: false,
    errorType: "unavailable",
    errorMessage: "Code execution is unavailable. Submit your work for instructor review.",
    results: [],
    allPassed: false,
    totalPassed: 0,
    totalTests: 0,
    logs: ["Automated code execution is unavailable."],
  }
}

// Simulation reports receipt of a saved synthetic sample. No answer text,
// private test cases or student identifiers leave the application process.
export async function simulateCodeCheck(assignmentId:string,subjectId:string) {
  if (!localSimulationEnabled()) return {ok:false}
  const session=await createSupabaseServerClient()
  const {data,error}=await session.rpc("course_attempt",{
    p_assignment:assignmentId, p_subject:subjectId, p_action:"read",
  })
  if(error || !data?.source || !data.language) return {ok:false}
  try {
    const lines=data.source.split("\n").length
    const result=await simulateLocal("code",{language:data.language,lines})
    return {ok:!!result && typeof result==="object" && "simulated" in result && result.simulated===true
      && "lines" in result && result.lines===lines}
  } catch {
    return {ok:false}
  }
}
