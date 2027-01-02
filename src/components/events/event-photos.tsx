"use client"

import Image from "next/image"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import type { EventPhoto } from "@/lib/dashboard-read-model-types"
import { type Activity, type EventBoard, photoUrl } from "./event-board"
import { inputStyle } from "./event-editor"

export function EventImage({ event, photo, alt, className }: {
  event: Activity; photo: EventPhoto; alt: string; className: string
}) {
  return <Image alt={alt} unoptimized width={1000} height={600} src={photoUrl(event, photo)} className={className}/>
}

const accept = "image/jpeg,image/png,image/gif,image/webp"
function AddPhotos({ model }: { model: EventBoard }) {
  const [cover, setCover] = useState<File[]>([])
  const [files, setFiles] = useState<File[]>([])
  const [caption, setCaption] = useState("")
  const coverInput = useRef<HTMLInputElement>(null)
  const galleryInput = useRef<HTMLInputElement>(null)
  return <fieldset className="grid min-w-0 gap-4 rounded-2xl bg-slate-50 p-4 text-sm" disabled={model.busy}>
    <p className="text-xs leading-5 text-slate-600">Only share photos you have permission to show across campus.
      Choose JPEG, PNG, GIF or WebP files up to 10 MiB and 24 megapixels each. We save one still frame per file.</p>
    <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
      <label className="min-w-0 font-semibold">Cover photo
        <input ref={coverInput} className={inputStyle + " mt-1"} type="file" accept={accept} onChange={e => setCover(Array.from(e.target.files ?? []))}/>
      </label>
      <Button disabled={!cover.length} onClick={() => void model.upload("cover", cover, "", () => {
        setCover([])
        if (coverInput.current) coverInput.current.value = ""
      })}>Save cover</Button>
    </div>
    <label className="min-w-0 font-semibold">Gallery photos
      <input ref={galleryInput} className={inputStyle + " mt-1"} type="file" multiple accept={accept} onChange={e => setFiles(Array.from(e.target.files ?? []))}/>
    </label>
    <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
      <label className="min-w-0 font-semibold">Photo caption
        <input className={inputStyle + " mt-1"} maxLength={150} value={caption} onChange={e => setCaption(e.target.value)}/>
      </label>
      <Button disabled={!files.length} onClick={() => void model.upload("gallery", files, caption, () => {
        setFiles([])
        setCaption("")
        if (galleryInput.current) galleryInput.current.value = ""
      })}>Add photos</Button>
    </div>
  </fieldset>
}

export function ActivityPhotos({ model }: { model: EventBoard }) {
  const item = model.event!
  const cover = item.photos.find(photo => photo.kind === "cover")
  const photos = item.photos.filter(photo => photo.kind === "gallery")
  if (!item.can_manage && !item.photos.length) return null
  return <section aria-label="Event media" className="min-w-0 space-y-3 border-t border-slate-200 pt-4">
    <h3 className="font-bold text-slate-900">Photos</h3>
    {cover && <div className="space-y-2">
      <EventImage event={item} photo={cover} alt={"Cover for " + item.title} className="max-h-64 w-full rounded-xl bg-slate-100 object-contain"/>
      {item.can_manage && <Button variant="outline" onClick={() => model.open("remove", item.id, cover.id)}>Remove cover</Button>}
    </div>}
    {!!photos.length && <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {photos.map((photo, index) => <button key={photo.id} aria-label={"View photo " + (index + 1)}
        className="rounded-xl bg-slate-100 focus-visible:outline-2 focus-visible:outline-orange-600"
        onClick={() => model.open("gallery", item.id, photo.id)}>
        <EventImage event={item} photo={photo} className="aspect-square h-full w-full rounded-xl object-cover" alt={photo.caption}/>
      </button>)}
    </div>}
    {item.can_manage && item.state !== "CANCELLED" && <AddPhotos model={model}/>}
  </section>
}

export function PhotoViewer({ model }: { model: EventBoard }) {
  const item = model.event!
  const photos = item.photos.filter(photo => photo.kind === "gallery")
  const index = photos.findIndex(photo => photo.id === model.selectedPhoto)
  const photo = photos[index]
  if (!photo) return <p>This photo is unavailable.</p>
  const move = (step: number) => model.setSelectedPhoto(photos[(index + photos.length + step) % photos.length].id)
  return <section className="space-y-4">
    <EventImage event={item} photo={photo} alt={photo.caption || "Event photo " + (index + 1)}
      className="max-h-[52dvh] w-full rounded-2xl bg-slate-100 object-contain"/>
    <p className="break-words" aria-live="polite">{index + 1} of {photos.length} · {photo.caption || item.title}</p>
    <div className="flex flex-wrap items-center gap-2">
      {photos.length > 1 && <>
        <Button variant="outline" onClick={() => move(-1)}>Previous photo</Button>
        <Button variant="outline" onClick={() => move(1)}>Next photo</Button>
      </>}
      <a href={photoUrl(item, photo)} download="event-photo.webp" className="px-2 py-2 font-semibold underline">Download photo</a>
      {item.can_manage && <Button variant="destructive" onClick={() => model.open("remove", item.id, photo.id)}>Remove photo</Button>}
    </div>
  </section>
}
