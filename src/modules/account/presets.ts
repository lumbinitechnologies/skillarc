// Only application-owned shapes and colors are interpolated in this drawing.
// Never render uploaded markup or fetch a remote picture.
const colors = [
  ["#f7d6c2", "#ad4e20"],
  ["#d4e8ff", "#244a84"],
  ["#dbebe2", "#235d45"],
  ["#e3dafa", "#6546a6"],
  ["#fbe9b9", "#84551a"],
  ["#cdeaec", "#185967"],
  ["#d3ddf3", "#3b538e"],
  ["#ffd6e2", "#a02253"],
  ["#e0e9c3", "#465a13"],
  ["#ccdfe7", "#245572"],
  ["#f5dbc3", "#944418"],
  ["#ebd8ee", "#723a7a"],
] as const
export const presets = colors.map((_, index) => "p" + (index + 1))
export function presetDrawing(id: string) {
  const n = presets.indexOf(id)
  if (n < 0) throw new Error("Unknown picture")
  const [background, ink] = colors[n]
  const frame = [
    '<circle cx="64" cy="56" r="27"/>',
    '<rect x="37" y="29" width="54" height="56" rx="21"/>',
    '<path d="M38 59 Q35 20 65 25 Q93 25 91 56 Q91 85 64 86 Q36 85 38 59"/>',
  ][n % 3]
  const accessory = [
    '<path d="M39 47 Q58 20 89 45 Q87 24 65 24 Q42 25 39 47"/>',
    '<circle cx="64" cy="26" r="11"/>',
    '<path d="M30 44 L64 24 L99 44 L64 52 Z"/>',
    '<path d="M43 43 L38 19 L56 33 M72 33 L91 19 L85 43 Z"/>',
  ][Math.floor(n / 3)]
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 128 128">' +
    '<rect width="128" height="128" fill="' +
    background +
    '"/><g fill="' +
    ink +
    '">' +
    '<path d="M15 132 Q17 92 64 92 Q111 92 113 132 Z"/>' +
    frame +
    accessory +
    '</g><g fill="' +
    background +
    '"><circle cx="54" cy="55" r="3"/><circle cx="74" cy="55" r="3"/></g>' +
    '<path d="M55 68 Q64 75 73 68" fill="none" stroke="' +
    background +
    '" stroke-linecap="round" stroke-width="3"/></svg>'
  )
}
