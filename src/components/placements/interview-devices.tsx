"use client"

import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/placements-ui"
import type { SpeechRecognitionLike, SpeechRecognitionWindow } from "@/lib/browser-speech"

// A preview is local only. Closing the view, including while permission
// is pending, must release all tracks. The camera never requests audio.
export function DevicePreview() {
  const video = useRef<HTMLVideoElement>(null)
  const attempt = useRef(0)
  const stream = useRef<MediaStream | null>(null)
  const meter = useRef<AudioContext | null>(null)
  const frame = useRef<number | null>(null)
  const [mode, setMode] = useState<"camera" | "microphone" | null>(null)
  const [level, setLevel] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  function release() {
    attempt.current++
    if (frame.current != null) cancelAnimationFrame(frame.current)
    frame.current = null
    meter.current?.close().catch(() => {})
    meter.current = null
    stream.current?.getTracks().forEach(track => track.stop())
    stream.current = null
    if (video.current) video.current.srcObject = null
  }
  useEffect(() => {
    const stop = () => {
      release()
      setMode(null)
      setBusy(false)
    }
    window.addEventListener("pagehide", stop)
    return () => { window.removeEventListener("pagehide", stop); release() }
  }, [])

  async function toggle(device: "camera" | "microphone") {
    release()
    setError("")
    setMode(null)
    if (device === mode) return
    const ticket = attempt.current
    setBusy(true)
    try {
      const preview = await navigator.mediaDevices.getUserMedia({
        video: device === "camera" ? { width: 640, height: 480 } : false,
        audio: device === "microphone",
      })
      if (ticket !== attempt.current) {
        preview.getTracks().forEach(track => track.stop())
        return
      }
      stream.current = preview
      if (device === "camera" && video.current) {
        video.current.srcObject = preview
      } else {
        const audio = new AudioContext()
        meter.current = audio
        const analyser = audio.createAnalyser()
        audio.createMediaStreamSource(preview).connect(analyser)
        const bins = new Uint8Array(analyser.frequencyBinCount)
        const update = () => {
          if (ticket !== attempt.current) return
          analyser.getByteFrequencyData(bins)
          setLevel(Math.round(100 * Math.max(...bins) / 255))
          frame.current = requestAnimationFrame(update)
        }
        update()
      }
      setMode(device)
    } catch {
      if (ticket !== attempt.current) return
      release()
      setError("Device unavailable. Continue with a typed answer.")
    } finally {
      if (ticket === attempt.current || !stream.current) setBusy(false)
    }
  }

  return <section className="space-y-3">
    <h3 className="font-bold">Optional device check</h3>
    <p>Test your camera or microphone here. The preview stays on this device and stops when you leave setup.</p>
    <video aria-label="Camera preview" hidden={mode !== "camera"} ref={video} autoPlay playsInline muted
      className="w-full max-w-sm rounded-xl" />
    {mode === "microphone" && <meter aria-label="Microphone level" value={level} max={100} />}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" disabled={busy} onClick={() => toggle("camera")}>
        {mode === "camera" ? "Stop camera" : "Check camera"}
      </Button>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => toggle("microphone")}>
        {mode === "microphone" ? "Stop microphone" : "Check microphone"}
      </Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </section>
}

export function SpeechInput({ disabled, onText, onChange }: {
  disabled: boolean
  onText: (words: string) => void
  onChange: (active: boolean) => void
}) {
  const active = useRef<SpeechRecognitionLike | null>(null)
  const [listening, setListening] = useState(false)
  const [message, setMessage] = useState("")
  useEffect(() => () => {
    const rec = active.current
    if (!rec) return
    rec.onend = rec.onerror = rec.onresult = null
    rec.stop()
  }, [])

  function toggle() {
    if (active.current) {
      active.current.stop()
      return
    }
    const browser = window as SpeechRecognitionWindow
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
    const unavailable = "Voice input unavailable. Type your answer instead."
    setMessage("")
    if (!Speech) return setMessage(unavailable)
    function done() {
      active.current = null
      setListening(false)
      onChange(false)
    }
    try {
      const rec = new Speech()
      active.current = rec
      rec.continuous = true
      rec.interimResults = false
      rec.lang = "en-US"
      rec.onresult = event => {
        if (active.current !== rec) return
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) onText(event.results[i][0].transcript)
        }
      }
      rec.onerror = () => { setMessage(unavailable); done() }
      rec.onend = done
      rec.start()
      setListening(true)
      onChange(true)
    } catch {
      done()
      setMessage(unavailable)
    }
  }

  return <div className="space-y-2">
    <Button variant="secondary" type="button" disabled={disabled} onClick={toggle}>
      {listening ? "Stop recording" : "Speak response"}
    </Button>
    {message && <p role="status">{message}</p>}
  </div>
}
