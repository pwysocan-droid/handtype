// ─────────────────────────────────────────────────────────────────────────────
// app/api/synthesize/route.ts
//
// Synthesize missing glyphs from detected ones using geometric transforms.
// No Gemini calls — LLMs can't reliably generate SVG bezier coordinates.
//
// Uses each path's actual bounding box for transforms (not a fixed constant),
// so mirroring and rotation work correctly regardless of glyph size.
// ─────────────────────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from 'next/server'
import type { GeminiSynthesisResponse } from '@/types'

// ─── Bounding box from path string ───────────────────────────────────────────

function pathBBox(d: string) {
  const nums = (d.match(/-?[\d]+(?:\.\d+)?/g) ?? []).map(Number)
  if (nums.length < 2) return { x0: 0, y0: 0, x1: 80, y1: 90 }
  const xs = nums.filter((_, i) => i % 2 === 0)
  const ys = nums.filter((_, i) => i % 2 === 1)
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

// ─── Transforms using actual glyph bounding box ───────────────────────────────

type XY = [number, number]
type BB = ReturnType<typeof pathBBox>

function transformCoords(pathD: string, fn: (x: number, y: number, bb: BB) => XY): string {
  const bb = pathBBox(pathD)
  return pathD.replace(/(-?[\d]+(?:\.\d+)?)[\s,](-?[\d]+(?:\.\d+)?)/g, (_, xs, ys) => {
    const [nx, ny] = fn(parseFloat(xs), parseFloat(ys), bb)
    return `${nx.toFixed(2)},${ny.toFixed(2)}`
  })
}

// Mirror left ↔ right around glyph centre
const mirrorX  = (d: string) => transformCoords(d, (x, y, bb) => [bb.x0 + bb.x1 - x, y])
// Mirror top ↔ bottom around glyph centre
const mirrorY  = (d: string) => transformCoords(d, (x, y, bb) => [x, bb.y0 + bb.y1 - y])
// 180° rotation around glyph centre
const rot180   = (d: string) => transformCoords(d, (x, y, bb) => [bb.x0 + bb.x1 - x, bb.y0 + bb.y1 - y])

// ─── Relationship table ───────────────────────────────────────────────────────
// [source, target, transform]
// Ordered so that the best source is tried first.

const PAIRS: Array<[string, string, (d: string) => string]> = [
  // Classic horizontal mirrors
  ['b', 'd',  mirrorX], ['d', 'b',  mirrorX],
  ['p', 'q',  mirrorX], ['q', 'p',  mirrorX],

  // Vertical flip (b↔p, d↔q)
  ['b', 'p',  mirrorY], ['p', 'b',  mirrorY],
  ['d', 'q',  mirrorY], ['q', 'd',  mirrorY],

  // 180° rotation
  ['n', 'u',  rot180],  ['u', 'n',  rot180],
  ['m', 'w',  rot180],  ['w', 'm',  rot180],
  ['6', '9',  rot180],  ['9', '6',  rot180],

  // Loose relatives — best approximation available
  ['o', 'c',  mirrorX], // c ≈ o opened on one side
  ['o', 'e',  mirrorX], // e ≈ o (rough but usable placeholder)
  ['o', '0',  mirrorX], // 0 ≈ o
  ['n', 'r',  mirrorX], // r ≈ left half of n
  ['l', 'i',  mirrorX], // i ≈ l
  ['l', '1',  mirrorX], // 1 ≈ l
  ['o', '8',  rot180],
  ['n', 'h',  mirrorX],
  ['m', 'w',  rot180],

  // T: flip L upside-down → horizontal bar moves to top, vertical stem goes down
  // Works well for tall condensed styles where L and T share the same proportions.
  ['l', 't',  mirrorY],
]

// ─── Route ───────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      paths: Record<string, string>
      missingGlyphs: string[]
      styleNotes: string
    }
    const { paths, missingGlyphs } = body
    const synthesized: GeminiSynthesisResponse['synthesized'] = []

    for (const missing of missingGlyphs) {
      for (const [src, tgt, transform] of PAIRS) {
        if (tgt !== missing) continue
        const sourcePath = paths[src]
        if (!sourcePath) continue
        synthesized.push({ char: missing, svgPath: transform(sourcePath), sourceChar: src })
        break
      }
      // If no pair found, the glyph is simply absent — canvas renders a blank space
    }

    return NextResponse.json({ synthesized } satisfies GeminiSynthesisResponse)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Synthesis failed'
    console.error('[api/synthesize]', err)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
