// ─────────────────────────────────────────────────────────────────────────────
// app/api/generate-glyph/route.ts
//
// Uses Gemini 2.0 Flash image generation to draw missing glyphs in the same
// style as the detected ones.
//
// Receives:
//   - referenceImages: up to 6 sample glyph PNGs (rendered from detected paths)
//   - char: the character to generate
//   - styleNotes: Gemini's description of the lettering style
//
// Returns:
//   - { imageBase64: string, mimeType: string } — PNG of the generated glyph
//     (white background, black letterform, tight crop)
//     The client passes this through the existing tracer pipeline.
// ─────────────────────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from 'next/server'
import { GoogleGenAI } from '@google/genai'

export async function POST(req: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'GEMINI_API_KEY not configured' }, { status: 500 })
  }

  try {
    const formData      = await req.formData()
    const char          = formData.get('char') as string
    const styleNotes    = (formData.get('styleNotes') as string) ?? ''
    const refEntries    = formData.getAll('referenceImage') as File[]

    if (!char || refEntries.length === 0) {
      return NextResponse.json({ error: 'Missing char or referenceImage' }, { status: 400 })
    }

    const genAI = new GoogleGenAI({ apiKey })

    // Build parts: reference glyph images first, then the prompt
    const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = []

    for (const file of refEntries) {
      const buf = await file.arrayBuffer()
      parts.push({
        inlineData: {
          data: Buffer.from(buf).toString('base64'),
          mimeType: (file.type || 'image/png') as string,
        },
      })
    }

    parts.push({
      text: `These images show individual letters in a specific typographic style. ${styleNotes ? `Style description: ${styleNotes}.` : ''}

Generate the letter "${char.toUpperCase()}" in exactly the same typographic style as the reference letters shown:
- Match the stroke weight, proportions, and construction
- White background, black letterform
- The letter should fill most of the image with a small margin on all sides
- Keep the same design language — if the references are geometric use geometric construction, if organic keep organic forms
- Do not add any labels, text, or decorations — just the single letter

Generate only the letter "${char.toUpperCase()}".`,
    })

    const result = await genAI.models.generateContent({
      model: 'gemini-2.0-flash-preview-image-generation',
      contents: [{ parts }],
      // @ts-expect-error — responseModalities not yet in SDK types
      generationConfig: { responseModalities: ['IMAGE'] },
    })

    // Extract image from response
    const candidates = result.candidates ?? []
    for (const candidate of candidates) {
      for (const part of candidate.content?.parts ?? []) {
        if ((part as { inlineData?: { data: string; mimeType: string } }).inlineData) {
          const { data, mimeType } = (part as { inlineData: { data: string; mimeType: string } }).inlineData
          return NextResponse.json({ imageBase64: data, mimeType })
        }
      }
    }

    return NextResponse.json({ error: 'No image generated' }, { status: 500 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Generation failed'
    console.error('[api/generate-glyph]', err)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
