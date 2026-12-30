"use client"

import { useEffect, useRef, useState } from "react"
import { requestTypedAssistantTask } from "@/lib/assistant/client"
import { Button, Card } from "@/components/placements-ui"
import type { SpeechRecognitionLike, SpeechRecognitionWindow } from "@/lib/browser-speech"

export default function CommunicationCoach() {
  const [text, setText] = useState("")
  const [recording, setRecording] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const recognition = useRef<SpeechRecognitionLike | null>(null)

  useEffect(() => () => {
    const current = recognition.current
    if (current) {
      current.onend = current.onerror = current.onresult = null
      current.stop()
    }
  }, [])

  function update(answer: string) {
    setText(answer)
    setFeedback("")
    setError("")
    setShow(false)
  }

  function toggle() {
    if (recording) {
      recognition.current?.stop()
      return
    }
    const browser = window as SpeechRecognitionWindow
    const Speech = browser.SpeechRecognition || browser.webkitSpeechRecognition
    const fallback = "Voice input unavailable. You can still type your answer."
    if (!Speech) return setError(fallback)
    try {
      const rec = new Speech()
      rec.continuous = true
      rec.interimResults = true
      rec.lang = "en-US"
      rec.onresult = event => update((text + " " + Array.from(event.results, result => result[0].transcript).join(" ")).trim().slice(0,4000))
      rec.onerror = () => { setRecording(false); setError(fallback) }
      rec.onend = () => { setRecording(false); recognition.current = null }
      recognition.current = rec
      rec.start()
      setRecording(true)
      setError("")
    } catch {
      setError(fallback)
    }
  }

  async function consult() {
    setBusy(true)
    setError("")
    try {
      const data = await requestTypedAssistantTask("communication_feedback", text)
      if (!data.text.trim()) throw new Error()
      setFeedback((data.simulated ? "Local simulation" : "Practice guidance") + "\n" + data.text)
    } catch {
      setError("Feedback unavailable. Try again.")
    } finally {
      setBusy(false)
    }
  }

  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const fillers = words.filter(word => ["um", "uh", "basically", "actually"].includes(word))
  return <Card className="max-w-3xl space-y-4">
    <h2 className="text-lg font-bold">Communication Coach</h2>
    <p>Practise with a fictional example. Your browser may send voice input to a speech service.
      Use the text field to practise without using your microphone.</p>
    <label className="block">Practice answer
      <textarea className="w-full rounded-xl border p-3" rows={6} maxLength={4000} disabled={busy || recording}
        value={text} onChange={e => update(e.target.value)} />
    </label>
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy} onClick={toggle}>{recording ? "Stop recording" : "Record Voice"}</Button>
      <Button disabled={busy || recording || !words.length} onClick={() => setShow(true)}>Evaluate Communication</Button>
      <Button variant="secondary" disabled={busy || recording} onClick={() => update("")}>Reset</Button>
    </div>
    {show && <>
      <p role="status">Words {words.length} · Distinct words {new Set(words).size} · Possible fillers {fillers.length}</p>
      <p>Read your answer aloud. Listen for repeated phrases. Requesting feedback sends your practice answer for analysis.</p>
      <Button loading={busy} disabled={recording} onClick={consult}>Request feedback</Button>
    </>}
    {feedback && <p role="status" className="whitespace-pre-line">{feedback}</p>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
  </Card>
}
