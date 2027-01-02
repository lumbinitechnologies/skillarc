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

export type CampusActivitySite = {
  id: string
  name: string | null
  zone: string | null
  can_create: boolean
  can_attend: boolean
}
export type EventPhoto = { id: string; kind: "cover" | "gallery"; caption: string }
export type DashboardEvent = {
  id: string
  title: string
  institution_id: string
  campus: string | null
  department_id: string | null
  department: string | null
  event_date: string | null
  zone: string | null
  starts: string | null
  future: boolean
  venue: string | null
  description: string
  capacity: number | null
  registered: number
  tags: string[]
  state: "OPEN" | "CLOSED" | "CANCELLED"
  revision: number
  ticket: string | null
  can_attend: boolean
  can_manage: boolean
  can_register: boolean
  photos: EventPhoto[]
}

export type EventsDashboardData = {
  role: string
  name: string | null
  campuses: CampusActivitySite[]
  events: DashboardEvent[]
  departments: Array<{ id: string; name: string; institution_id: string }>
}
