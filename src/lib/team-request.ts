"use client"

import { useRef } from "react"

// Reuse the same key if the server committed a request but its response
// was lost. A new allocation or a different message is a new request.
export function useTeamRequest() {
  const pending = useRef<{key: string; body: string} | null>(null)
  return {
    forBody(body: unknown) {
      const content = JSON.stringify(body)
      if (!pending.current || pending.current.body !== content) {
        pending.current = {key: crypto.randomUUID(), body: content}
      }
      return pending.current.key
    },
    complete() {
      pending.current = null
    },
  }
}
