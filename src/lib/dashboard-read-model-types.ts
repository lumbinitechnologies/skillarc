export type CareersCampus = { id: string; name: string; today: string | null }
export type Recruiter = {
  id: string
  revision: number
  institution_id: string
  name: string
  description: string | null
  website: string | null
  archived: boolean
}
export type Drive = {
  id: string
  revision: number
  title: string
  company_id: string
  company_name: string
  institution_id: string
  campus: string
  description: string | null
  deadline: string | null
  today: string | null
  open: boolean
  closed: boolean
  archived: boolean
}
export type PlacementApplication = {
  id: string
  post: string
  title: string
  company_name: string
  status: "APPLIED" | "SHORTLISTED" | "SELECTED" | "REJECTED" | "WITHDRAWN" | null
  handling: "applicant" | "available" | "mine" | "other" | "finished" | "unavailable"
  candidate: string | null
  document: { name: string; path: string } | null
  revision: number
}
export type CareersProfile = { id: string | null; revision: number; name: string | null; path: string | null }
export type CareerStudent = {
  id: string; name: string | null; program: string | null
  company: string | null; year: number | null; institution_id: string
}
export type PlacementDashboardData = {
  role: string
  campuses: CareersCampus[]
  companies: Recruiter[]
  drives: Drive[]
  students: CareerStudent[]
  applications: PlacementApplication[]
  profile: CareersProfile | null
}

export type DashboardEvent = {
  id: string
  name: string
  department: string
  date: string
  time: string
  location: string
  description: string
  capacity: number
  filled: number
  organizer: string
  organizerRole?: string
  staff_coord_phone?: string
  student_coord?: string
  student_coord_phone?: string
  tags: string[]
  registeredUsers: string[]
  image_url?: string | null
  gallery_images?: Array<{
    url: string
    caption?: string
    uploaded_at?: string
    uploaded_by?: string
  }>
}

export type EventsDashboardData = {
  campuses?: Array<{ id: string; name: string }>
  events: DashboardEvent[]
  departments: Array<{ id: string; name: string }>
}
