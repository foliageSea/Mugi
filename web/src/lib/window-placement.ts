export interface WindowBounds {
  width: number
  height: number
}

export interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

export interface CascadePlacementOptions {
  size: WindowBounds
  bounds: WindowBounds
  existing: readonly WindowRect[]
  margin?: number
  stepX?: number
  stepY?: number
  overlapThreshold?: number
}

const DEFAULT_MARGIN = 12
const DEFAULT_STEP = 32
const DEFAULT_OVERLAP_THRESHOLD = 16
const MAX_ATTEMPTS = 32

function isOverlapping(x: number, y: number, existing: readonly WindowRect[], threshold: number) {
  return existing.some(
    (item) => Math.abs(item.x - x) < threshold && Math.abs(item.y - y) < threshold,
  )
}

export function cascadeWindowPosition({
  size,
  bounds,
  existing,
  margin = DEFAULT_MARGIN,
  stepX = DEFAULT_STEP,
  stepY = DEFAULT_STEP,
  overlapThreshold = DEFAULT_OVERLAP_THRESHOLD,
}: CascadePlacementOptions): { x: number; y: number } {
  const minX = Math.min(margin, Math.max(0, Math.round((bounds.width - size.width) / 2)))
  const minY = Math.min(margin, Math.max(0, Math.round((bounds.height - size.height) / 2)))
  const maxX = Math.max(minX, Math.round(bounds.width - size.width - margin))
  const maxY = Math.max(minY, Math.round(bounds.height - size.height - margin))
  const centerX = Math.max(minX, Math.min(maxX, Math.round((bounds.width - size.width) / 2)))
  const centerY = Math.max(minY, Math.min(maxY, Math.round((bounds.height - size.height) / 2)))

  if (!existing.length) return { x: centerX, y: centerY }

  const anchor = existing[existing.length - 1]
  let x = Math.round(anchor.x + stepX)
  let y = Math.round(anchor.y + stepY)

  const wrap = () => {
    if (x > maxX || x < minX) x = minX
    if (y > maxY || y < minY) y = minY
  }

  wrap()

  if (maxX === minX && maxY === minY) return { x, y }

  const fallback = { x, y }
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (!isOverlapping(x, y, existing, overlapThreshold)) return { x, y }
    x += stepX
    y += stepY
    wrap()
  }

  return fallback
}
