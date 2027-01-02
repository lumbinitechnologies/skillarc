"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { ArrowDown, ArrowUp, ArrowRight, ArrowLeft, RotateCcw, RotateCw, Minus, Plus } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { cropFrame, initialCrop, side, type Crop } from "@/modules/account/crop-frame"
import { actionStyle } from "@/modules/account/personal-record"

type Props = {
  image: HTMLImageElement
  onClose: () => void
  onSave: (file: File) => Promise<void>
  error: string
  busy: boolean
}

export function ImageCropperModal(props: Props) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.busy) props.onClose()
      }}
    >
      <DialogContent
        showCloseButton={!props.busy}
        className="max-h-[95dvh] overflow-y-auto rounded-2xl p-4 sm:max-w-md sm:p-6"
      >
        <DialogHeader>
          <DialogTitle>Crop profile picture</DialogTitle>
          <DialogDescription>
            Drag to reposition or use the arrows. The square inside the frame is saved.
          </DialogDescription>
        </DialogHeader>
        <Editor {...props} />
      </DialogContent>
    </Dialog>
  )
}

function Editor({ image, onClose, onSave, error, busy }: Props) {
  const [state, change] = useState<Crop>(initialCrop)
  const [converting, setConverting] = useState(false)
  const [problem, report] = useState("")
  const drag = useRef<{ pointer: number; x: number; y: number; frame: Crop } | null>(null)
  const surface = useRef<HTMLCanvasElement>(null)
  const width = image.naturalWidth
  const height = image.naturalHeight
  const blocked = busy || converting
  function adjust(update: Partial<Crop>) {
    if (!blocked) change((value) => cropFrame(width, height, { ...value, ...update }))
  }
  useLayoutEffect(() => {
    const ctx = surface.current?.getContext("2d")
    if (!ctx) return
    const { x, y, turn, scale } = cropFrame(width, height, state)
    ctx.resetTransform()
    ctx.clearRect(0, 0, side, side)
    ctx.translate(side / 2 + x, side / 2 + y)
    ctx.rotate((turn * Math.PI) / 2)
    ctx.scale(scale, scale)
    ctx.drawImage(image, -width / 2, -height / 2, width, height)
  }, [image, width, height, state])
  async function confirm() {
    if (blocked || !surface.current) return
    setConverting(true)
    report("")
    try {
      const canvas = surface.current
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"))
      if (!blob) throw new Error()
      await onSave(new File([blob], "portrait.png", { type: "image/png" }))
    } catch {
      report("Could not prepare the picture. Select another image or try again.")
    } finally {
      setConverting(false)
    }
  }

  return (
    <>
      <canvas
        ref={surface}
        width={side}
        height={side}
        role="img"
        aria-label="Cropped picture"
        className="mx-auto aspect-square w-full max-w-[min(17rem,37dvh)] touch-none rounded-xl border border-slate-300 bg-white active:cursor-grabbing"
        onPointerDown={(event) => {
          if (blocked || !event.isPrimary) return
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, frame: state }
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (!start || start.pointer !== event.pointerId) return
          const scale = side / event.currentTarget.clientWidth
          adjust({
            x: start.frame.x + (event.clientX - start.x) * scale,
            y: start.frame.y + (event.clientY - start.y) * scale,
          })
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
        onWheel={(event) => adjust({ zoom: state.zoom - Math.sign(event.deltaY) * 0.1 })}
      />
      <fieldset disabled={blocked} className="grid min-w-0 gap-3">
        <legend className="sr-only">Picture adjustments</legend>
        <div className="flex items-center justify-between text-sm">
          <label htmlFor="picture-zoom">Zoom</label>
          <span>{Math.round(state.zoom * 100)}%</span>
        </div>
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Zoom out"
            onClick={() => adjust({ zoom: state.zoom - 0.1 })}
          >
            <Minus aria-hidden />
          </Button>
          <input
            id="picture-zoom"
            type="range"
            min={1}
            max={4}
            step={0.05}
            value={state.zoom}
            className="min-w-0 flex-1 accent-orange-700"
            onChange={(event) => adjust({ zoom: Number(event.target.value) })}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Zoom in"
            onClick={() => adjust({ zoom: state.zoom + 0.1 })}
          >
            <Plus aria-hidden />
          </Button>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {(
            [
              ["Move left", ArrowLeft, -24, 0],
              ["Move up", ArrowUp, 0, -24],
              ["Move down", ArrowDown, 0, 24],
              ["Move right", ArrowRight, 24, 0],
            ] as const
          ).map(([name, Icon, dx, dy]) => (
            <Button
              type="button"
              variant="outline"
              size="icon"
              key={name}
              aria-label={name}
              onClick={() => adjust({ x: state.x + dx, y: state.y + dy })}
            >
              <Icon aria-hidden />
            </Button>
          ))}
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Rotate counterclockwise"
            onClick={() => adjust({ turn: state.turn - 1, x: state.y, y: -state.x })}
          >
            <RotateCcw aria-hidden />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Rotate clockwise"
            onClick={() => adjust({ turn: state.turn + 1, x: -state.y, y: state.x })}
          >
            <RotateCw aria-hidden />
          </Button>
          <Button type="button" variant="ghost" onClick={() => change(initialCrop)}>
            Reset
          </Button>
        </div>
      </fieldset>
      {(problem || error) && (
        <p role="alert" className="text-sm text-red-800">
          {problem || error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={blocked} onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" className={actionStyle} disabled={blocked} onClick={() => void confirm()}>
          {blocked ? "Saving…" : "Apply & Save Photo"}
        </Button>
      </div>
    </>
  )
}
