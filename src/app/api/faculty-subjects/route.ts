import { NextResponse } from "next/server"
import { z } from "zod"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { ROLES } from "@/constants/roles"
import { getCurrentUserContext } from "@/lib/user-context"

const assignment = z.object({facultyId:z.string().uuid(),subjectIds:z.array(z.string().uuid())})

export async function POST(request: Request) {
  const actor = await getCurrentUserContext()
  if (!actor) return NextResponse.json({error:"Unauthorized"},{status:401})
  if (!actor.is_active || actor.isImpersonating || actor.role!==ROLES.INSTITUTION_ADMIN || !actor.institution_id)
    return NextResponse.json({error:"Forbidden"},{status:403})

  const input = assignment.safeParse(await request.json().catch(()=>null))
  if (!input.success) return NextResponse.json({error:"Check faculty and subjects."},{status:400})
  const db = await createSupabaseServerClient()
  const { error } = await db.rpc("set_campus_teaching",{
    p_faculty:input.data.facultyId,p_subjects:[...new Set(input.data.subjectIds)],
  })
  if (error) return NextResponse.json({error:"Unable to update assignments. Review the faculty and subjects."},
    {status:error.code==="42501"?403:error.code==="22023"?400:409})
  return NextResponse.json({success:true})
}
