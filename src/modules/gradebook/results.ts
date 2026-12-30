export type ResultKey = {
  kind: "column" | "submission"
  target_id: string
  student_id: string
}
export type ResultAction = "draft" | "publish" | "unpublish"
export type ResultChange = ResultKey & {
  action:ResultAction
  work_revision:number
  expected:number
  score?:number
  feedback?:string | null
}
export type ResultEvent = ResultKey & {
  subject_id:string
  work_revision:number
  sequence:number
  score:number
  maximum:number
  action:ResultAction
  feedback:string | null
  actor_id:string | null
  automatic:boolean
  recorded_at:string
}

export function resultKey(key:ResultKey) {
  return [key.kind,key.target_id,key.student_id].join("/")
}

export function indexResults(events:ResultEvent[]) {
  const entries = new Map<string,ResultEvent[]>()
  for(const event of events) {
    const key = resultKey(event)
    const bucket = entries.get(key) ?? []
    bucket.push(event)
    entries.set(key,bucket)
  }
  return entries
}

export function assessment(index:ReturnType<typeof indexResults>, key:ResultKey, revision = 0) {
  const events = index.get(resultKey(key)) ?? []
  const latest = events.at(-1)
  const draft = latest?.work_revision === revision ? latest : undefined
  const release = events.findLast(item=>item.action !== "draft")
  const published = release?.action === "publish" ? release : undefined
  const canPublish = !!draft && draft.action !== "publish"
  const change = (action:ResultAction):ResultChange => ({
    ...key,work_revision:revision,expected:latest?.sequence ?? 0,action,
  })
  return { events, latest, draft, release, published, canPublish, change }
}
export type Assessment = ReturnType<typeof assessment>
