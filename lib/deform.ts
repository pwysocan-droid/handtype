// ─────────────────────────────────────────────────────────────────────────────
// lib/deform.ts — Wobble + Shake deformation engine
//
// Works on SVG path command arrays. Two independent deformations:
//
//   Wobble — sine wave displacement perpendicular to stroke direction.
//            Applied to bezier control points. Amplitude + frequency sliders.
//
//   Shake  — per-character seeded random translation + rotation offset.
//            Same seed = same layout every render. Seed slider = variation.
//
// Both run at preview time (canvas) and export time (baked into TTF paths).
// ─────────────────────────────────────────────────────────────────────────────

import type { DeformParams } from '@/types'

// ─── Seeded random ────────────────────────────────────────────────────────────
// Deterministic: same (index, seed) → same value. No Math.random() in render.

export function seededRand(index: number, seed: number): number {
  const x = Math.sin(index * 9301 + seed * 49297 + 233) * 233280
  return x - Math.floor(x)
}

// Returns a value in [-1, 1]
export function seededRandSigned(index: number, seed: number): number {
  return seededRand(index, seed) * 2 - 1
}

// ─── Point types ─────────────────────────────────────────────────────────────

export interface Point {
  x: number
  y: number
}

export interface CharTransform {
  tx: number    // x translate (pixels at current scale)
  ty: number    // y translate
  rot: number   // rotation degrees
}

// ─── Shake: per-character transform ──────────────────────────────────────────
// charIndex: position of this character in the string (0-based)
// deform.shakeAmt: 0–100 → maps to max pixel offset / degree rotation

export function getCharShake(charIndex: number, deform: DeformParams): CharTransform {
  const { shakeAmt, shakeSeed } = deform
  const amt = shakeAmt / 100

  const tx = seededRandSigned(charIndex, shakeSeed) * amt * 6
  const ty = seededRandSigned(charIndex + 100, shakeSeed) * amt * 4
  const rot = seededRandSigned(charIndex + 200, shakeSeed) * amt * 4

  return { tx, ty, rot }
}

// ─── Wobble: point-level displacement ────────────────────────────────────────
// Combines a sine wave (large-scale undulation) with per-point seeded noise
// (small-scale hand-tremor). Both X and Y are perturbed.
// ptIdx: index of this point within the path (0-based) — drives the noise seed.
// charIdx: character index in the string — keeps each letter's noise distinct.

export function wobblePoint(
  point: Point,
  glyphWidth: number,
  deform: DeformParams,
  ptIdx = 0,
  charIdx = 0
): Point {
  const { wobbleAmt, wobbleFreq, shakeSeed } = deform
  const amplitude = (wobbleAmt / 100) * 4

  // Sine component — one gentle arc per stroke (very low frequency)
  // Max 1.5 cycles across the glyph width so it reads as a slow organic bend,
  // not a mechanical zigzag.
  const frequency = (wobbleFreq / 100) * 1.5
  const phase = (point.x / Math.max(glyphWidth, 1)) * Math.PI * 2 * frequency
  const sineY = amplitude * 0.75 * Math.sin(phase)

  // Low-frequency noise: group every ~6 points so nearby control points share
  // almost the same offset → smooth gentle drift, not jagged kinks.
  const bucket = Math.floor(ptIdx / 6)
  const noiseScale = amplitude * 0.28
  const noiseY = seededRandSigned(bucket + charIdx * 200,      shakeSeed) * noiseScale
  const noiseX = seededRandSigned(bucket + charIdx * 200 + 99, shakeSeed) * noiseScale * 0.2

  return {
    x: point.x + noiseX,
    y: point.y + sineY + noiseY,
  }
}

// ─── Canvas-level deformation ─────────────────────────────────────────────────
// Used by PreviewCanvas. Takes a char + its canvas position, returns the
// CSS transform string to apply to the character's drawing context.

export function getCanvasCharTransform(
  charIndex: number,
  fontSize: number,
  deform: DeformParams
): { translateX: number; translateY: number; rotate: number } {
  const shake = getCharShake(charIndex, deform)
  const scale = fontSize / 60 // normalize shake to font size

  // Wobble contribution to vertical offset — simulated on the character level
  // (full path-level wobble only happens at export; canvas uses this approximation)
  const { wobbleAmt, wobbleFreq } = deform
  const amplitude = (wobbleAmt / 100) * 3 * scale
  const frequency = (wobbleFreq / 100) * 1.5
  const wobbleY = amplitude * Math.sin(charIndex * frequency)

  return {
    translateX: shake.tx * scale,
    translateY: shake.ty * scale + wobbleY,
    rotate: shake.rot,
  }
}

// ─── SVG path deformation ────────────────────────────────────────────────────
// Used at export time. Parses the path d string, applies wobble to each point.
// Returns a new deformed path d string.

export function deformSVGPath(
  pathD: string,
  glyphWidth: number,
  deform: DeformParams,
  charIdx = 0
): string {
  if (deform.wobbleAmt === 0) return pathD

  const commands = parsePath(pathD)
  let ptIdx = 0

  const deformed = commands.map((cmd) => {
    if (!cmd.args || cmd.args.length === 0) return cmd
    const args = [...cmd.args]

    for (let i = 0; i + 1 < args.length; i += 2) {
      const pt = wobblePoint({ x: args[i], y: args[i + 1] }, glyphWidth, deform, ptIdx++, charIdx)
      args[i] = pt.x
      args[i + 1] = pt.y
    }
    return { ...cmd, args }
  })

  return serializePath(deformed)
}

// ─── SVG path parser (minimal) ────────────────────────────────────────────────

interface PathCommand {
  cmd: string
  args: number[]
}

function parsePath(d: string): PathCommand[] {
  const commands: PathCommand[] = []
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g
  let match

  while ((match = re.exec(d)) !== null) {
    const cmd = match[1]
    const argsStr = match[2].trim()
    const args = argsStr
      ? argsStr
          .split(/[\s,]+/)
          .filter(Boolean)
          .map(Number)
      : []
    commands.push({ cmd, args })
  }

  return commands
}

function serializePath(commands: PathCommand[]): string {
  return commands
    .map(({ cmd, args }) =>
      args.length > 0
        ? `${cmd}${args.map((n) => n.toFixed(2)).join(' ')}`
        : cmd
    )
    .join(' ')
}

// ─── Tracking ────────────────────────────────────────────────────────────────
// Maps the tracking slider (0–100) to an em-unit letter-spacing value.
// 50 = neutral (0em offset), 0 = tight (-0.05em), 100 = wide (0.12em)

export function trackingToEm(trackingValue: number): number {
  return (trackingValue - 50) / 50 * 0.08
}
