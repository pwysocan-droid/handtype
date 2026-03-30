// ─────────────────────────────────────────────────────────────────────────────
// lib/gemini.ts — Client-side wrappers for Gemini API routes
//
// segmentImage:
//   1. Runs connected component analysis in the browser (lib/segmenter.ts)
//      → pixel-accurate bounding boxes, no API call needed for localization
//   2. Draws numbered bounding boxes on a copy of the image
//   3. POSTs the annotated image + blob coords to /api/segment
//   4. Gemini classifies each numbered box ("box 3 is 'b'")
//      — pure classification, which it's great at
//
// synthesizeMissingGlyphs:
//   POSTs to /api/synthesize (geometric transforms only, no Gemini SVG generation)
// ─────────────────────────────────────────────────────────────────────────────

import type { GeminiSegmentResponse, GeminiSynthesisResponse, GlyphChar } from '@/types'
import { detectComponents } from './segmenter'

// ─── Segment image ────────────────────────────────────────────────────────────

export async function segmentImage(file: File): Promise<GeminiSegmentResponse> {
  // Step 1: pixel-accurate glyph detection in browser
  const { blobs, annotatedBlob } = await detectComponents(file)

  if (blobs.length === 0) {
    throw new Error(
      'No character regions detected. Make sure the image has dark characters on a light background, with space between each letter.'
    )
  }

  // Classify mode: CCA bboxes + Gemini labels — best for alphabet specimen sheets
  const formData = new FormData()
  formData.append('annotatedImage', annotatedBlob, 'annotated.png')
  formData.append('blobs', JSON.stringify(blobs))
  formData.append('mode', 'classify')

  const res = await fetch('/api/segment', { method: 'POST', body: formData })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Segmentation failed')
  }
  return res.json()
}

// ─── Synthesize missing glyphs ────────────────────────────────────────────────

export async function synthesizeMissingGlyphs(
  detectedPaths: Map<GlyphChar, string>,
  missingGlyphs: GlyphChar[],
  styleNotes: string
): Promise<GeminiSynthesisResponse> {
  const paths: Record<string, string> = {}
  for (const [char, path] of detectedPaths) paths[char] = path

  const res = await fetch('/api/synthesize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths, missingGlyphs, styleNotes }),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Synthesis failed')
  }
  return res.json()
}

// ─── Generate a missing glyph via Gemini image generation ────────────────────
// Renders up to 6 reference glyphs to canvas PNGs, sends them to the
// generate-glyph route, and returns a File the tracer can consume.

export async function generateGlyphImage(
  char: string,
  referencePaths: Map<string, { svgPath: string; width: number; height: number }>,
  styleNotes: string
): Promise<File> {
  const SIZE = 200  // px — reference glyph render size

  // Pick up to 6 reference glyphs — prefer visually distinct ones
  const refs = [...referencePaths.entries()].slice(0, 6)

  const formData = new FormData()
  formData.append('char', char)
  formData.append('styleNotes', styleNotes)

  for (const [refChar, glyph] of refs) {
    const canvas = document.createElement('canvas')
    canvas.width = SIZE
    canvas.height = SIZE
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, SIZE, SIZE)

    const scale = (SIZE * 0.8) / glyph.height
    ctx.save()
    ctx.translate(SIZE * 0.1, SIZE * 0.1)
    ctx.scale(scale, scale)
    ctx.fillStyle = '#000000'
    try {
      ctx.fill(new Path2D(glyph.svgPath), 'evenodd')
    } catch { /* skip bad paths */ }
    ctx.restore()

    // Label so Gemini knows which letter each reference is
    ctx.fillStyle = '#888888'
    ctx.font = '12px sans-serif'
    ctx.fillText(refChar.toUpperCase(), 4, SIZE - 4)

    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob(b => b ? res(b) : rej(new Error('toBlob failed')), 'image/png')
    )
    formData.append('referenceImage', blob, `${refChar}.png`)
  }

  const res = await fetch('/api/generate-glyph', { method: 'POST', body: formData })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(err.error ?? 'Generation failed')
  }

  const { imageBase64, mimeType } = await res.json()
  const binary = atob(imageBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new File([bytes], `${char}.png`, { type: mimeType })
}

// ─── Known glyph relationships ────────────────────────────────────────────────

export const GLYPH_RELATIONSHIPS: Record<GlyphChar, GlyphChar> = {
  b: 'd', d: 'b', p: 'q', q: 'p',
  n: 'u', u: 'n',
  '6': '9', '9': '6',
  '2': '5', i: 'l',
}
