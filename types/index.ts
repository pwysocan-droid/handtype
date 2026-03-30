// ─── Glyph ────────────────────────────────────────────────────────────────────

export type GlyphChar = string // single a-z or 0-9 character

export interface BoundingBox {
  x: number
  y: number
  w: number
  h: number
}

export interface DetectedGlyph {
  char: GlyphChar
  bbox: BoundingBox
  confidence: number // 0–1, from Gemini
}

export interface GlyphPath {
  char: GlyphChar
  svgPath: string         // raw SVG <path d="..."> data string
  width: number           // advance width in font units
  height: number
  synthesized: boolean    // true = Gemini inferred from related glyph
  sourceChar?: GlyphChar  // if synthesized, which detected glyph it derived from
}

// ─── Font metrics ────────────────────────────────────────────────────────────

export interface FontMetrics {
  xHeight: number      // 0–1 ratio of UPM
  capHeight: number
  ascender: number
  descender: number
  slant: number        // degrees
  strokeWeight: 'thin' | 'light' | 'medium' | 'bold' | 'black'
  styleNotes: string   // Gemini's natural language description
}

// ─── Deformation params ───────────────────────────────────────────────────────

export interface DeformParams {
  wobbleAmt: number    // 0–100
  wobbleFreq: number   // 0–100
  shakeAmt: number     // 0–100
  shakeSeed: number    // 0–999
  strokeWeight: number // 0–100
  tracking: number     // 0–100
}

export const DEFAULT_DEFORM: DeformParams = {
  wobbleAmt: 35,
  wobbleFreq: 50,
  shakeAmt: 20,
  shakeSeed: 42,
  strokeWeight: 60,
  tracking: 40,
}

// ─── Connected component blob (browser-side glyph detection) ─────────────────

export interface ComponentBlob {
  id: number  // 1-indexed, matches number drawn on annotated image sent to Gemini
  x: number   // normalized 0–1 relative to source image dimensions
  y: number
  w: number
  h: number
}

// ─── App state ───────────────────────────────────────────────────────────────

export type AppStep = 'upload' | 'segment' | 'preview' | 'export'

export interface AppState {
  step: AppStep
  sourceImage: File | null
  detectedGlyphs: DetectedGlyph[]
  glyphPaths: Map<GlyphChar, GlyphPath>
  fontMetrics: FontMetrics | null
  deform: DeformParams
  previewText: string
  isProcessing: boolean
  error: string | null
}

// ─── Gemini API types ────────────────────────────────────────────────────────

export interface GeminiSegmentResponse {
  detected: DetectedGlyph[]
  metrics: FontMetrics
  missingGlyphs: GlyphChar[]
}

export interface GeminiSynthesisResponse {
  synthesized: Array<{
    char: GlyphChar
    svgPath: string
    sourceChar: GlyphChar
  }>
}
