export const side = 512
export const initialCrop = { x: 0, y: 0, zoom: 1, turn: 0 }
export type Crop = typeof initialCrop

// Keep the entire square covered. Rotations are quarter turns, so for odd
// turns width and height trade places in the available travel calculation.
export function cropFrame(width: number, height: number, state: Crop) {
  const zoom = Math.min(4, Math.max(1, state.zoom))
  const scale = (zoom * side) / Math.min(width, height)
  const turn = ((state.turn % 4) + 4) % 4
  const visibleWidth = turn % 2 === 0 ? width : height
  const visibleHeight = turn % 2 === 0 ? height : width
  function offset(v: number, total: number) {
    const limit = Math.max(0, (total * scale - side) / 2)
    return Math.min(limit, Math.max(-limit, v))
  }
  return { x: offset(state.x, visibleWidth), y: offset(state.y, visibleHeight), zoom, turn, scale }
}
