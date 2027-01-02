"use client"

import React, { useState, useEffect, useRef } from "react"
import { useRouter } from "next/navigation"
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  PhoneOff,
  Users,
  MessageSquare,
  Copy,
  Circle,
  Clock,
  Pencil,
  X,
  Play,
  Loader2,
  CheckCircle2,
  MonitorUp,
  MonitorX,
  LayoutGrid,
  Hand,
  Sparkles,
  Split,
  Search,
  MoreHorizontal,
  Smile,
  ChevronDown
} from "lucide-react"

import { supabase } from "@/lib/supabase"
import {
  endMeetingAction,
  getMeetingByCodeAction,
  postMeetingMessageAction,
  getMeetingMessagesAction,
  recordJoinMeetingAction,
  recordLeaveMeetingAction,
  getMeetingAnalyticsAction
} from "@/app/actions/meetings"

import Whiteboard from "@/components/video-meeting/whiteboard"
import VirtualBackgrounds, { VirtualBg } from "@/components/video-meeting/virtual-backgrounds"
import BreakoutRooms from "@/components/video-meeting/breakout-rooms"
import FloatingReactions, { ReactionItem } from "@/components/video-meeting/floating-reactions"
import type { TableRow } from "@/lib/database-row"

type JitsiEvent = {
  muted?: boolean
  on?: boolean
  handRaised?: boolean
  displayName?: string
}
interface JitsiApi {
  addEventListener(event: string, listener: (payload: JitsiEvent) => void): void
  executeCommand(command: string, ...args: unknown[]): void
  dispose(): void
}
interface JitsiConstructor {
  new(domain: string, options: Record<string, unknown>): JitsiApi
}
type Meeting = TableRow<"meetings"> & {
  subject?: { name: string | null; code: string | null } | null
  section?: { name: string | null } | null
}
type MeetingMessage = TableRow<"meeting_messages">
type ParticipantUser = { name: string | null; email: string | null; role: string | null }
type MeetingParticipant = TableRow<"meeting_participants"> & { user: ParticipantUser | null }
interface MeetingSummaryParticipant {
  id: string
  name: string
  email: string
  role: string
  joinedAt: string | null
  leftAt: string | null
  durationSeconds: number
  isPresent: boolean
}
interface MeetingSummary {
  totalParticipants: number
  presentCount: number
  averageDurationSeconds: number
  totalDurationSeconds: number
  participants: MeetingSummaryParticipant[]
}

function readMeetingMessage(value: unknown): MeetingMessage | null {
  if (!value || typeof value !== "object") return null
  const message = value as Record<string, unknown>
  if (typeof message.id !== "string" || typeof message.meeting_id !== "string" || typeof message.institution_id !== "string" || typeof message.message !== "string" || typeof message.sender_id !== "string" || typeof message.sender_name !== "string") return null
  return {
    id: message.id,
    meeting_id: message.meeting_id,
    institution_id: message.institution_id,
    message: message.message,
    sender_id: message.sender_id,
    sender_name: message.sender_name,
    created_at: typeof message.created_at === "string" ? message.created_at : null,
    is_deleted: typeof message.is_deleted === "boolean" ? message.is_deleted : null,
  }
}

// Extend window interface for Jitsi Meet external script
declare global {
  interface Window {
    JitsiMeetExternalAPI?: JitsiConstructor
  }
}

interface UserSession {
  id: string
  name: string
  email: string
  role: "faculty" | "student"
  institutionId: string
}

interface MeetingRoomClientProps {
  user: UserSession
  meeting: Meeting
}

const JAAS_APP_ID = process.env.NEXT_PUBLIC_JAAS_APP_ID || "vpaas-magic-cookie-d08c4a10b6d548079ff833f1e0db5ffc"
const JAAS_DOMAIN = "8x8.vc"

export function MeetingRoomClient({ user, meeting }: MeetingRoomClientProps) {
  const router = useRouter()
  
  // Call status bindings (linked directly with Jitsi/8x8 JaaS)
  const [isMuted, setIsMuted] = useState(false)
  const [isVideoOn, setIsVideoOn] = useState(true)
  const [isScreenSharing, setIsScreenSharing] = useState(false)
  const [isHandRaised, setIsHandRaised] = useState(false)
  const [isRecording, setIsRecording] = useState(false)
  
  const jitsiApiRef = useRef<JitsiApi | null>(null)
  const [duration, setDuration] = useState(0)

  // Side panels toggles
  const [activePanel, setActivePanel] = useState<"chat" | "participants" | "whiteboard" | "backgrounds" | "breakout" | null>(null)
  const [whiteboardMode, setWhiteboardMode] = useState<"split" | "fullscreen">("split")
  const [currentBg, setCurrentBg] = useState<VirtualBg>({ id: "none", name: "None (Real Camera)" })
  const [showMobileMoreMenu, setShowMobileMoreMenu] = useState(false)
  const [showMobileReactions, setShowMobileReactions] = useState(false)

  // Synchronized chat feed
  const [chatMessages, setChatMessages] = useState<MeetingMessage[]>([])
  const [messageInput, setMessageInput] = useState("")
  const chatEndRef = useRef<HTMLDivElement>(null)

  // Synchronized participant list
  const [activeParticipants, setActiveParticipants] = useState<MeetingParticipant[]>([])
  const [participantSearch, setParticipantSearch] = useState("")

  // Floating reactions emitter
  const [reactions, setReactions] = useState<ReactionItem[]>([])
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null)

  // Notifications
  const [toast, setToast] = useState<{ message: string; type: "info" | "success" | "warning" | "error" } | null>(null)
  const [meetingSummary, setMeetingSummary] = useState<MeetingSummary | null>(null)
  const [showMeetingSummary, setShowMeetingSummary] = useState(false)
  const [joined, setJoined] = useState(false)
  const [videoAttempt, setVideoAttempt] = useState(0)
  const [videoUnavailable, setVideoUnavailable] = useState(false)
  const joinRecordedRef = useRef(false)
  const leaveRecordedRef = useRef(false)

  const addToast = (msg: string, type: "info" | "success" | "warning" | "error" = "info") => {
    setToast({ message: msg, type })
    setTimeout(() => setToast(null), 3000)
  }

  // 1. Load 8x8 JaaS external script and initialize room
  const buildMeetingSummary = async (): Promise<MeetingSummary | null> => {
    if (!meeting.id) return null

    try {
      const analyticsResult = await getMeetingAnalyticsAction(meeting.id)
      if (!analyticsResult.success || !Array.isArray(analyticsResult.logs)) {
        return null
      }

      const logs = analyticsResult.logs
      const participants = logs.map((log) => {
        const joinedAt = log.joined_at ? new Date(log.joined_at).getTime() : null
        const leftAt = log.left_at ? new Date(log.left_at).getTime() : null
        const durationSeconds = joinedAt && leftAt ? Math.max(0, Math.round((leftAt - joinedAt) / 1000)) : 0

        return {
          id: log.user_id,
          name: log.user?.name || "Unknown",
          email: log.user?.email || "",
          role: log.user?.role || "student",
          joinedAt: log.joined_at,
          leftAt: log.left_at,
          durationSeconds,
          isPresent: log.is_present !== false,
        }
      })

      const totalDurationSeconds = participants.reduce((sum, participant) => sum + participant.durationSeconds, 0)
      const averageDurationSeconds = participants.length > 0 ? Math.round(totalDurationSeconds / participants.length) : 0
      const presentCount = participants.filter((participant) => participant.isPresent).length

      return {
        totalParticipants: participants.length,
        presentCount,
        averageDurationSeconds,
        totalDurationSeconds,
        participants,
      }
    } catch (error) {
      console.error("Error building meeting summary:", error)
      return null
    }
  }

  async function refreshParticipants() {
    if (!meeting?.id) return
    const res = await getMeetingAnalyticsAction(meeting.id)
    if (res.success && Array.isArray(res.logs)) {
      setActiveParticipants(res.logs)
    }
  }

  async function handleEndCall() {
    if (leaveRecordedRef.current) return
    leaveRecordedRef.current = true
    const result = user.role === "faculty" && meeting.subject_id
      ? await endMeetingAction(meeting.id, meeting.subject_id)
      : await recordLeaveMeetingAction(meeting.id)
    if (!result.success) {
      leaveRecordedRef.current = false
      addToast("Could not leave the class. Please try again.", "error")
      return
    }
    setJoined(false)
    const summary = await buildMeetingSummary()
    setMeetingSummary(summary)
    setShowMeetingSummary(true)

    if (jitsiApiRef.current) {
      try { jitsiApiRef.current.dispose() } catch (e) {}
    }

    window.setTimeout(() => {
      router.push(meeting.subject_id ? `/dashboard/${user.role}/subjects/${meeting.subject_id}` : `/dashboard/${user.role}/subjects`)
    }, 1400)
  }

  function handleEmitReaction(emoji: string) {
    const rid = crypto.randomUUID()
    const randomX = 20 + (Number.parseInt(rid.slice(0, 2), 16) % 60)
    if (channelRef.current) {
      channelRef.current.send({
        type: "broadcast",
        event: "reaction",
        payload: { emoji, x: randomX }
      })
    }
    setReactions(prev => [...prev, { id: rid, emoji, x: randomX }])
    setTimeout(() => setReactions(prev => prev.filter(r => r.id !== rid)), 4000)
  }

  useEffect(() => {
    if (!joined) return
    let isDisposed = false
    const scriptSrc = `https://${JAAS_DOMAIN}/${JAAS_APP_ID}/external_api.js`
    let script = document.querySelector<HTMLScriptElement>(`script[src="${scriptSrc}"]`)
    const timeout = window.setTimeout(onVideoError, 15000)

    function onVideoError() {
      window.clearTimeout(timeout)
      if (isDisposed) return
      if (!window.JitsiMeetExternalAPI) script?.remove()
      setVideoUnavailable(true)
    }

    function initJaaS() {
      if (isDisposed) return
      if (!window.JitsiMeetExternalAPI) {
        onVideoError()
        return
      }
      const container = document.getElementById("jaas-container")
      if (!container) return

      // Prevent duplicate iframe creation
      if (container.children.length > 0 && jitsiApiRef.current) return

      // Scope room name under tenant app ID for isolated room security
      const roomName = `${JAAS_APP_ID}/skillarc-lecture-${meeting.meeting_code}`
      const options = {
        roomName,
        width: "100%",
        height: "100%",
        parentNode: container,
        userInfo: {
          displayName: user.name,
          email: user.email,
        },
        configOverwrite: {
          startWithAudioMuted: false,
          startWithVideoMuted: false,
          prejoinPageEnabled: false,
          disableDeepLinking: true,
          hideConferenceSubject: true,
          disablePolls: true,
          toolbarButtons: [], // Disables JaaS duplicate toolbar
        },
        interfaceConfigOverwrite: {
          SHOW_JITSI_WATERMARK: false,
          SHOW_WATERMARK_FOR_GUESTS: false,
          SHOW_BRAND_WATERMARK: false,
          TOOLBAR_BUTTONS: [], // Disables JaaS duplicate toolbar
          DISABLE_JOIN_LEAVE_NOTIFICATIONS: true,
        },
      }

      try {
        const api = new window.JitsiMeetExternalAPI(JAAS_DOMAIN, options)
        jitsiApiRef.current = api
        window.clearTimeout(timeout)

        api.addEventListener("videoMuteStatusChanged", (e) => {
          setIsVideoOn(e.muted === false)
        })
        api.addEventListener("audioMuteStatusChanged", (e) => {
          setIsMuted(e.muted === true)
        })
        api.addEventListener("screenSharingStatusChanged", (e) => {
          setIsScreenSharing(e.on === true)
        })
        api.addEventListener("raiseHandUpdated", (e) => {
          setIsHandRaised(Boolean(e?.handRaised))
        })
        api.addEventListener("participantJoined", (e) => {
          addToast(`${e.displayName || "A participant"} joined the lecture`, "info")
          refreshParticipants()
        })
        api.addEventListener("participantLeft", () => {
          refreshParticipants()
        })
        api.addEventListener("readyToClose", () => {
          handleEndCall()
        })

      } catch (err) {
        console.error("Failed to initialize 8x8 JaaS:", err)
        onVideoError()
      }
    }

    if (window.JitsiMeetExternalAPI) {
      initJaaS()
    } else {
      if (!script) {
        script = document.createElement("script")
        script.src = scriptSrc
        script.async = true
      }
      script.addEventListener("load", initJaaS)
      script.addEventListener("error", onVideoError)
      if (!script.isConnected) document.body.appendChild(script)
    }

    return () => {
      isDisposed = true
      window.clearTimeout(timeout)
      script?.removeEventListener("load", initJaaS)
      script?.removeEventListener("error", onVideoError)
      if (!window.JitsiMeetExternalAPI) script?.remove()
      if (jitsiApiRef.current) {
        try {
          jitsiApiRef.current.dispose()
        } catch {}
        jitsiApiRef.current = null
      }
    }
  }, [joined, meeting.meeting_code, user.name, user.email, videoAttempt])

  // Custom Toolbar Controls linked to Jitsi Meet Commands
  const toggleCamera = () => {
    if (jitsiApiRef.current) {
      jitsiApiRef.current.executeCommand("toggleVideo")
    }
  }

  const toggleMute = () => {
    if (jitsiApiRef.current) {
      jitsiApiRef.current.executeCommand("toggleAudio")
    }
  }

  const toggleScreenShare = () => {
    if (jitsiApiRef.current) {
      jitsiApiRef.current.executeCommand("toggleShareScreen")
    }
  }

  const toggleTileView = () => {
    if (jitsiApiRef.current) {
      jitsiApiRef.current.executeCommand("toggleTileView")
      addToast("Toggled view layout", "info")
    }
  }

  const toggleRaiseHand = () => {
    if (jitsiApiRef.current) {
      jitsiApiRef.current.executeCommand("toggleRaiseHand")
    }
    const nextHand = !isHandRaised
    setIsHandRaised(nextHand)
    if (nextHand) {
      handleEmitReaction("✋")
      addToast("Hand raised", "info")
    }
  }

  const handleSelectBackground = (bg: VirtualBg) => {
    setCurrentBg(bg)
    if (jitsiApiRef.current) {
      try {
        jitsiApiRef.current.executeCommand("toggleVirtualBackgroundDialog")
      } catch {}
    }
    addToast(`Selected background: ${bg.name}`, "info")
  }



  useEffect(() => {
    const registerJoin = async () => {
      if (!meeting?.id || !user?.id || joinRecordedRef.current) return
      joinRecordedRef.current = true
      const result = await recordJoinMeetingAction(meeting.id)
      if (!result.success) {
        router.replace(`/dashboard/${user.role}/subjects`)
        return
      }
      setJoined(true)
    }

    void registerJoin()
  }, [meeting?.id, user?.id, user.role, router])

  // Recheck live membership even without a realtime subscription. Database
  // authorization is evaluated on every read and write including chat.
  useEffect(() => {
    if (!joined) return
    let cancelled = false
    const timer = window.setInterval(async () => {
      const check = await getMeetingByCodeAction(meeting.meeting_code)
      if (!cancelled && !leaveRecordedRef.current && !check.meeting) {
        setJoined(false)
        router.replace(`/dashboard/${user.role}/subjects`)
      }
    }, 10000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [joined, meeting.meeting_code, user.role, router])

  useEffect(() => {
    return () => {
      if (!meeting?.id || !user?.id || leaveRecordedRef.current) return
      leaveRecordedRef.current = true
      void recordLeaveMeetingAction(meeting.id)
    }
  }, [meeting?.id, user?.id])

  // 2. Fetch Chat messages and subscribe to supabase Realtime Channel
  useEffect(() => {
    if (!joined) return
    const fetchMessages = async () => {
      const res = await getMeetingMessagesAction(meeting.id)
      if (res.success && res.messages) {
        setChatMessages(res.messages)
      }
    }

    fetchMessages()
    refreshParticipants()

    const channel = supabase
      .channel(`meeting:${meeting.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "meeting_messages",
          filter: `meeting_id=eq.${meeting.id}`,
        },
        (payload) => {
          const newMsg = readMeetingMessage(payload.new)
          if (!newMsg) return
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === newMsg.id)) return prev
            return [...prev, newMsg]
          })
        }
      )
      .on("broadcast", { event: "reaction" }, ({ payload }) => {
        const rid = `reaction-${Date.now()}-${Math.random()}`
        setReactions(prev => [...prev, { id: rid, emoji: payload.emoji, x: payload.x }])
        setTimeout(() => setReactions(prev => prev.filter(r => r.id !== rid)), 4000)
      })
      .subscribe()

    channelRef.current = channel

    return () => {
      supabase.removeChannel(channel)
    }
  }, [joined, meeting.id])

  // Scroll chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [chatMessages])

  // Emit Reaction to all peers


  // Send message
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!messageInput.trim()) return

    const msg = messageInput.trim()
    setMessageInput("")

    const result = await postMeetingMessageAction(meeting.id, msg)
    const saved = readMeetingMessage(result.message)
    if (!result.success || !saved) {
      setMessageInput(msg)
      addToast("Unable to send this message. Please try again.", "error")
      return
    }
    setChatMessages(previous => previous.some(item => item.id === saved.id) ? previous : [...previous, saved])
  }

  // Meeting timer loop
  useEffect(() => {
    const interval = setInterval(() => {
      setDuration((prev) => prev + 1)
    }, 1000)
    return () => clearInterval(interval)
  }, [])

  const formatTimer = (secs: number) => {
    const h = Math.floor(secs / 3600)
    const m = Math.floor((secs % 3600) / 60)
    const s = secs % 60
    return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`
  }



  // End / Leave call


  const handleCopyLink = () => {
    navigator.clipboard.writeText(meeting.meeting_code)
    addToast("Meeting code copied to clipboard!", "success")
  }

  const filteredParticipants = activeParticipants.filter((p) => {
    const name = p.user?.name || ""
    const email = p.user?.email || ""
    const term = participantSearch.toLowerCase()
    return name.toLowerCase().includes(term) || email.toLowerCase().includes(term)
  })

  return (
    <div className="fixed inset-0 bg-slate-950 text-white flex flex-col font-sans select-none overflow-hidden">
      
      {/* 1. Meeting Header - Fully Responsive */}
      <div className="flex items-center justify-between px-3 sm:px-6 py-2.5 sm:py-3.5 bg-slate-950/95 border-b border-white/10 z-30 flex-shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 mr-2">
          <div className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full border text-[10px] sm:text-xs font-extrabold flex-shrink-0 ${
            isRecording ? "bg-red-500/15 border-red-500/35 text-red-300 animate-pulse" : "bg-emerald-500/12 border-emerald-500/25 text-emerald-400"
          }`}>
            <Circle className={`w-2 h-2 sm:w-2.5 sm:h-2.5 fill-current ${isRecording ? "text-red-500 animate-pulse" : "text-emerald-500"}`} />
            <span className="hidden sm:inline">{isRecording ? "RECORDING" : "LIVE CLASS"}</span>
            <span className="sm:hidden">{isRecording ? "REC" : "LIVE"}</span>
          </div>

          <div className="w-px h-4 sm:h-5 bg-white/10 flex-shrink-0" />

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h1 className="font-extrabold text-xs sm:text-sm text-white tracking-tight truncate">{meeting.title}</h1>
              {user.role === "faculty" && (
                <span className="bg-[#E57D37] text-[8px] sm:text-[9px] font-extrabold px-1.5 py-0.5 rounded text-white uppercase tracking-wider flex-shrink-0">Host</span>
              )}
            </div>
            <p className="text-[9px] sm:text-[10px] text-slate-400 font-bold uppercase truncate">
              {meeting.subject?.code ? `${meeting.subject.code} • ` : ""}<span className="font-mono text-[#E57D37] select-all cursor-pointer font-bold" onClick={handleCopyLink}>{meeting.meeting_code}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-3 flex-shrink-0">
          <div className="flex items-center gap-1 bg-slate-900 border border-white/5 rounded-lg sm:rounded-xl px-2 sm:px-3 py-1 sm:py-2 text-[10px] sm:text-xs font-bold text-slate-300 font-mono">
            <Clock size={12} className="text-slate-500" />
            {formatTimer(duration)}
          </div>
          <button
            onClick={handleCopyLink}
            className="flex items-center gap-1 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg sm:rounded-xl px-2 sm:px-3 py-1 sm:py-2 text-[10px] sm:text-xs font-bold transition-all cursor-pointer text-slate-200"
            title="Copy Meeting Code"
          >
            <Copy size={12} />
            <span className="hidden md:inline">Copy Code</span>
          </button>
        </div>
      </div>

      {/* 2. Meeting Body Workspace */}
      <div className="flex-grow flex overflow-hidden relative">
        <FloatingReactions reactions={reactions} />

        {showMeetingSummary && meetingSummary && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
            <div className="w-full max-w-2xl rounded-3xl border border-white/10 bg-slate-900/95 p-5 sm:p-6 shadow-2xl">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#EAAD62]">Meeting analysis</p>
                  <h2 className="text-lg sm:text-xl font-bold text-white">Attendance and duration summary</h2>
                </div>
                <div className="rounded-full border border-emerald-400/20 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
                  Completed
                </div>
              </div>

              <div className="grid gap-3 grid-cols-3 mb-5">
                <div className="rounded-2xl border border-white/10 bg-slate-950/80 p-3">
                  <p className="text-[10px] sm:text-[11px] uppercase tracking-[0.2em] text-slate-500">Joined</p>
                  <p className="text-lg sm:text-xl font-bold text-white">{meetingSummary.presentCount}/{meetingSummary.totalParticipants}</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-slate-950/80 p-3">
                  <p className="text-[10px] sm:text-[11px] uppercase tracking-[0.2em] text-slate-500">Avg. duration</p>
                  <p className="text-lg sm:text-xl font-bold text-white">{Math.floor(meetingSummary.averageDurationSeconds / 60)}m</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-slate-950/80 p-3">
                  <p className="text-[10px] sm:text-[11px] uppercase tracking-[0.2em] text-slate-500">Total session</p>
                  <p className="text-lg sm:text-xl font-bold text-white">{Math.floor(meetingSummary.totalDurationSeconds / 60)}m</p>
                </div>
              </div>

              <div className="max-h-56 overflow-y-auto rounded-2xl border border-white/10 bg-slate-950/70 p-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Participants</p>
                <div className="space-y-2">
                  {meetingSummary.participants.map((participant) => (
                    <div key={participant.id} className="flex items-center justify-between rounded-xl border border-white/5 bg-slate-900/70 px-3 py-2 text-xs sm:text-sm">
                      <div>
                        <p className="font-semibold text-white">{participant.name}</p>
                        <p className="text-[10px] sm:text-xs text-slate-500">{participant.email || participant.role}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold text-slate-200">{participant.isPresent ? "Joined" : "Left"}</p>
                        <p className="text-[10px] sm:text-xs text-slate-500">{Math.floor(participant.durationSeconds / 60)}m</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Video feed canvas + Whiteboard Workspace */}
        <div className="flex-grow flex p-1 sm:p-3 md:p-5 gap-3 items-center justify-center relative overflow-hidden bg-slate-900/40">
          
          {/* Whiteboard in Split View Mode (Desktop only) */}
          {activePanel === "whiteboard" && whiteboardMode === "split" && (
            <div className="hidden md:flex flex-1 h-full min-w-0 animate-in fade-in zoom-in-95 duration-200">
              <Whiteboard
                onToast={addToast}
                onClose={() => setActivePanel(null)}
                isFullScreen={false}
                onToggleFullScreen={() => setWhiteboardMode("fullscreen")}
              />
            </div>
          )}

          {/* Video Container (ALWAYS MOUNTED IN DOM - RESIZES SMOOTHLY WITHOUT CALL DROPS) */}
          <div
            className={`h-full transition-all duration-300 relative border border-white/10 rounded-2xl sm:rounded-3xl overflow-hidden shadow-2xl bg-slate-950 ${
              activePanel === "whiteboard" && whiteboardMode === "split"
                ? "hidden md:block w-[360px] lg:w-[460px] flex-shrink-0"
                : activePanel === "whiteboard"
                ? "fixed bottom-20 right-4 w-48 sm:w-72 h-32 sm:h-44 z-40 ring-2 ring-[#E57D37]/50 shadow-2xl"
                : "w-full flex-grow"
            }`}
          >
            {/* JaaS 8x8 Meet Mount Node */}
            <div id="jaas-container" className="w-full h-full" />
            {videoUnavailable && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950 p-4 text-center text-white">
                <p role="alert">Video is unavailable. You can retry while staying in the classroom.</p>
                <button type="button" className="rounded-lg border border-white/30 px-4 py-2 text-sm font-semibold"
                  onClick={() => { setVideoUnavailable(false); setVideoAttempt(attempt => attempt + 1) }}>
                  Retry video
                </button>
              </div>
            )}
          </div>

          {/* Whiteboard in Fullscreen Mode or on Mobile */}
          {activePanel === "whiteboard" && (whiteboardMode === "fullscreen" || typeof window !== "undefined") && (
            <div className={`inset-1 sm:inset-3 md:inset-5 z-20 animate-in fade-in zoom-in-95 duration-200 ${
              whiteboardMode === "fullscreen" ? "absolute" : "absolute md:hidden"
            }`}>
              <Whiteboard
                onToast={addToast}
                onClose={() => setActivePanel(null)}
                isFullScreen={true}
                onToggleFullScreen={() => setWhiteboardMode("split")}
              />
            </div>
          )}
        </div>

        {/* Dynamic side drawers - Responsive for Mobile & Desktop */}
        {activePanel && activePanel !== "whiteboard" && (
          <div className="fixed inset-x-0 bottom-0 top-12 md:static md:w-80 border-l border-white/10 bg-slate-950 flex flex-col flex-shrink-0 z-50 md:z-30 animate-in slide-in-from-bottom-5 md:slide-in-from-right duration-200">
            
            {/* 1. Supabase synced Chat sidebar */}
            {activePanel === "chat" && (
              <div className="flex flex-col h-full text-left">
                <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-white/10 flex items-center justify-between flex-shrink-0">
                  <h3 className="text-sm font-bold uppercase tracking-wider flex items-center gap-2">
                    <MessageSquare size={16} className="text-[#E57D37]" /> Meeting Chat
                  </h3>
                  <button onClick={() => setActivePanel(null)} className="cursor-pointer text-slate-400 hover:text-white p-1 rounded-lg"><X size={18} /></button>
                </div>

                <div className="flex-grow p-4 overflow-y-auto space-y-3.5">
                  {chatMessages.length === 0 ? (
                    <div className="text-center py-12 text-slate-600 text-xs">
                      <MessageSquare className="w-8 h-8 mx-auto mb-2 text-slate-700" />
                      No messages sent yet. Share lecture references here!
                    </div>
                  ) : (
                    chatMessages.map((m, idx) => {
                      const isMe = m.sender_id === user.id
                      return (
                        <div key={idx} className={`flex flex-col ${isMe ? "items-end" : "items-start"}`}>
                          <span className="text-[9px] font-bold text-slate-500 mb-0.5">{m.sender_name}</span>
                          <div className={`px-3 py-2 rounded-xl text-xs max-w-[85%] font-medium leading-relaxed break-words ${
                            isMe ? "bg-[#E57D37] text-white rounded-tr-none shadow-sm" : "bg-slate-900 text-slate-200 rounded-tl-none border border-white/5"
                          }`}>
                            {m.message}
                          </div>
                        </div>
                      )
                    })
                  )}
                  <div ref={chatEndRef} />
                </div>

                <form onSubmit={handleSendMessage} className="p-3 sm:p-4 border-t border-white/10 bg-slate-950 flex-shrink-0">
                  <div className="flex gap-2 bg-slate-900 border border-white/5 rounded-xl px-3 py-1.5 focus-within:border-[#E57D37]/50 transition-all">
                    <input
                      type="text"
                      value={messageInput}
                      onChange={(e) => setMessageInput(e.target.value)}
                      placeholder="Type a message..."
                      className="flex-1 bg-transparent border-none text-xs outline-none focus:ring-0 text-white placeholder:text-slate-500"
                    />
                    <button type="submit" className="text-[#E57D37] hover:text-[#EAAD62] font-bold text-xs px-2 py-1 cursor-pointer">Send</button>
                  </div>
                </form>
              </div>
            )}

            {/* 2. Participants & Attendance Sidebar */}
            {activePanel === "participants" && (
              <div className="flex flex-col h-full text-left">
                <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-white/10 flex items-center justify-between flex-shrink-0">
                  <h3 className="text-sm font-bold uppercase tracking-wider flex items-center gap-2">
                    <Users size={16} className="text-[#E57D37]" /> Participants ({activeParticipants.length || 1})
                  </h3>
                  <button onClick={() => setActivePanel(null)} className="cursor-pointer text-slate-400 hover:text-white p-1 rounded-lg"><X size={18} /></button>
                </div>

                <div className="p-3 border-b border-white/10">
                  <div className="flex items-center gap-2 bg-slate-900 border border-white/10 rounded-xl px-3 py-2 text-xs">
                    <Search size={14} className="text-slate-500" />
                    <input
                      type="text"
                      placeholder="Search participants..."
                      value={participantSearch}
                      onChange={(e) => setParticipantSearch(e.target.value)}
                      className="bg-transparent border-none outline-none text-white placeholder:text-slate-500 flex-1 text-xs"
                    />
                  </div>
                </div>

                <div className="flex-grow p-4 overflow-y-auto space-y-2.5">
                  {/* Current user */}
                  <div className="flex items-center justify-between p-3 rounded-2xl bg-[#E57D37]/10 border border-[#E57D37]/30">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-[#E57D37] text-white flex items-center justify-center font-bold text-xs shadow">
                        {user.name.charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <p className="text-xs font-bold text-white flex items-center gap-1.5">
                          {user.name} <span className="text-[10px] text-[#EAAD62] font-semibold">(You)</span>
                        </p>
                        <p className="text-[10px] text-slate-400 capitalize">{user.role}</p>
                      </div>
                    </div>
                    {user.role === "faculty" ? (
                      <span className="px-2 py-0.5 rounded-md bg-[#E57D37] text-[9px] font-extrabold text-white uppercase">Host</span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-[9px] font-bold text-emerald-400 border border-emerald-500/30">Active</span>
                    )}
                  </div>

                  {/* Other participants */}
                  {filteredParticipants
                    .filter((p) => p.user_id !== user.id)
                    .map((p, idx) => (
                      <div key={p.id || idx} className="flex items-center justify-between p-3 rounded-2xl bg-slate-900/60 border border-white/5 hover:border-white/15 transition-all">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-slate-800 text-slate-200 flex items-center justify-center font-bold text-xs border border-white/10">
                            {(p.user?.name || "U").charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <p className="text-xs font-bold text-slate-200">{p.user?.name || "Attendee"}</p>
                            <p className="text-[10px] text-slate-500">{p.user?.email || p.user?.role || "Student"}</p>
                          </div>
                        </div>
                        <span className={`px-2 py-0.5 rounded-md text-[9px] font-bold ${
                          p.is_present !== false ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/20" : "bg-slate-800 text-slate-400"
                        }`}>
                          {p.is_present !== false ? "Joined" : "Left"}
                        </span>
                      </div>
                    ))}

                  {filteredParticipants.length === 0 && (
                    <div className="text-center py-8 text-slate-600 text-xs">
                      No participants match your search.
                    </div>
                  )}
                </div>

                <div className="p-4 border-t border-white/10 bg-slate-950 flex flex-col gap-2">
                  <button
                    onClick={handleCopyLink}
                    className="w-full py-2.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-xs font-bold flex items-center justify-center gap-2 text-slate-300 hover:text-white transition-all cursor-pointer"
                  >
                    <Copy size={13} />
                    Copy Meeting Link
                  </button>
                </div>
              </div>
            )}

            {/* 3. Virtual background options list */}
            {activePanel === "backgrounds" && (
              <VirtualBackgrounds
                currentBg={currentBg}
                onChangeBg={handleSelectBackground}
                onClose={() => setActivePanel(null)}
              />
            )}

            {/* 4. Breakout configuration settings */}
            {activePanel === "breakout" && (
              <BreakoutRooms
                onToast={addToast}
                onClose={() => setActivePanel(null)}
              />
            )}
          </div>
        )}
      </div>

      {/* 3. MOBILE MORE ACTIONS DRAWER (BOTTOM SHEET) */}
      {showMobileMoreMenu && (
        <div className="fixed inset-0 z-50 md:hidden flex flex-col justify-end bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border-t border-white/15 rounded-t-3xl p-5 space-y-4 shadow-2xl animate-in slide-in-from-bottom duration-200">
            <div className="flex items-center justify-between pb-2 border-b border-white/10">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Meeting Controls & Tools</span>
              <button
                onClick={() => setShowMobileMoreMenu(false)}
                className="p-1 text-slate-400 hover:text-white rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            {/* Reactions Grid */}
            <div className="flex items-center justify-between bg-slate-950 border border-white/10 p-2.5 rounded-2xl">
              {["👍", "👏", "❤️", "🎉", "💡", "🔥", "✋"].map((emoji) => (
                <button
                  key={emoji}
                  onClick={() => {
                    handleEmitReaction(emoji)
                    setShowMobileMoreMenu(false)
                  }}
                  className="text-2xl p-1.5 hover:scale-125 transition-transform active:scale-95"
                >
                  {emoji}
                </button>
              ))}
            </div>

            {/* Feature Action Buttons Grid */}
            <div className="grid grid-cols-3 gap-2.5">
              <button
                onClick={() => {
                  setActivePanel("whiteboard")
                  setShowMobileMoreMenu(false)
                }}
                className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 text-xs font-bold transition-all ${
                  activePanel === "whiteboard" ? "bg-[#E57D37] border-[#EAAD62] text-white" : "bg-slate-950/80 border-white/10 text-slate-300"
                }`}
              >
                <Pencil size={18} className="text-[#EAAD62]" />
                Whiteboard
              </button>

              <button
                onClick={() => {
                  setActivePanel("backgrounds")
                  setShowMobileMoreMenu(false)
                }}
                className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 text-xs font-bold transition-all ${
                  activePanel === "backgrounds" ? "bg-[#E57D37] border-[#EAAD62] text-white" : "bg-slate-950/80 border-white/10 text-slate-300"
                }`}
              >
                <Sparkles size={18} className="text-[#EAAD62]" />
                Backgrounds
              </button>

              <button
                onClick={() => {
                  setActivePanel("participants")
                  setShowMobileMoreMenu(false)
                }}
                className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 text-xs font-bold transition-all ${
                  activePanel === "participants" ? "bg-[#E57D37] border-[#EAAD62] text-white" : "bg-slate-950/80 border-white/10 text-slate-300"
                }`}
              >
                <Users size={18} className="text-[#EAAD62]" />
                Participants ({activeParticipants.length || 1})
              </button>

              <button
                onClick={() => {
                  toggleScreenShare()
                  setShowMobileMoreMenu(false)
                }}
                className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 text-xs font-bold transition-all ${
                  isScreenSharing ? "bg-[#3A6DAF] border-[#3A6DAF] text-white" : "bg-slate-950/80 border-white/10 text-slate-300"
                }`}
              >
                <MonitorUp size={18} className="text-[#3A6DAF]" />
                {isScreenSharing ? "Stop Share" : "Share Screen"}
              </button>

              <button
                onClick={() => {
                  toggleRaiseHand()
                  setShowMobileMoreMenu(false)
                }}
                className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 text-xs font-bold transition-all ${
                  isHandRaised ? "bg-amber-500/20 border-amber-400 text-amber-300" : "bg-slate-950/80 border-white/10 text-slate-300"
                }`}
              >
                <Hand size={18} className="text-amber-400" />
                {isHandRaised ? "Lower Hand" : "Raise Hand"}
              </button>

              <button
                onClick={() => {
                  toggleTileView()
                  setShowMobileMoreMenu(false)
                }}
                className="p-3 rounded-2xl border bg-slate-950/80 border-white/10 text-slate-300 flex flex-col items-center gap-1.5 text-xs font-bold transition-all"
              >
                <LayoutGrid size={18} className="text-emerald-400" />
                Switch Layout
              </button>

              {user.role === "faculty" && (
                <button
                  onClick={() => {
                    setActivePanel("breakout")
                    setShowMobileMoreMenu(false)
                  }}
                  className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 text-xs font-bold transition-all ${
                    activePanel === "breakout" ? "bg-[#E57D37] border-[#EAAD62] text-white" : "bg-slate-950/80 border-white/10 text-slate-300"
                  }`}
                >
                  <Split size={18} className="text-[#E57D37]" />
                  Breakouts
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4. MOBILE FLOATING QUICK REACTION BAR */}
      {showMobileReactions && (
        <div className="fixed bottom-20 inset-x-4 z-40 md:hidden flex items-center justify-around bg-slate-900/95 border border-white/15 rounded-2xl p-2 shadow-2xl backdrop-blur-md animate-in slide-in-from-bottom-2 duration-150">
          {["👍", "👏", "❤️", "🎉", "💡", "🔥", "✋"].map((emoji) => (
            <button
              key={emoji}
              onClick={() => {
                handleEmitReaction(emoji)
                setShowMobileReactions(false)
              }}
              className="text-2xl p-1 hover:scale-125 transition-transform active:scale-95"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {/* 5. DEDICATED MOBILE BOTTOM BAR (< md) */}
      <div className="flex md:hidden px-4 py-3 bg-slate-950 border-t border-white/10 items-center justify-between z-30 flex-shrink-0">
        {/* Mic toggle */}
        <button
          onClick={toggleMute}
          className={`p-3 rounded-2xl border transition-all cursor-pointer ${
            isMuted ? "bg-red-500 border-red-400 text-white shadow-lg shadow-red-500/20" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          }`}
          title={isMuted ? "Unmute" : "Mute"}
        >
          {isMuted ? <MicOff size={20} /> : <Mic size={20} />}
        </button>

        {/* Camera toggle */}
        <button
          onClick={toggleCamera}
          className={`p-3 rounded-2xl border transition-all cursor-pointer ${
            !isVideoOn ? "bg-red-500 border-red-400 text-white shadow-lg shadow-red-500/20" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          }`}
          title={isVideoOn ? "Cam Off" : "Cam On"}
        >
          {isVideoOn ? <Video size={20} /> : <VideoOff size={20} />}
        </button>

        {/* Quick Reactions Trigger */}
        <button
          onClick={() => setShowMobileReactions(prev => !prev)}
          className={`p-3 rounded-2xl border transition-all cursor-pointer ${
            showMobileReactions ? "bg-[#E57D37] border-[#EAAD62] text-white" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          }`}
          title="React"
        >
          <Smile size={20} />
        </button>

        {/* Chat Drawer Toggle */}
        <button
          onClick={() => setActivePanel(prev => prev === "chat" ? null : "chat")}
          className={`p-3 rounded-2xl border transition-all relative cursor-pointer ${
            activePanel === "chat" ? "bg-[#E57D37] border-[#EAAD62] text-white" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          }`}
          title="Chat"
        >
          <MessageSquare size={20} />
          {chatMessages.length > 0 && (
            <span className="absolute -top-1 -right-1 bg-emerald-500 border border-slate-950 text-[9px] font-extrabold w-4 h-4 rounded-full flex items-center justify-center text-white">{chatMessages.length}</span>
          )}
        </button>

        {/* More Tools Menu */}
        <button
          onClick={() => setShowMobileMoreMenu(true)}
          className={`p-3 rounded-2xl border transition-all cursor-pointer ${
            showMobileMoreMenu ? "bg-[#E57D37] border-[#EAAD62] text-white" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
          }`}
          title="More tools"
        >
          <MoreHorizontal size={20} />
        </button>

        {/* Leave Meeting Button */}
        <button
          onClick={handleEndCall}
          className="p-3 bg-red-600 hover:bg-red-700 border border-red-500 text-white rounded-2xl transition-all shadow-lg shadow-red-500/20 active:scale-95 cursor-pointer"
          title="Leave Class"
        >
          <PhoneOff size={20} />
        </button>
      </div>

      {/* 6. DESKTOP BOTTOM CONTROLS (>= md) */}
      <div className="hidden md:flex px-6 py-4 bg-slate-950 border-t border-white/10 items-center justify-between z-30 flex-shrink-0">
        
        {/* Left: User identity & Reaction Emitters */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-900 border border-white/10 rounded-2xl px-3 py-1.5">
            <div className="w-5 h-5 rounded-full bg-[#E57D37] text-white flex items-center justify-center font-extrabold text-[10px]">
              {user.name.charAt(0).toUpperCase()}
            </div>
            <span className="text-xs font-bold text-slate-300 truncate max-w-[120px]">{user.name}</span>
          </div>

          <div className="flex items-center gap-1 bg-white/5 border border-white/10 rounded-2xl px-2 py-1">
            {["👍", "👏", "❤️", "🎉", "💡"].map((emoji) => (
              <button
                key={emoji}
                onClick={() => handleEmitReaction(emoji)}
                className="p-1.5 hover:bg-white/10 rounded-xl transition-all text-lg cursor-pointer hover:scale-110 active:scale-95"
                title={`React ${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>

        {/* Center: Core Meeting Controls (Mic, Cam, Screen Share, Grid, Raise Hand, Hangup) */}
        <div className="flex items-center gap-3">
          {/* Microphone Toggle */}
          <button
            onClick={toggleMute}
            className={`p-3 rounded-2xl border transition-all cursor-pointer ${
              isMuted ? "bg-red-500 border-red-400 text-white shadow-lg shadow-red-500/20" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white"
            }`}
            title={isMuted ? "Unmute Microphone" : "Mute Microphone"}
          >
            {isMuted ? <MicOff size={18} /> : <Mic size={18} />}
          </button>

          {/* Camera Toggle */}
          <button
            onClick={toggleCamera}
            className={`p-3 rounded-2xl border transition-all cursor-pointer ${
              !isVideoOn ? "bg-red-500 border-red-400 text-white shadow-lg shadow-red-500/20" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white"
            }`}
            title={isVideoOn ? "Turn Camera Off" : "Turn Camera On"}
          >
            {isVideoOn ? <Video size={18} /> : <VideoOff size={18} />}
          </button>

          {/* Screen Share Toggle */}
          <button
            onClick={toggleScreenShare}
            className={`p-3 rounded-2xl border transition-all cursor-pointer ${
              isScreenSharing ? "bg-[#3A6DAF] border-[#3A6DAF] text-white shadow-lg shadow-blue-500/20" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white"
            }`}
            title={isScreenSharing ? "Stop Sharing Screen" : "Share Screen"}
          >
            {isScreenSharing ? <MonitorX size={18} /> : <MonitorUp size={18} />}
          </button>

          {/* Grid View Toggle */}
          <button
            onClick={toggleTileView}
            className="p-3 rounded-2xl border bg-white/5 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white transition-all cursor-pointer"
            title="Toggle Grid / Speaker View"
          >
            <LayoutGrid size={18} />
          </button>

          {/* Raise Hand Toggle */}
          <button
            onClick={toggleRaiseHand}
            className={`p-3 rounded-2xl border transition-all cursor-pointer ${
              isHandRaised ? "bg-amber-500/20 border-amber-400 text-amber-300" : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white"
            }`}
            title={isHandRaised ? "Lower Hand" : "Raise Hand"}
          >
            <Hand size={18} className={isHandRaised ? "fill-amber-400 text-amber-400" : ""} />
          </button>

          <div className="w-px h-8 bg-white/10" />

          {/* End / Leave Call Button */}
          <button
            onClick={handleEndCall}
            className="p-3 bg-red-600 hover:bg-red-700 border border-red-500 text-white rounded-2xl transition-all shadow-lg shadow-red-500/20 active:scale-95 cursor-pointer"
            title="Leave Meeting Room"
          >
            <PhoneOff size={18} />
          </button>
        </div>

        {/* Right: Interactive Panels Toggle (Whiteboard, Virtual Bg, Breakout, Participants, Chat) */}
        <div className="flex items-center gap-2">
          {/* Whiteboard Toggle */}
          <button
            onClick={() => setActivePanel(prev => prev === "whiteboard" ? null : "whiteboard")}
            className={`p-3 rounded-2xl border transition-all cursor-pointer ${
              activePanel === "whiteboard" ? "bg-[#E57D37] border-[#EAAD62] text-white shadow-lg shadow-[#E57D37]/20" : "bg-white/5 border-white/10 text-slate-400 hover:text-white"
            }`}
            title="Lecture Whiteboard"
          >
            <Pencil size={18} />
          </button>

          {/* Virtual Backgrounds Toggle */}
          <button
            onClick={() => setActivePanel(prev => prev === "backgrounds" ? null : "backgrounds")}
            className={`p-3 rounded-2xl border transition-all cursor-pointer ${
              activePanel === "backgrounds" ? "bg-[#E57D37] border-[#EAAD62] text-white shadow-lg shadow-[#E57D37]/20" : "bg-white/5 border-white/10 text-slate-400 hover:text-white"
            }`}
            title="Virtual Backgrounds & Effects"
          >
            <Sparkles size={18} />
          </button>

          {/* Breakout Rooms Toggle (Faculty Only) */}
          {user.role === "faculty" && (
            <button
              onClick={() => setActivePanel(prev => prev === "breakout" ? null : "breakout")}
              className={`p-3 rounded-2xl border transition-all cursor-pointer ${
                activePanel === "breakout" ? "bg-[#E57D37] border-[#EAAD62] text-white shadow-lg shadow-[#E57D37]/20" : "bg-white/5 border-white/10 text-slate-400 hover:text-white"
              }`}
              title="Breakout Discussion Rooms"
            >
              <Split size={18} />
            </button>
          )}

          {/* Participants List Toggle */}
          <button
            onClick={() => setActivePanel(prev => prev === "participants" ? null : "participants")}
            className={`p-3 rounded-2xl border transition-all cursor-pointer ${
              activePanel === "participants" ? "bg-[#E57D37] border-[#EAAD62] text-white shadow-lg shadow-[#E57D37]/20" : "bg-white/5 border-white/10 text-slate-400 hover:text-white"
            }`}
            title="Class Participants"
          >
            <Users size={18} />
          </button>

          <div className="w-px h-8 bg-white/10" />

          {/* Chat Panel Toggle */}
          <button
            onClick={() => setActivePanel(prev => prev === "chat" ? null : "chat")}
            className={`p-3 rounded-2xl border transition-all relative cursor-pointer ${
              activePanel === "chat" ? "bg-[#E57D37] border-[#EAAD62] text-white shadow-lg shadow-[#E57D37]/20" : "bg-white/5 border-white/10 text-slate-400 hover:text-white"
            }`}
            title="Live Lecture Chat"
          >
            <MessageSquare size={18} />
            {chatMessages.length > 0 && (
              <span className="absolute -top-1 -right-1 bg-emerald-500 border border-slate-950 text-[9px] font-extrabold w-5 h-5 rounded-full flex items-center justify-center text-white">{chatMessages.length}</span>
            )}
          </button>
        </div>
      </div>

      {/* Local Toast Alert overlay */}
      {toast && (
        <div className="fixed bottom-20 md:bottom-24 right-4 sm:right-6 z-50 bg-slate-900 border border-white/10 rounded-2xl p-3 sm:p-4 shadow-2xl flex items-center gap-2.5 sm:gap-3 animate-slide-in max-w-xs sm:max-w-sm text-white">
          <CheckCircle2 size={16} className="text-emerald-400 flex-shrink-0" />
          <span className="text-xs font-bold">{toast.message}</span>
        </div>
      )}
    </div>
  )
}
