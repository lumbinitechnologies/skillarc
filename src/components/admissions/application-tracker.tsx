"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ShieldCheck } from "lucide-react"
import { SignaturePad } from "@/components/admissions/signature-pad"

type Purpose = "track" | "accept" | "decline"
type Application = {
  first_name: string
  last_name: string
  status: string
  program: string | null
  institution: string
  intake: string | null
  course_start_date: string | null
  course_end_date: string | null
  offer: {
    id: string
    status: string
    version: number
    course_fees: number
    currency: string
    rendered_html: string | null
    agreement: string | null
    agreement_download?: string
    can_sign: boolean
    acceptance_reference: string | null
  } | null
}

const primary = "rounded-xl px-5 py-3 font-bold bg-[#EAAD62] text-[#0B132B] hover:bg-amber-300 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
const secondary = "rounded-xl px-4 py-3 font-semibold border border-[#6E8CB9] hover:bg-[#233E73] disabled:opacity-60"
const input = "block mt-2 w-full rounded-xl border border-[#6781a8] bg-[#0B132B] px-4 py-3 text-white font-mono focus:outline-2 focus:outline-[#EAAD62]"
const recovery = "Keep your reference private. If you lost it or cannot access your registered inbox, contact the institution’s admissions team for an identity check. Never share a code."

function DocumentView({ title, html }: { title: string, html: string }) {
  // An offer can contain merged applicant text. Block all scripts, links to
  // external resources, forms, storage access and top-level navigation.
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
  return (
    <section className="space-y-2">
      <h3 className="font-bold">{title}</h3>
      <iframe className="h-56 w-full rounded-xl border bg-white" title={title}
        sandbox="" referrerPolicy="no-referrer" srcDoc={policy + html} />
    </section>
  )
}

export function ApplicationTracker({ initialReference = "" }: { initialReference?: string }) {
  const [reference, setReference] = useState(initialReference)
  const [application, setApplication] = useState<Application | null>(null)
  const [purpose, setPurpose] = useState<Purpose | null>(null)
  const [code, setCode] = useState("")
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const [signature, setSignature] = useState<string | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [receipt, setReceipt] = useState("")
  const field = useRef<HTMLInputElement>(null)
  const referenceField = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const offer = application?.offer

  const setSigning = useCallback((data: string | null, consent: boolean) => {
    setSignature(data)
    setAgreed(consent)
  }, [])

  const reset = useCallback(() => {
    setApplication(null)
    setSigning(null, false)
    setReceipt("")
    setPurpose(null)
    setCode("")
    setNotice("")
    setError("")
    setReference(initialReference)
  }, [initialReference, setSigning])

  useEffect(() => {
    if (!application) return
    const timeout = window.setTimeout(() => {
      reset()
      setNotice("This view has expired. Verify again to continue.")
    }, 10 * 60 * 1000)
    window.addEventListener("pagehide", reset)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener("pagehide", reset)
    }
  }, [application, reset])

  useEffect(() => {
    if (purpose) field.current?.focus()
    else if (application) heading.current?.focus()
  }, [purpose, application])

  async function submit(action: "request" | "verify", target: Purpose) {
    if (pending) return
    setError("")
    setNotice("")
    if (!reference.trim()) {
      setError("Enter your full application reference.")
      referenceField.current?.focus()
      return
    }
    if (!/^APP-\d{4}-(?:\d{4}|[\dA-F]{32})$/i.test(reference.trim())) {
      setError("Enter your full application reference starting with APP-, including the year and final code.")
      referenceField.current?.focus()
      return
    }
    if (action === "verify" && !/^\d{8}$/.test(code)) {
      setError("Enter the eight digits from the email.")
      field.current?.focus()
      return
    }
    setPending(true)
    try {
      const response = await fetch("/api/admissions/public-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action, reference: reference.trim(), purpose: target,
          ...(target !== "track" ? { offerId: offer?.id } : {}),
          ...(action === "verify" ? { code } : {}),
          ...(action === "verify" && target === "accept" ? { signature, agreed } : {}),
        }),
      })
      const result = await response.json()
      if (!response.ok) {
        setError(result.error || "Try again or contact admissions.")
        return
      }
      setCode("")
      if (action === "request") {
        setPurpose(target)
        setNotice(result.message)
      } else {
        setPurpose(null)
        if (target === "track") setApplication(result.application)
        else if (application && offer) {
          setApplication({
            ...application, status: result.status,
            offer: { ...offer, status: target === "accept" ? "ACCEPTED" : "DECLINED", acceptance_reference: result.receipt },
          })
          setReceipt(result.receipt)
          setSigning(null, false)
        }
      }
    } catch {
      setError("Connection interrupted. Check your inbox or verify your status again before retrying a decision.")
    } finally {
      setPending(false)
    }
  }

  const canRespond = application?.status === "OFFER_SENT" && offer?.status === "SENT"
  const name = application ? application.first_name + " " + application.last_name : ""
  return (
    <div className="min-w-0 space-y-6 rounded-3xl border border-[#3A6DAF]/50 bg-[#14234B] p-5 text-[#F5F0E6] shadow-xl sm:p-8">
      {!application ? (
        <form className="space-y-5" onSubmit={event => { event.preventDefault(); void submit("request", "track") }}>
          <h2 className="text-2xl font-bold">Track your application</h2>
          <p>Enter the full reference from your submission. We’ll send a one-time code to the email address on file.</p>
          <label className="block font-semibold">
            Application reference
            <input ref={referenceField} className={input} placeholder="Enter Reference Code (APP-…)" autoComplete="off"
              disabled={pending} value={reference} readOnly={Boolean(initialReference)} maxLength={64}
              onChange={event => {
                setReference(event.target.value)
                setPurpose(null)
                setCode("")
                setNotice("")
                setError("")
              }} />
          </label>
          {!purpose && <button className={primary} disabled={pending}>{pending ? "Requesting code…" : "Track Application"}</button>}
        </form>
      ) : (
        <section className="space-y-5">
          <div className="flex flex-wrap justify-between gap-3">
            <div>
              <p className="text-sm text-slate-300">{application.institution}</p>
              <h2 tabIndex={-1} ref={heading} className="break-words text-2xl font-bold">{name}</h2>
            </div>
            <p role="status" className="self-center rounded-full bg-[#0B132B] px-4 py-2 font-mono text-sm text-[#EAAD62]">{application.status}</p>
          </div>
          <div className="rounded-xl bg-[#0B132B] p-4">
            <p className="font-bold">{application.program}</p>
            {application.intake && <p>{application.intake}</p>}
            {application.course_start_date && <p>{application.course_start_date} to {application.course_end_date}</p>}
            <p className="mt-2 break-all font-mono text-sm text-slate-300">{reference}</p>
          </div>
          {offer && (
            <>
              <p>Offer version {offer.version} · Course fees <strong>{offer.currency} {Number(offer.course_fees).toLocaleString("en")}</strong></p>
              {offer.rendered_html && <DocumentView title="Letter of offer" html={offer.rendered_html} />}
              {offer.agreement && <DocumentView title="Student agreement" html={offer.agreement} />}
              {offer.agreement_download && (
                <a className={secondary} href={offer.agreement_download} referrerPolicy="no-referrer">
                  Download the student agreement PDF
                </a>
              )}
              {offer.acceptance_reference && <p className="break-all" role="status">
                Offer {offer.status === "ACCEPTED" ? "accepted" : "declined"}. Receipt {receipt || offer.acceptance_reference}
              </p>}
              {(canRespond || application.status === "OFFER_ACCEPTED") && (
                <p className="font-semibold text-[#FFD391]">Acceptance does not reserve a seat. Enrolment requires staff confirmation and a place must still be available.</p>
              )}
              {canRespond && (
                <>
                  {offer.can_sign && offer.rendered_html && (offer.agreement || offer.agreement_download) ? (
                    <SignaturePad signerName={name} onSignatureChange={setSigning} disabled={pending || Boolean(purpose)} />
                  ) : <p>Contact admissions for the complete offer and agreement before signing.</p>}
                  {!purpose && (
                    <div className="flex flex-wrap gap-3">
                      <button type="button" className={primary} disabled={pending || !signature || !agreed}
                        onClick={() => void submit("request", "accept")}>Email code to accept</button>
                      <button type="button" className={secondary} disabled={pending}
                        onClick={() => void submit("request", "decline")}>Email code to decline</button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </section>
      )}
      {notice && <p role="status" className="text-sm font-semibold text-teal-200">{notice}</p>}
      {error && <p role="alert" className="font-semibold text-orange-200">{error}</p>}
      {purpose && (
        <form className="space-y-4 rounded-2xl bg-[#0B132B] p-4" onSubmit={event => { event.preventDefault(); void submit("verify", purpose) }}>
          <h3 className="text-lg font-bold">{purpose === "track" ? "Verify your email" : "Confirm your decision to " + purpose}</h3>
          <label className="block font-semibold">
            Verification code
            <input ref={field} className={input} inputMode="numeric" autoComplete="one-time-code" maxLength={8}
              value={code} disabled={pending} onChange={e => setCode(e.target.value.trim())} />
          </label>
          <p className="text-sm text-slate-300">Use the newest code within 10 minutes. Wait one minute before resending. Five failed attempts pause verification for 15 minutes.</p>
          <div className="flex flex-wrap gap-3">
            <button className={primary} disabled={pending}>{pending ? "Please wait…" : purpose === "track" ? "View application" : purpose === "accept" ? "Confirm acceptance" : "Confirm decline"}</button>
            <button type="button" className={secondary} disabled={pending}
              onClick={() => void submit("request", purpose)}>Resend code</button>
            {purpose !== "track" && <button type="button" className={secondary} disabled={pending}
              onClick={() => { setPurpose(null); setCode(""); setError(""); setNotice("") }}>Cancel decision</button>}
          </div>
        </form>
      )}
      <p className="flex gap-2 text-sm leading-6 text-slate-300"><ShieldCheck className="mt-1 h-5 w-5 shrink-0" />{recovery}</p>
      {application && <button type="button" className={secondary} disabled={pending} onClick={reset}>Close application</button>}
    </div>
  )
}
