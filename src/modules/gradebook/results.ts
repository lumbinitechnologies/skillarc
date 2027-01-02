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

export function indexResults(events:ResultEvent[], confirmed:ResultEvent[] = []) {
  const entries = new Map<string,ResultEvent[]>()
  for(const event of events) {
    const key = resultKey(event)
    const bucket = entries.get(key) ?? []
    bucket.push(event)
    entries.set(key,bucket)
  }
  for(const event of confirmed) {
    const key = resultKey(event)
    const bucket = entries.get(key) ?? []
    if (!bucket.some(item=>item.sequence===event.sequence)) {
      entries.set(key,[...bucket,event].sort((first,second)=>first.sequence-second.sequence))
    }
  }
  return entries
}

export function assessment(index:ReturnType<typeof indexResults>, key:ResultKey, revision = 0) {
  const events = index.get(resultKey(key)) ?? []
  const latest = events.at(-1)
  const editable = events.findLast(item=>item.action !== "unpublish")
  const draft = editable?.work_revision === revision ? editable : undefined
  const release = events.findLast(item=>item.action !== "draft")
  const published = release?.action === "publish" ? release : undefined
  const canPublish = !!draft && (latest?.action === "draft" || latest?.action === "unpublish")
  const change = (action:ResultAction):ResultChange => ({
    ...key,work_revision:revision,expected:latest?.sequence ?? 0,action,
  })
  return { events, latest, draft, release, published, canPublish, change }
}
export type Assessment = ReturnType<typeof assessment>
