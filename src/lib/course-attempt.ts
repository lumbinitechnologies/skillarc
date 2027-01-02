export type PublicPrompt = {q:string;options:string[]}

export type CourseAttempt = {
  revision:number
  count:number | null
  questions:PublicPrompt[] | null
  expires_at:string | null
  seconds_left:number | null
  answers:number[] | null
  source:string | null
  language:string | null
}
