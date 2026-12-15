import test from 'node:test'
import assert from 'node:assert/strict'
import { cascadeWindowPosition } from './window-placement.ts'

test('centers the first window when no visible windows exist', () => {
  const pos = cascadeWindowPosition({
    size: { width: 800, height: 600 },
    bounds: { width: 1280, height: 800 },
    existing: [],
  })
  assert.deepEqual(pos, { x: 240, y: 100 })
})

test('cascades subsequent windows down and right from the active window', () => {
  const first = { x: 240, y: 100, width: 800, height: 600 }
  const secondPos = cascadeWindowPosition({
    size: { width: 800, height: 600 },
    bounds: { width: 1280, height: 800 },
    existing: [first],
  })
  assert.deepEqual(secondPos, { x: 272, y: 132 })

  const thirdPos = cascadeWindowPosition({
    size: { width: 800, height: 600 },
    bounds: { width: 1280, height: 800 },
    existing: [first, { ...secondPos, width: 800, height: 600 }],
  })
  assert.deepEqual(thirdPos, { x: 304, y: 164 })
})

test('wraps back inside bounds when cascading reaches the workspace edge', () => {
  const pos = cascadeWindowPosition({
    size: { width: 800, height: 600 },
    bounds: { width: 1280, height: 700 },
    existing: [{ x: 460, y: 80, width: 800, height: 600 }],
  })
  // maxX = 1280 - 800 - 12 = 468, maxY = 700 - 600 - 12 = 88
  // 460 + 32 > 468 -> wraps to 12; 80 + 32 > 88 -> wraps to 12
  assert.deepEqual(pos, { x: 12, y: 12 })
})

test('avoids overlapping an already occupied cascade slot', () => {
  // Window 2 is at (272, 132), then user focuses window 1 at (240, 100) and opens window 3.
  const existing = [
    { x: 272, y: 132, width: 700, height: 500 },
    { x: 240, y: 100, width: 700, height: 500 },
  ]
  const pos = cascadeWindowPosition({
    size: { width: 700, height: 500 },
    bounds: { width: 1280, height: 800 },
    existing,
  })
  assert.deepEqual(pos, { x: 304, y: 164 })
})

test('clamps cleanly when workspace is smaller than the window', () => {
  const pos = cascadeWindowPosition({
    size: { width: 900, height: 700 },
    bounds: { width: 800, height: 600 },
    existing: [{ x: 0, y: 0, width: 900, height: 700 }],
  })
  assert.deepEqual(pos, { x: 0, y: 0 })
})
