import { supabase } from "@/lib/supabase"
import { relationOne } from "@/lib/academic-content-types"
import type { TimetableWeek, Slot, Subject } from "../types/timetable.types"

export const timetableService = {
  async getSubjects(institutionId: string, semester: number, programId: string) {
    const { data, error } = await supabase.from("subjects")
      .select("id,name,code,semester,institution_id,program_id,credits,subject_type")
      .eq("institution_id", institutionId).eq("semester",semester)
      .or("program_id.eq."+programId+",program_id.is.null").order("code")
    if (error) throw error
    return (data ?? []) as Subject[]
  },

  async getFaculty(institutionId: string, sectionId: string) {
    const { data, error } = await supabase.from("faculty_subjects")
      .select("subject_id,faculty:faculty_id(id,name,email,role,is_active,institution_id)")
      .eq("institution_id",institutionId).or("section_id.eq."+sectionId+",section_id.is.null")
    if (error) throw error
    return (data ?? []).flatMap(row => {
      const faculty = relationOne(row.faculty)
      return faculty?.is_active && faculty.institution_id===institutionId
        ? [{ ...faculty, subject_id:row.subject_id }] : []
    })
  },

  async getWeeks(institutionId: string, sectionId: string, semester: number) {
    const { data,error } = await supabase.from("timetable_weeks").select("*")
      .eq("institution_id",institutionId).eq("section_id",sectionId).eq("semester",semester)
      .order("week_number")
    if (error) throw error
    return (data ?? []) as TimetableWeek[]
  },

  async createWeek({
    institutionId,
    sectionId,
    semester,
    weekNumber,
    title,
    startDate,
    endDate,
  }: {
    institutionId: string
    sectionId: string
    semester: number
    weekNumber: number
    title?: string
    startDate: string
    endDate: string
  }): Promise<TimetableWeek> {
    const { data, error } = await supabase
      .from("timetable_weeks")
      .insert({
        institution_id: institutionId,
        section_id: sectionId,
        semester,
        week_number: weekNumber,
        title: title || `Week ${weekNumber}`,
        start_date: startDate,
        end_date: endDate,
      })
      .select()
      .single()

    if (error) throw error
    return data as TimetableWeek
  },

  async updateWeek(
    week: TimetableWeek,
    updates: { title?: string; startDate?: string; endDate?: string; weekNumber?: number }
  ) {
    const payload: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (updates.title !== undefined) payload.title = updates.title
    if (updates.startDate !== undefined) payload.start_date = updates.startDate
    if (updates.endDate !== undefined) payload.end_date = updates.endDate
    if (updates.weekNumber !== undefined) payload.week_number = updates.weekNumber

    const { data, error } = await supabase
      .from("timetable_weeks")
      .update(payload)
      .eq("id", week.id)
      .eq("updated_at", week.updated_at)
      .select()
      .single()

    if (error) throw error
    return data as TimetableWeek
  },

  async deleteWeek(week: TimetableWeek, slots: Slot[]) {
    const { error } = await supabase.rpc("remove_timetable_week",{
      p_target:week.id, p_updated:week.updated_at, p_expected:slots.map(({id,updated_at})=>({id,updated_at})),
    })
    if (error) throw new Error(error.message)
  },

  async batchCreateWeeks({
    institutionId,
    sectionId,
    semester,
    count,
    startDate,
  }: {
    institutionId: string
    sectionId: string
    semester: number
    count: number
    startDate: string
  }): Promise<TimetableWeek[]> {
    const start = new Date(startDate)
    const weeksToInsert = []

    for (let i = 1; i <= count; i++) {
      const weekStart = new Date(start)
      weekStart.setUTCDate(start.getUTCDate() + (i - 1) * 7)

      const weekEnd = new Date(weekStart)
      weekEnd.setUTCDate(weekStart.getUTCDate() + 5) // Mon to Sat

      weeksToInsert.push({
        institution_id: institutionId,
        section_id: sectionId,
        semester,
        week_number: i,
        title: `Week ${i}`,
        start_date: weekStart.toISOString().split("T")[0],
        end_date: weekEnd.toISOString().split("T")[0],
      })
    }

    const { data, error } = await supabase
      .from("timetable_weeks")
      .insert(weeksToInsert)
      .select()

    if (error) throw error
    return (data ?? []) as TimetableWeek[]
  },

  async copyWeekSchedule(source: string | null, target: string, slots: Slot[]) {
    const { error } = await supabase.rpc("copy_timetable_week",{
      p_source:source,p_target:target,p_expected:slots.map(({id,updated_at})=>({id,updated_at})),
    })
    if (error) throw new Error(error.message)
  },

  async getSlots(institutionId: string, sectionId: string, semester: number, weekId: string | null): Promise<Slot[]> {
    const query = supabase.from("timetable_slots").select(`
      id,updated_at,day,period,faculty_id,week_id,room,delivery_mode,meeting_link,notes,
      faculty:users!faculty_id(name),
      subjects(id,name,code,semester,institution_id,program_id,credits,subject_type)
    `).eq("institution_id",institutionId).eq("section_id",sectionId).eq("semester",semester)
    const {data,error} = await (weekId ? query.eq("week_id",weekId) : query.is("week_id",null))
    if (error) throw error
    return (data ?? []).map(({faculty,subjects,period,...row})=>({
      ...row, period:"P"+period, faculty_name:relationOne(faculty)?.name ?? null,
      subject:relationOne(subjects) ?? undefined,
    }))
  },

  async saveSlot(section: string, semester: number, slot: Slot, remove: boolean) {
    const { subject, period, id, updated_at, day, faculty_id, room, delivery_mode, meeting_link, notes, week_id } = slot
    const { error } = await supabase.rpc("change_timetable_slot",{p_change:{
      section_id:section, semester, id, updated_at, day, period:Number(period.slice(1)), subject_id:subject?.id,
      faculty_id, room, delivery_mode, meeting_link, notes, week_id, remove,
    }})
    if (error) throw new Error(error.message)
  },
}
