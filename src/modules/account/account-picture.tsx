"use client"

import DisplayPicture from "next/image"

import { useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { ImageCropperModal } from "@/components/account/image-cropper-modal"
import { fileFormat } from "@/lib/raster-format"
import { pictureLimit, type PersonalProfile } from "./account"
import { accountRequest, panelStyle } from "./personal-record"
import { isPortrait } from "./picture-address"
import { presets, presetDrawing } from "./presets"
import { Camera } from "lucide-react"

type Result = Pick<PersonalProfile, "picture_revision" | "profile_image_url">
type Props = { data: PersonalProfile; disabled: boolean; onSaved: (update: Partial<PersonalProfile>) => void }
const endpoint = "/api/account/avatar"

async function localPicture(file: File) {
  if (!fileFormat(file, new Uint8Array(await file.slice(0, 12).arrayBuffer()))) throw new Error()
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > 24000000) throw new Error()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function AccountPicture({ data, disabled, onSaved }: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [updated, setUpdated] = useState("")
  const [stale, setStale] = useState(false)
  const [consent, setConsent] = useState(false)
  const [picker, show] = useState(false)
  const [removing, confirm] = useState(false)
  const [image, crop] = useState<HTMLImageElement | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const retry = useRef<{ intent: string; key: string } | null>(null)
  const revision = data.picture_revision
  const blocked = disabled || busy || stale
  function reset() {
    setError("")
    setUpdated("")
    show(false)
    confirm(false)
  }
  function close() {
    crop(null)
    setError("")
    fileInput.current?.focus()
  }
  async function select(file?: File) {
    if (!file || blocked || lock.current) return
    reset()
    lock.current = true
    setBusy(true)
    try {
      if (file.size > pictureLimit) {
        setError("Choose a picture up to 5 MiB.")
        return
      }
      crop(await localPicture(file))
    } catch {
      setError("Choose a valid image up to 24 megapixels in JPEG, PNG, WebP or GIF format.")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  async function save(value: File | string | null) {
    if (blocked || lock.current || (value && !consent)) return
    lock.current = true
    setBusy(true)
    setUpdated("")
    setError("")
    try {
      let options: RequestInit
      const fingerprint =
        value instanceof File
          ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await value.arrayBuffer()))).join(".")
          : (value ?? "remove")
      const intent = revision + "-" + fingerprint
      if (retry.current?.intent !== intent) retry.current = { intent, key: crypto.randomUUID() }
      const request = retry.current.key
      if (value instanceof File) {
        const form = new FormData()
        form.set("revision", String(revision))
        form.set("request", request)
        form.set("file", value)
        form.set("acknowledge_public", "true")
        options = { method: "POST", body: form }
      } else {
        options = {
          method: value ? "POST" : "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            request,
            revision,
            ...(value ? { preset: value, acknowledge_public: true } : {}),
          }),
        }
      }
      const result = await accountRequest<Result>(endpoint, options)
      if (
        !result.data ||
        result.data.picture_revision !== revision + 1 ||
        (value ? !isPortrait(result.data.profile_image_url) : result.data.profile_image_url !== null)
      ) {
        setError(result.error || "Could not confirm the picture change. Try again.")
        if (result.stale) {
          setStale(true)
          crop(null)
        }
        return
      }
      retry.current = null
      setConsent(false)
      onSaved({ ...result.data, previous_picture: false })
      reset()
      crop(null)
      setUpdated(value ? "Profile picture updated." : "Profile picture removed.")
      router.refresh()
    } catch {
      setError("Could not confirm the picture change. Try again.")
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  async function refresh() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      const result = await accountRequest<PersonalProfile>("/api/account/profile")
      if (!result.data || result.data.id !== data.id) {
        setError("Could not load your picture. Try again.")
        return
      }
      const { profile_image_url, picture_revision, previous_picture } = result.data
      onSaved({ profile_image_url, picture_revision, previous_picture })
      reset()
      setConsent(false)
      setStale(false)
    } finally {
      setBusy(false)
      lock.current = false
    }
  }

  return (
    <section aria-labelledby="picture-heading" className={panelStyle}>
      <h2 id="picture-heading" className="text-xl font-semibold">
        Profile picture
      </h2>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-full bg-orange-100 text-orange-900">
          {isPortrait(data.profile_image_url) ? (
            <DisplayPicture
              unoptimized
              src={data.profile_image_url}
              alt="Current profile picture"
              width="96"
              height="96"
              className="size-full object-cover"
            />
          ) : (
            <Camera aria-hidden className="size-8" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          {data.previous_picture ? (
            <p className="text-sm">
              A previous picture is on file. Changing this selection does not erase earlier public files.
            </p>
          ) : (
            !data.profile_image_url && <p className="text-sm font-semibold">No picture selected.</p>
          )}
          <p className="text-xs leading-5 text-slate-600">
            Choose a JPEG, PNG, WebP or GIF up to 5 MiB. Only one still picture is saved.
          </p>
        </div>
      </div>
      <label className="flex min-h-11 items-start gap-3 rounded-xl bg-orange-50 p-3 text-sm leading-5 text-slate-950">
        <input
          type="checkbox"
          checked={consent}
          disabled={blocked}
          className="mt-0.5 size-5 shrink-0 accent-orange-800"
          onChange={(event) => {
            setConsent(event.target.checked)
            show(false)
          }}
        />
        I understand that anyone with the link can see this picture.
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-slate-300 px-4 text-sm font-semibold focus-within:outline-2 focus-within:outline-orange-700">
          Upload a picture
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            disabled={blocked || !consent}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ""
              void select(file)
            }}
          />
        </label>
        <Button
          type="button"
          className="min-h-11"
          variant="outline"
          disabled={blocked || !consent}
          aria-expanded={picker}
          onClick={() => {
            reset()
            show(!picker)
          }}
        >
          Choose Avatar Preset
        </Button>
        {(data.profile_image_url || data.previous_picture) && (
          <Button
            type="button"
            className="min-h-11 text-red-800"
            variant="ghost"
            disabled={blocked}
            onClick={() => {
              reset()
              confirm(true)
            }}
          >
            Remove picture
          </Button>
        )}
      </div>
      {picker && (
        <div className="grid grid-cols-4 gap-3 rounded-2xl bg-slate-50 p-3 sm:grid-cols-6">
          {presets.map((preset, index) => (
            <button
              type="button"
              disabled={blocked}
              key={preset}
              className="aspect-square cursor-pointer overflow-hidden rounded-full focus-visible:outline-2 focus-visible:outline-orange-700"
              aria-label={"Use picture " + (index + 1)}
              onClick={() => void save(preset)}
            >
              <DisplayPicture
                unoptimized
                src={"data:image/svg+xml;charset=UTF-8," + encodeURIComponent(presetDrawing(preset))}
                alt=""
                width="100"
                height="100"
              />
            </button>
          ))}
        </div>
      )}
      {removing && (
        <div className="space-y-3 rounded-xl bg-orange-50 p-4">
          <p className="text-sm font-medium">Remove this picture from your account?</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={blocked} onClick={reset}>
              Keep picture
            </Button>
            <Button type="button" variant="destructive" disabled={blocked} onClick={() => void save(null)}>
              Confirm removal
            </Button>
          </div>
        </div>
      )}
      {error && !image && (
        <p role="alert" className="text-sm text-red-800">
          {error}
        </p>
      )}
      {stale && (
        <Button type="button" variant="outline" disabled={busy} onClick={() => void refresh()}>
          Load current picture
        </Button>
      )}
      {updated && (
        <p role="status" className="text-sm text-emerald-800">
          {updated}
        </p>
      )}
      {busy && !image && (
        <p role="status" className="text-sm text-slate-600">
          Preparing your picture…
        </p>
      )}
      {image && <ImageCropperModal image={image} onClose={close} onSave={save} busy={busy} error={error} />}
    </section>
  )
}
