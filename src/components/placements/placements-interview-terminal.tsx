"use client"

import { useEffect, useRef, useState } from "react"
import { Button, Card, Select } from "@/components/placements-ui"
import { requestTypedAssistantTask } from "@/lib/assistant/client"
import type { InterviewEvaluation, InterviewQuestion, InterviewReport } from "@/lib/assistant/tasks"
import { DevicePreview, SpeechInput } from "./interview-devices"
import { localQuestion, TARGET_COMPANIES, TARGET_ROLES, INTERVIEW_TRACKS } from "./interview-practice"

type RecordOfAnswer = {
  question: string
  answer: string
  notes: string
  evaluation: InterviewEvaluation | null
}
type Total = { role: string; date: string; count: number; score: number | null; simulated: boolean }

const field = "w-full rounded-xl border border-slate-300 bg-white p-3 text-base"
const buttons = "flex flex-wrap items-center gap-2"
const labels = { config: "Interview setup", answer: "Your response", review: "Answer review", report: "Session completed" }

function ExerciseFeedback({ value }: { value: InterviewEvaluation }) {
  return <section className="space-y-3">
    <h3 className="text-lg font-bold">Practice score {value.score}/10</h3>
    <p>{value.verdict}</p>
    <Points title="Strengths" items={value.strengths} />
    <Points title="Areas for improvement" items={value.weaknesses} />
    <Points title="Try next" items={value.improvements} />
  </section>
}

function Points({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null
  return <section>
    <h4 className="font-bold">{title}</h4>
    <ul className="list-disc space-y-1 pl-5">{items.map((text, i) => <li key={i}>{text}</li>)}</ul>
  </section>
}

function total(records: RecordOfAnswer[]) {
  if (!records.length || records.some(record => !record.evaluation)) return null
  const sum = records.reduce((points, record) => points + record.evaluation!.score, 0)
  return Math.round(sum / records.length * 10)
}

export function PlacementsInterviewTerminal() {
  const [phase, setPhase] = useState<keyof typeof labels>("config")
  const [company, setCompany] = useState("general")
  const [role, setRole] = useState("software_engineer")
  const [track, setTrack] = useState("comprehensive")
  const [difficulty, setDifficulty] = useState("Entry")
  const [count, setCount] = useState(3)
  const [readAloud, setReadAloud] = useState(false)
  const [offline, setOffline] = useState(false)
  const [question, setQuestion] = useState<InterviewQuestion>()
  const [answer, setAnswer] = useState("")
  const [notes, setNotes] = useState("")
  const [withNotes, setWithNotes] = useState(false)
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [hint, setHint] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [simulated, setSimulated] = useState(false)
  const [records, setRecords] = useState<RecordOfAnswer[]>([])
  const [report, setReport] = useState<InterviewReport>()
  const [history, setHistory] = useState<Total[]>([])
  const [expanded, setExpanded] = useState<number>()
  const [seconds, setSeconds] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; window.speechSynthesis?.cancel() }
  }, [])
  useEffect(() => {
    if (phase !== "config") heading.current?.focus()
    if (phase !== "answer" && phase !== "review") return
    const timer = setInterval(() => setSeconds(s => s + 1), 1000)
    return () => clearInterval(timer)
  }, [phase])

  function silence() {
    window.speechSynthesis?.cancel()
    setSpeaking(false)
  }

  function speak(text: string) {
    silence()
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setError("Readout unavailable. The text is shown below.")
      return
    }
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.onend = utterance.onerror = () => setSpeaking(false)
    setSpeaking(true)
    window.speechSynthesis.speak(utterance)
  }

  const job = TARGET_ROLES.find(r => r.id === role)?.label ?? role
  const scope = { role, company, track, difficulty }

  async function next() {
    if (busy) return
    silence()
    setBusy(true)
    setError("")
    const index = records.length + 1
    try {
      let item: InterviewQuestion
      if (offline) {
        item = localQuestion(role, track, index)
      } else {
        const previous = records.map(record => record.question)
        const result = await requestTypedAssistantTask("interview_question",
          "Exercise " + index + ". Create a new fictional practice question. " + JSON.stringify({ ...scope, previous }))
        if (!result.data?.question?.trim() || !Array.isArray(result.data.evaluationFocus)) throw new Error()
        item = result.data
        setSimulated(!!result.simulated)
      }
      if (!alive.current) return
      setQuestion(item)
      setAnswer("")
      setNotes("")
      setWithNotes(false)
      setHint(false)
      setPhase("answer")
      if (readAloud) speak(item.question)
    } catch {
      setError("Question unavailable. Try again.")
    } finally {
      setBusy(false)
    }
  }

  async function review() {
    if (busy || listening || !question || (!answer.trim() && !notes.trim())) return
    silence()
    setBusy(true)
    setError("")
    try {
      let evaluation: InterviewEvaluation | null = null
      if (!offline) {
        const result = await requestTypedAssistantTask("interview_answer_evaluation", JSON.stringify({
          ...scope, question: question.question, focus: question.evaluationFocus, answer, notes,
        }))
        const value = result.data
        if (!value || !Number.isFinite(value.score) || value.score < 0 || value.score > 10 ||
          !Array.isArray(value.improvements) || !Array.isArray(value.strengths) || !Array.isArray(value.weaknesses)) {
          throw new Error()
        }
        evaluation = value
      }
      if (!alive.current) return
      setRecords([...records, { question: question.question, answer, notes, evaluation }])
      setPhase("review")
      if (readAloud && evaluation) speak(evaluation.improvements.join(". ") || evaluation.verdict)
    } catch {
      setError("Feedback unavailable. Your answer is still here. Try again.")
    } finally {
      setBusy(false)
    }
  }

  async function finish() {
    if (busy || records.length !== count) return
    silence()
    setError("")
    setBusy(true)
    try {
      if (!offline) {
        // The summary uses the evaluations, never raw answers, code or names.
        const scores = records.map(({ evaluation }) => ({
          score: evaluation?.score, improvement: evaluation?.improvements[0]?.slice(0, 350),
          strength: evaluation?.strengths[0]?.slice(0, 350),
        }))
        const result = await requestTypedAssistantTask("interview_report", JSON.stringify({ ...scope, scores }))
        if (!result.data?.summary?.trim() || !Array.isArray(result.data.preparationPlan)) throw new Error()
        setReport(result.data)
      }
      setHistory([{ role: job, date: new Date().toLocaleDateString(), count, score: total(records), simulated }, ...history].slice(0, 5))
      setPhase("report")
    } catch {
      setError("Summary unavailable. Retry to finish this session.")
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    silence()
    setListening(false)
    setError("")
    setRecords([])
    setQuestion(undefined)
    setReport(undefined)
    setExpanded(undefined)
    setAnswer("")
    setNotes("")
    setSeconds(0)
    setSimulated(false)
    setPhase("config")
  }

  const last = records[records.length - 1]
  const active = phase === "answer" || phase === "review"
  return <Card className="max-w-4xl space-y-5 [overflow-wrap:anywhere]">
    <header className="space-y-1">
      <h2 ref={heading} tabIndex={-1} className="text-xl font-bold">{labels[phase]}</h2>
      <p>Use fictional examples. This exercise has no effect on applications or grades.</p>
      {active && <div className="flex flex-wrap justify-between gap-2 font-bold text-[#14234B]">
        <span>Question {records.length + (phase === "answer" ? 1 : 0)} of {count}</span>
        <span>Elapsed {Math.floor(seconds / 60)}m {seconds % 60}s</span>
      </div>}
      {simulated && <p className="font-bold text-amber-900">Local simulation · Feedback and scores are synthetic.</p>}
    </header>
    {phase === "config" && <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Target company
          <Select disabled={busy} value={company} onChange={e => setCompany(e.target.value)}>
            {TARGET_COMPANIES.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </label>
        <label>Target role
          <Select disabled={busy} value={role} onChange={e => setRole(e.target.value)}>
            {TARGET_ROLES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
          </Select>
        </label>
        <label>Interview track
          <Select disabled={busy} value={track} onChange={e => setTrack(e.target.value)}>
            {INTERVIEW_TRACKS.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </Select>
        </label>
        <label>Difficulty
          <Select disabled={busy} value={difficulty} onChange={e => setDifficulty(e.target.value)}>
            {["Entry", "Mid", "Senior"].map(name => <option key={name}>{name}</option>)}
          </Select>
        </label>
        <label>Questions
          <Select disabled={busy} value={count} onChange={e => setCount(Number(e.target.value))}>
            {[3, 5, 8].map(n => <option key={n}>{n}</option>)}
          </Select>
        </label>
      </div>
      <DevicePreview />
      <p>Speech services may send text or audio to your browser provider. You can type your answers and leave voice off.</p>
      <label className="block"><input disabled={busy} type="checkbox" checked={readAloud}
        onChange={e => setReadAloud(e.target.checked)} /> Enable Voice Readout</label>
      <label className="block"><input disabled={busy} type="checkbox" checked={offline}
        onChange={e => setOffline(e.target.checked)} /> Use the local question bank for self-review</label>
      <p>{offline ? "Use a fixed set of exercises without automated scoring. Your answers stay on this page." :
        "Practice requests send the selected options, your answer and any notes for AI feedback. Omit personal or confidential details."}</p>
      <Button loading={busy} onClick={next}>Start practice interview</Button>
      {history.length > 0 && <section className="space-y-2">
        <h3 className="font-bold">Recent practice on this page</h3>
        {history.map((item, index) => <p key={index}>{item.date} · {item.role} · {item.count} questions ·
          {item.score == null ? " Self-review" : " " + item.score + "%"}{item.simulated && " (simulated)"}</p>)}
        <Button variant="secondary" onClick={() => setHistory([])}>Clear practice history</Button>
      </section>}
    </>}
    {active && question && <>
      <p className="text-base font-semibold">{question.question}</p>
      <div className={buttons}>
        <Button variant="secondary" onClick={() => speaking ? silence() : speak(question.question)}>
          {speaking ? "Stop readout" : "Listen to question"}
        </Button>
        {!!question.evaluationFocus.length && <Button variant="secondary" aria-expanded={hint} onClick={() => setHint(!hint)}>
          {hint ? "Hide hint" : "Show hint"}
        </Button>}
        <Button variant="secondary" disabled={busy} onClick={reset}>Quit session</Button>
      </div>
      {hint && <Points title="Things to consider" items={question.evaluationFocus} />}
    </>}
    {phase === "answer" && <>
      <label className="block">Your answer
        <textarea className={field} value={answer} rows={6} maxLength={4000} disabled={busy}
          onChange={event => setAnswer(event.target.value)} />
      </label>
      <div className={buttons}>
        <SpeechInput disabled={busy} onText={words => setAnswer(old => (old + " " + words).trim().slice(0, 4000))}
          onChange={value => { if (value) silence(); setListening(value) }} />
        <Button disabled={busy} variant="secondary" aria-expanded={withNotes} onClick={() => setWithNotes(!withNotes)}>
          {withNotes ? "Hide code or notes" : notes ? "Show code or notes" : "Add code or notes"}
        </Button>
      </div>
      {withNotes ? <label className="block">Code or notes
        <textarea value={notes} className={field + " font-mono"} rows={4} disabled={busy} maxLength={4000}
          onChange={event => setNotes(event.target.value)} />
      </label> : notes && <p>Your saved notes will be included in this answer.</p>}
      <Button disabled={listening || (!answer.trim() && !notes.trim())} loading={busy} onClick={review}>Review answer</Button>
    </>}
    {phase === "review" && last && <>
      {last.evaluation ? <ExerciseFeedback value={last.evaluation} /> :
        <Points title="Review your reasoning" items={question?.evaluationFocus ?? []} />}
      {records.length === count ?
        <Button loading={busy} onClick={finish}>Review session</Button> :
        <Button loading={busy} onClick={next}>Next question</Button>}
    </>}
    {phase === "report" && <>
      {report && <>
        <p className="text-2xl font-bold">Average practice score {total(records)}%</p>
        <p>{report.summary}</p>
        <Points title="Strengths" items={report.strengths} />
        <Points title="Areas for improvement" items={report.areasToImprove} />
        <Points title="Preparation plan" items={report.preparationPlan} />
      </>}
      {records.map((item, i) => <section key={i} className="space-y-3">
        <Button variant="secondary" aria-expanded={expanded === i} onClick={() => setExpanded(expanded === i ? undefined : i)}>
          Review question {i + 1}
        </Button>
        {expanded === i && <>
          <p className="font-bold">{item.question}</p>
          <p className="whitespace-pre-line">{item.answer}</p>
          {item.notes && <pre className="whitespace-pre-wrap">{item.notes}</pre>}
          {item.evaluation && <ExerciseFeedback value={item.evaluation} />}
        </>}
      </section>)}
      <Button onClick={reset}>Start another session</Button>
    </>}
    {busy && <p role="status">Preparing the next step…</p>}
    {error && <p role="alert" className="font-bold text-rose-800">{error}</p>}
  </Card>
}
