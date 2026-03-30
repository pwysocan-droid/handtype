// ─────────────────────────────────────────────────────────────────────────────
// lib/tracer.ts — Raster → SVG path conversion (browser only)
//
// Pipeline per glyph:
//   1. Crop bounding box from source image
//   2. Binarize (threshold) → strict black/white
//   3. Flood-fill from image edges to mark background white pixels
//      → any enclosed white region (inside outlined letters) becomes black
//      → hollow/outlined letters become solid filled shapes
//   4. Run imagetracerjs on the now-solid glyph
//   5. Combine all dark paths, normalize to font units
// ─────────────────────────────────────────────────────────────────────────────

import type { DetectedGlyph, GlyphPath } from '@/types'
import { otsuThreshold } from './segmenter'

export const TARGET_HEIGHT = 90  // font units (exported so synthesize route can match)
const FALLBACK_WIDTH = 70

const TRACE_OPTIONS = {
  numberofcolors: 2,
  colorsampling: 1,
  colorquantcycles: 3,
  pathomit: 4,    // keep more detail for thin/delicate strokes (was 8)
  ltres: 1,
  qtres: 1,
  scale: 1,
  strokewidth: 0,
}

// ─── Load File → HTMLImageElement ─────────────────────────────────────────────

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload  = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Failed to load image')) }
    img.src = url
  })
}

// ─── Binarize ─────────────────────────────────────────────────────────────────
// Uses Otsu's method to auto-detect the ink/paper threshold — works for any
// paper tone, ink density, or scan exposure level.

function binarize(data: Uint8ClampedArray): void {
  const threshold = otsuThreshold(data)
  for (let i = 0; i < data.length; i += 4) {
    const luma = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114
    const v = luma <= threshold ? 0 : 255  // ≤ is correct Otsu convention
    data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255
  }
}

// ─── Flood-fill enclosed white regions → black ────────────────────────────────
// BFS from all edge pixels. White pixels reachable from edges = paper background.
// White pixels NOT reachable = enclosed inside an outlined letter → fill black.
// This converts hollow outlined glyphs into solid filled shapes before tracing.

function fillEnclosedRegions(data: Uint8ClampedArray, width: number, height: number): void {
  const total = width * height
  const background = new Uint8Array(total)  // 1 = confirmed background (reachable from edge)
  const queue: number[] = []

  const seed = (idx: number) => {
    if (!background[idx] && data[idx * 4] === 255) {
      background[idx] = 1
      queue.push(idx)
    }
  }

  // Seed all white pixels on the four edges
  for (let x = 0; x < width; x++) {
    seed(x)
    seed((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    seed(y * width)
    seed(y * width + width - 1)
  }

  // BFS: flood-fill outward through connected white pixels
  let head = 0
  while (head < queue.length) {
    const idx = queue[head++]
    const x = idx % width
    const y = (idx - x) / width

    if (x > 0           && !background[idx - 1]     && data[(idx - 1)     * 4] === 255) { background[idx - 1]     = 1; queue.push(idx - 1) }
    if (x < width - 1   && !background[idx + 1]     && data[(idx + 1)     * 4] === 255) { background[idx + 1]     = 1; queue.push(idx + 1) }
    if (y > 0           && !background[idx - width] && data[(idx - width) * 4] === 255) { background[idx - width] = 1; queue.push(idx - width) }
    if (y < height - 1  && !background[idx + width] && data[(idx + width) * 4] === 255) { background[idx + width] = 1; queue.push(idx + width) }
  }

  // Any un-visited white pixel is enclosed → make it black (solid fill)
  for (let i = 0; i < total; i++) {
    if (!background[i] && data[i * 4] === 255) {
      data[i * 4] = 0; data[i * 4 + 1] = 0; data[i * 4 + 2] = 0
    }
  }
}

// ─── Combine all dark paths from imagetracerjs SVG ────────────────────────────
// After flood-fill, the glyph is solid; imagetracerjs may still split it into
// multiple <path> elements. Combine them all into one d string.

function extractAllDarkPaths(svgStr: string): string | null {
  const darkPaths: string[] = []
  const pathRe = /<path\b[^>]*>/g
  let m: RegExpExecArray | null

  while ((m = pathRe.exec(svgStr)) !== null) {
    const elem = m[0]
    const fillMatch = elem.match(/fill="([^"]+)"/)
    const dMatch   = elem.match(/\sd="([^"]+)"/)
    if (!fillMatch || !dMatch) continue

    const rgba = fillMatch[1].match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
    if (!rgba) continue
    const brightness = (parseInt(rgba[1]) + parseInt(rgba[2]) + parseInt(rgba[3])) / 3
    if (brightness < 128) darkPaths.push(dMatch[1])
  }

  return darkPaths.length > 0 ? darkPaths.join(' ') : null
}

// ─── Scale path to font units ─────────────────────────────────────────────────

function normalizeToFontUnits(
  pathD: string,
  cropW: number,
  cropH: number
): { pathD: string; width: number } {
  const scale = TARGET_HEIGHT / Math.max(cropH, 1)
  const width = Math.round(cropW * scale)
  const normalized = pathD.replace(/-?[\d]+(?:\.\d+)?/g, (n) =>
    (parseFloat(n) * scale).toFixed(2)
  )
  return { pathD: normalized, width }
}

// ─── Trace one glyph crop ─────────────────────────────────────────────────────

async function traceGlyphRegion(
  ctx: CanvasRenderingContext2D,
  bbox: DetectedGlyph['bbox'],
  imgW: number,
  imgH: number
): Promise<{ svgPath: string; width: number; height: number } | null> {
  const margin = Math.max(4, Math.round(Math.min(imgW, imgH) * 0.012))
  const px = Math.max(0, Math.round(bbox.x * imgW) - margin)
  const py = Math.max(0, Math.round(bbox.y * imgH) - margin)
  const pw = Math.min(imgW - px, Math.round(bbox.w * imgW) + margin * 2)
  const ph = Math.min(imgH - py, Math.round(bbox.h * imgH) + margin * 2)

  if (pw < 8 || ph < 8) return null

  const imageData = ctx.getImageData(px, py, pw, ph)

  binarize(imageData.data)
  // Note: fillEnclosedRegions is intentionally NOT called here.
  // This typeface uses outlined/hollow letterforms — we want to trace the ink
  // strokes as-is, not convert them to solid fills (which produces rectangular
  // blobs for letters like B, D, O whose ink fills most of their bounding box).

  const ImageTracer = await import('imagetracerjs')

  let svgStr: string
  try {
    svgStr = ImageTracer.imagedataToSVG(
      { width: imageData.width, height: imageData.height, data: imageData.data },
      TRACE_OPTIONS
    )
  } catch (err) {
    console.warn('[tracer] imagedataToSVG failed:', err)
    return null
  }

  const pathD = extractAllDarkPaths(svgStr)
  if (!pathD) return null

  const { pathD: normalized, width } = normalizeToFontUnits(pathD, pw, ph)
  return { svgPath: normalized, width, height: TARGET_HEIGHT }
}

// ─── Fallback for failed traces ───────────────────────────────────────────────

function placeholderPath(char: string): string {
  const seed = char.charCodeAt(0)
  const w = 55 + (seed % 20)
  return `M5,${TARGET_HEIGHT} L${w - 5},${TARGET_HEIGHT} L${w},5 L0,5 Z`
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function traceGlyphs(
  file: File,
  detected: DetectedGlyph[]
): Promise<Map<string, GlyphPath>> {
  const img = await loadImage(file)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return new Map()
  ctx.drawImage(img, 0, 0)

  const results = new Map<string, GlyphPath>()
  for (const glyph of detected) {
    const traced = await traceGlyphRegion(ctx, glyph.bbox, img.naturalWidth, img.naturalHeight)
    results.set(glyph.char, {
      char: glyph.char,
      svgPath: traced?.svgPath ?? placeholderPath(glyph.char),
      width:   traced?.width  ?? FALLBACK_WIDTH,
      height:  traced?.height ?? TARGET_HEIGHT,
      synthesized: false,
    })
  }
  return results
}
