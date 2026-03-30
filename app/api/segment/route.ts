// ─────────────────────────────────────────────────────────────────────────────
// app/api/segment/route.ts
//
// Two modes selected by the client based on CCA blob analysis:
//
//   classify (default — alphabet specimen sheets):
//     Receives annotated PNG + CCA blob coords. Gemini classifies each
//     numbered box. CCA provides pixel-accurate bboxes.
//
//   detect (running text / posters / any non-specimen source):
//     Receives the raw image only. Gemini finds and localises one clean
//     example of each letter/digit itself, returning bounding boxes.
//     Less precise than CCA but works on any source.
// ─────────────────────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from 'next/server'
import { GoogleGenAI } from '@google/genai'
import type { GeminiSegmentResponse, DetectedGlyph, FontMetrics, ComponentBlob } from '@/types'

const ALL_GLYPHS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')

// ─── Classify mode prompt ─────────────────────────────────────────────────────

function buildClassifyPrompt(numBoxes: number): string {
  return `This image shows hand-lettered or typographic characters with numbered red bounding boxes labeled 1 through ${numBoxes}.

Each box contains exactly one letter or digit. The lettering may be:
- Outlined/hollow (thin ink strokes forming the outer edge of letterforms, NOT filled in)
- Solid filled (fully black letterforms)
- Hand-drawn (imperfect, wobbly, or sketchy)
- Condensed or extended proportions
- Thin or thick stroke weight

For each numbered box, identify which single letter or digit is inside it.
Important: look at the OVERALL SHAPE of what is in the box — an outlined "A" still looks like an A even though it is hollow inside.
- Uppercase letters (A, B, C…) → return lowercase (a, b, c…)
- Digits (0–9) → return the digit as a string
- If the box clearly does not contain a recognisable letter or digit → return null
- If unsure between two letters, pick the most likely one

Also analyze the overall lettering style.

Return ONLY valid JSON — no markdown, no code fences:
{
  "identifications": { "1": "a", "2": "b", "3": null },
  "metrics": {
    "xHeight": 0.55, "capHeight": 0.72, "ascender": 0.80, "descender": -0.20,
    "slant": 0, "strokeWeight": "light", "styleNotes": "..."
  }
}`
}

// ─── Detect mode prompt ───────────────────────────────────────────────────────

const DETECT_PROMPT = `This image contains typography or lettering — it may be a poster, sign, page, or any text source.

Your task is to locate ONE clean, complete, unambiguous example of each letter and digit visible in the image.

Strict rules:
- Only include a character if you are highly confident it is complete and unambiguous
- Return ONLY letters (a–z) and digits (0–9) — absolutely no punctuation, periods, hyphens, commas, colons, parentheses, or symbols
- Return each character at most ONCE — pick the single clearest instance
- Treat uppercase and lowercase as the same (return lowercase)
- The bounding box must enclose the FULL character with a small margin — not just part of it
- Box format: [y_min, x_min, y_max, x_max] as integers 0–1000 (0,0 = top-left)
- If you are not sure whether something is a letter or punctuation, skip it

Also describe the lettering style.

Return ONLY valid JSON — no markdown, no code fences:
{
  "detections": [
    {"char": "a", "box": [120, 45, 310, 190]},
    {"char": "b", "box": [120, 200, 310, 345]}
  ],
  "metrics": {
    "xHeight": 0.55, "capHeight": 0.72, "ascender": 0.80, "descender": -0.20,
    "slant": 0, "strokeWeight": "medium", "styleNotes": "..."
  }
}`

// ─── Shared helpers ───────────────────────────────────────────────────────────

function parseMetrics(m: Record<string, unknown>): FontMetrics {
  return {
    xHeight:      (m.xHeight      as number) ?? 0.55,
    capHeight:    (m.capHeight    as number) ?? 0.72,
    ascender:     (m.ascender     as number) ?? 0.80,
    descender:    (m.descender    as number) ?? -0.20,
    slant:        (m.slant        as number) ?? 0,
    strokeWeight: (m.strokeWeight as FontMetrics['strokeWeight']) ?? 'light',
    styleNotes:   (m.styleNotes   as string) ?? '',
  }
}

function parseJSON(text: string): Record<string, unknown> {
  const clean = text.replace(/^```(?:json)?\n?/m, '').replace(/\n?```$/m, '').trim()
  return JSON.parse(clean)
}

// ─── Route ────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'GEMINI_API_KEY not configured' }, { status: 500 })
  }

  try {
    const formData = await req.formData()
    const mode     = (formData.get('mode') as string | null) ?? 'classify'
    const genAI    = new GoogleGenAI({ apiKey })

    // ── DETECT MODE ────────────────────────────────────────────────────────────
    if (mode === 'detect') {
      const imageFile = formData.get('image') as File | null
      if (!imageFile) return NextResponse.json({ error: 'Missing image' }, { status: 400 })

      const base64 = Buffer.from(await imageFile.arrayBuffer()).toString('base64')
      const mimeType = (imageFile.type || 'image/jpeg') as 'image/jpeg' | 'image/png' | 'image/webp'

      const result = await genAI.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [{ parts: [
          { inlineData: { data: base64, mimeType } },
          { text: DETECT_PROMPT },
        ]}],
      })

      const raw = parseJSON(result.text ?? '')
      const detections = (raw.detections as Array<{ char: string; box: number[] }>) ?? []

      const detected: DetectedGlyph[] = []
      const seen = new Set<string>()

      for (const d of detections) {
        const char = d.char?.toLowerCase().replace(/[^a-z0-9]/g, '')
        if (!char || char.length !== 1 || !/^[a-z0-9]$/.test(char)) continue
        if (seen.has(char)) continue
        seen.add(char)

        const [y0, x0, y1, x1] = d.box
        // Gemini returns 0–1000; add small padding so stroke edges aren't clipped
        const pad = 15
        const px0 = Math.max(0,    x0 - pad)
        const py0 = Math.max(0,    y0 - pad)
        const px1 = Math.min(1000, x1 + pad)
        const py1 = Math.min(1000, y1 + pad)
        detected.push({
          char,
          bbox: { x: px0 / 1000, y: py0 / 1000, w: (px1 - px0) / 1000, h: (py1 - py0) / 1000 },
          confidence: 0.8,
        })
      }

      const detectedChars = new Set(detected.map((d) => d.char))
      const missingGlyphs = ALL_GLYPHS.filter((c) => !detectedChars.has(c))
      const metrics = parseMetrics((raw.metrics as Record<string, unknown>) ?? {})

      return NextResponse.json({ detected, metrics, missingGlyphs } satisfies GeminiSegmentResponse)
    }

    // ── CLASSIFY MODE (default) ────────────────────────────────────────────────
    const imageFile = formData.get('annotatedImage') as File | null
    const blobsJson = formData.get('blobs') as string | null
    if (!imageFile || !blobsJson) {
      return NextResponse.json({ error: 'Missing annotatedImage or blobs' }, { status: 400 })
    }

    const blobs: ComponentBlob[] = JSON.parse(blobsJson)
    const base64 = Buffer.from(await imageFile.arrayBuffer()).toString('base64')

    const result = await genAI.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [{ parts: [
        { inlineData: { data: base64, mimeType: 'image/png' } },
        { text: buildClassifyPrompt(blobs.length) },
      ]}],
    })

    const raw = parseJSON(result.text ?? '')
    const ids = raw.identifications as Record<string, string | null>

    const detected: DetectedGlyph[] = []
    const seen = new Set<string>()

    for (const blob of blobs) {
      const rawChar = ids[String(blob.id)]
      if (!rawChar) continue
      const char = rawChar.toLowerCase()
      if (!/^[a-z0-9]$/.test(char)) continue
      if (seen.has(char)) continue
      seen.add(char)
      detected.push({
        char,
        bbox: { x: blob.x, y: blob.y, w: blob.w, h: blob.h },
        confidence: 0.95,
      })
    }

    const detectedChars = new Set(detected.map((d) => d.char))
    const missingGlyphs = ALL_GLYPHS.filter((c) => !detectedChars.has(c))
    const metrics = parseMetrics((raw.metrics as Record<string, unknown>) ?? {})

    return NextResponse.json({ detected, metrics, missingGlyphs } satisfies GeminiSegmentResponse)

  } catch (err) {
    const message = err instanceof Error ? err.message : 'Segmentation failed'
    console.error('[api/segment]', err)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
