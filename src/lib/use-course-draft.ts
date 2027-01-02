"use client"

import { useEffect, useEffectEvent, useRef, useState } from "react"
import { supabase } from "@/lib/supabase"
import type { CourseAttempt } from "@/lib/course-attempt"

type DraftStatus = "idle" | "busy" | "saved" | "failed" | "conflict"

export function useCourseDraft(assignment: string, subject: string, initial?: CourseAttempt | null) {
  const [status, setStatus] = useState<DraftStatus>(initial?.revision ? "saved" : "idle")
  const [saved, setSaved] = useState(initial ?? null)
  const version = useRef(initial?.revision ?? 0)
  const pending = useRef<Promise<boolean>>(Promise.resolve(true))
  const seq = useRef(0)

  const write = async (payload: Record<string, unknown>, index: number) => {
    try {
      const { data, error } = await supabase.rpc("course_attempt", {
        p_assignment: assignment,
        p_subject: subject,
        p_expected: version.current,
        ...payload,
      })
      if (error || !data) {
        if (index === seq.current) setStatus(error?.code === "40001" ? "conflict" : "failed")
        return null
      }
      const result: CourseAttempt = data
      version.current = result.revision
      setSaved(result)
      if (index === seq.current) setStatus("saved")
      return result
    } catch {
      if (index === seq.current) setStatus("failed")
      return null
    }
  }

  function start() {
    setStatus("busy")
    return write({p_action: "start"}, ++seq.current)
  }

  // Each click has a complete snapshot. Only a successful write advances
  // the revision, and the last queued selection controls the save indicator.
  function saveAnswers(answers: number[]) {
    const index = ++seq.current
    setStatus("busy")
    pending.current = pending.current.then(async () => Boolean(
      await write({p_action: "answers", p_answers: answers}, index),
    ))
  }

  async function saveCode(code: string, language: string, revision: number) {
    setStatus("busy")
    return Boolean(await write({
      p_action: "code", p_source: code, p_language: language, p_work_revision: revision,
    }, ++seq.current))
  }

  function clear() {
    version.current = 0
    setStatus("idle")
    setSaved(null)
  }

  return {status, saved, start, saveAnswers, saveCode, clear, flushed: () => pending.current}
}

// Server time is authoritative. Never extend a running clock when an
// answer is saved, a tab is backgrounded or a second tab opens the quiz.
export function useQuizClock(seconds: number | null, onExpiry: () => void) {
  const [remaining, setRemaining] = useState(seconds)
  const end = useRef<number | null>(null)
  const finished = useRef(false)
  const expire = useEffectEvent(onExpiry)
  useEffect(() => {
    if (seconds === null) return
    const estimate = performance.now() + seconds * 1000
    const until = Math.min(end.current ?? estimate, estimate)
    end.current = until
    const tick = () => {
      const left = Math.max(0, Math.ceil((until - performance.now()) / 1000))
      setRemaining(left)
      if (!left && !finished.current) {
        finished.current = true
        expire()
      }
    }
    const timeout = window.setTimeout(tick, 0)
    const id = window.setInterval(tick, 500)
    document.addEventListener("visibilitychange", tick)
    return () => {
      window.clearTimeout(timeout)
      window.clearInterval(id)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [seconds])
  return remaining
}
