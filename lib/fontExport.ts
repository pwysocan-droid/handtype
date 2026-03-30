// ─────────────────────────────────────────────────────────────────────────────
// lib/fontExport.ts — Build + download a TTF from deformed glyph paths
//
// Uses opentype.js to assemble a valid binary font from SVG bezier paths.
// Wobble + shake are baked into the outlines at export time, so the TTF
// contains the deformed letterforms — not straight originals.
// ─────────────────────────────────────────────────────────────────────────────

import type { GlyphPath, FontMetrics, DeformParams } from '@/types'
import { deformSVGPath } from './deform'
import { TARGET_HEIGHT } from './tracer'

const UPM = 1000 // units per em — industry standard
// Scale factor from glyph-unit space (0–TARGET_HEIGHT) to TTF units (0–UPM)
const GLYPH_TO_TTF = UPM / TARGET_HEIGHT

// ─── Main export entry point ──────────────────────────────────────────────────

export async function exportTTF(
  glyphPaths: Map<string, GlyphPath>,
  metrics: FontMetrics,
  deform: DeformParams,
  fontName: string = 'Handtype-001'
): Promise<void> {
  // Dynamic import — opentype.js is large, only load on demand
  const opentype = await import('opentype.js')

  const ascender  = Math.round((metrics.ascender  || 0.8)  * UPM)
  const descender = Math.round((metrics.descender || -0.2) * UPM)

  // Build glyph array — opentype.js requires a .notdef glyph as index 0
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const glyphs: any[] = [buildNotdefGlyph(opentype, ascender, descender)]

  // Build one glyph per character in our set — always include all 36,
  // using an empty glyph for any character that wasn't detected/synthesized
  const charOrder = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')

  for (const char of charOrder) {
    const glyphData = glyphPaths.get(char)
    if (!glyphData) {
      // Empty glyph — present in font so apps don't fall back to .notdef
      const isLetter = /^[a-z]$/.test(char)
      glyphs.push(new opentype.Glyph({
        name: char,
        unicodes: isLetter
          ? [char.codePointAt(0)!, char.toUpperCase().codePointAt(0)!]
          : [char.codePointAt(0)!],
        advanceWidth: Math.round(UPM * 0.5),
        path: new opentype.Path(),
      }))
      continue
    }

    const glyph = buildGlyph(opentype, char, glyphData, deform)
    if (glyph) glyphs.push(glyph)
  }

  // Add space character
  glyphs.push(
    new opentype.Glyph({
      name: 'space',
      unicode: 32,
      advanceWidth: Math.round(UPM * 0.3),
      path: new opentype.Path(),
    })
  )

  // Add geometric punctuation
  for (const g of buildPunctuationGlyphs(opentype, ascender)) glyphs.push(g)

  // Assemble font
  const font = new opentype.Font({
    familyName: fontName,
    styleName: 'Regular',
    unitsPerEm: UPM,
    ascender,
    descender,
    glyphs,
  })

  // Download
  font.download(`${fontName}.ttf`)
}

// ─── Build a single glyph ────────────────────────────────────────────────────

function buildGlyph(
  opentype: typeof import('opentype.js'),
  char: string,
  glyphData: GlyphPath,
  deform: DeformParams
): unknown | null {
  try {
    // Bake deformation into the path at export time
    const deformedPathD = deformSVGPath(
      glyphData.svgPath,
      glyphData.width,
      deform
    )

    // Convert SVG path string → opentype.js Path object
    const otPath = svgPathToOpentypePath(opentype, deformedPathD)

    const isLetter = /^[a-z]$/.test(char)
    return new opentype.Glyph({
      name: char,
      unicodes: isLetter
        ? [char.codePointAt(0)!, char.toUpperCase().codePointAt(0)!]
        : [char.codePointAt(0)!],
      advanceWidth: Math.round(glyphData.width * GLYPH_TO_TTF),
      path: otPath,
    })
  } catch (err) {
    console.error(`[fontExport] Failed to build glyph for "${char}":`, err)
    return null
  }
}

// ─── SVG path → opentype.js Path ────────────────────────────────────────────
// Parses SVG path command string and maps to opentype.js path commands.
// SVG and TTF use the same bezier math but different coordinate systems:
// SVG: y increases downward, coordinates in 0–TARGET_HEIGHT units.
// TTF: y increases upward, coordinates in UPM units (0–1000).
// Bottom of glyph (SVG y=TARGET_HEIGHT) maps to TTF baseline (y=0).

function svgPathToOpentypePath(
  opentype: typeof import('opentype.js'),
  pathD: string
): import('opentype.js').Path {
  const path = new opentype.Path()

  // Parse SVG commands — handles absolute M L C Q Z and relative m l c q z
  const re = /([MmLlCcQqZz])([^MmLlCcQqZz]*)/g
  let match

  // Glyph paths are in 0–TARGET_HEIGHT units, y=0 at top, y=TARGET_HEIGHT at baseline.
  // TTF: y=0 at baseline, y increases upward, coordinates in UPM units.
  const scaleX = (x: number) => x * GLYPH_TO_TTF
  const scaleY = (y: number) => (TARGET_HEIGHT - y) * GLYPH_TO_TTF

  // Track current point for relative commands and Q→C conversion
  let cx = 0, cy = 0

  while ((match = re.exec(pathD)) !== null) {
    const cmd = match[1]
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number)

    switch (cmd) {
      case 'M':
        path.moveTo(scaleX(args[0]), scaleY(args[1]))
        cx = args[0]; cy = args[1]
        break
      case 'm':
        cx += args[0]; cy += args[1]
        path.moveTo(scaleX(cx), scaleY(cy))
        break
      case 'L':
        path.lineTo(scaleX(args[0]), scaleY(args[1]))
        cx = args[0]; cy = args[1]
        break
      case 'l':
        cx += args[0]; cy += args[1]
        path.lineTo(scaleX(cx), scaleY(cy))
        break
      case 'C':
        // Cubic bezier: C x1 y1 x2 y2 x y
        path.curveTo(
          scaleX(args[0]), scaleY(args[1]),
          scaleX(args[2]), scaleY(args[3]),
          scaleX(args[4]), scaleY(args[5])
        )
        cx = args[4]; cy = args[5]
        break
      case 'c': {
        // Relative cubic
        const ax = cx + args[0], ay = cy + args[1]
        const bx = cx + args[2], by = cy + args[3]
        cx += args[4]; cy += args[5]
        path.curveTo(scaleX(ax), scaleY(ay), scaleX(bx), scaleY(by), scaleX(cx), scaleY(cy))
        break
      }
      case 'Q': {
        // Quadratic bezier → cubic: Q qx qy x y
        // Cubic cp1 = current + 2/3*(qp - current), cp2 = end + 2/3*(qp - end)
        const qx = args[0], qy = args[1], ex = args[2], ey = args[3]
        const cp1x = cx + (2/3) * (qx - cx)
        const cp1y = cy + (2/3) * (qy - cy)
        const cp2x = ex + (2/3) * (qx - ex)
        const cp2y = ey + (2/3) * (qy - ey)
        path.curveTo(scaleX(cp1x), scaleY(cp1y), scaleX(cp2x), scaleY(cp2y), scaleX(ex), scaleY(ey))
        cx = ex; cy = ey
        break
      }
      case 'q': {
        // Relative quadratic
        const qx = cx + args[0], qy = cy + args[1]
        const ex = cx + args[2], ey = cy + args[3]
        const cp1x = cx + (2/3) * (qx - cx)
        const cp1y = cy + (2/3) * (qy - cy)
        const cp2x = ex + (2/3) * (qx - ex)
        const cp2y = ey + (2/3) * (qy - ey)
        path.curveTo(scaleX(cp1x), scaleY(cp1y), scaleX(cp2x), scaleY(cp2y), scaleX(ex), scaleY(ey))
        cx = ex; cy = ey
        break
      }
      case 'Z':
      case 'z':
        path.close()
        break
    }
  }

  return path
}

// ─── Geometric punctuation glyphs ────────────────────────────────────────────
// Simple filled shapes — consistent with any handwriting style.
// All coordinates in TTF units (y=0 baseline, y increases upward).

function buildPunctuationGlyphs(
  opentype: typeof import('opentype.js'),
  ascender: number
): unknown[] {
  const xh = Math.round(ascender * 0.69)  // x-height ≈ 55% UPM

  // ── Period (.) ──
  const periodPath = new opentype.Path()
  periodPath.moveTo(110, 20); periodPath.lineTo(190, 20)
  periodPath.lineTo(190, 100); periodPath.lineTo(110, 100); periodPath.close()
  const period = new opentype.Glyph({ name: 'period', unicode: 46, advanceWidth: 300, path: periodPath })

  // ── Comma (,) — dot + descending tail ──
  const commaPath = new opentype.Path()
  commaPath.moveTo(110, 110); commaPath.lineTo(190, 110)
  commaPath.lineTo(190, 30); commaPath.lineTo(110, 30); commaPath.close()
  // tail curves down-left below baseline
  commaPath.moveTo(150, 30)
  commaPath.curveTo(150, -10, 120, -40, 105, -65)
  commaPath.curveTo(95, -80, 115, -90, 130, -70)
  commaPath.curveTo(150, -45, 160, -5, 150, 30); commaPath.close()
  const comma = new opentype.Glyph({ name: 'comma', unicode: 44, advanceWidth: 300, path: commaPath })

  // ── Hyphen (-) ──
  const hyphenPath = new opentype.Path()
  const hY = Math.round(xh * 0.5)
  hyphenPath.moveTo(60, hY - 25); hyphenPath.lineTo(440, hY - 25)
  hyphenPath.lineTo(440, hY + 25); hyphenPath.lineTo(60, hY + 25); hyphenPath.close()
  const hyphen = new opentype.Glyph({ name: 'hyphen', unicode: 45, advanceWidth: 500, path: hyphenPath })

  // ── Apostrophe (') ──
  const apostPath = new opentype.Path()
  const aBot = Math.round(ascender * 0.78)
  const aTop = Math.round(ascender * 0.93)
  apostPath.moveTo(120, aBot); apostPath.lineTo(180, aBot)
  apostPath.lineTo(180, aTop); apostPath.lineTo(120, aTop); apostPath.close()
  const apostrophe = new opentype.Glyph({ name: 'quotesingle', unicode: 39, advanceWidth: 300, path: apostPath })

  // ── Exclamation (!) ──
  const exclPath = new opentype.Path()
  // bar: tall rectangle from x-height down to just above dot
  exclPath.moveTo(110, 140); exclPath.lineTo(190, 140)
  exclPath.lineTo(190, ascender); exclPath.lineTo(110, ascender); exclPath.close()
  // dot
  exclPath.moveTo(110, 20); exclPath.lineTo(190, 20)
  exclPath.lineTo(190, 100); exclPath.lineTo(110, 100); exclPath.close()
  const excl = new opentype.Glyph({ name: 'exclam', unicode: 33, advanceWidth: 300, path: exclPath })

  // ── Question mark (?) ──
  const questPath = new opentype.Path()
  // dot at baseline
  questPath.moveTo(160, 20); questPath.lineTo(240, 20)
  questPath.lineTo(240, 100); questPath.lineTo(160, 100); questPath.close()
  // stem + curve (simplified as straight lines for geometric feel)
  const qTop = ascender
  const qMid = Math.round(ascender * 0.55)
  questPath.moveTo(160, 140); questPath.lineTo(240, 140)
  questPath.lineTo(240, qMid)
  questPath.curveTo(240, qMid + 80, 360, qMid + 80, 360, Math.round(ascender * 0.75))
  questPath.curveTo(360, qTop, 200, qTop, 200, Math.round(ascender * 0.75))
  questPath.curveTo(200, Math.round(ascender * 0.6), 160, Math.round(ascender * 0.6), 160, qMid)
  questPath.close()
  const quest = new opentype.Glyph({ name: 'question', unicode: 63, advanceWidth: 500, path: questPath })

  return [period, comma, hyphen, apostrophe, excl, quest]
}

// ─── .notdef glyph ───────────────────────────────────────────────────────────
// Required by OpenType spec as glyph index 0. Shown for missing characters.

function buildNotdefGlyph(
  opentype: typeof import('opentype.js'),
  ascender: number,
  descender: number
): unknown {
  const path = new opentype.Path()
  const w = 500
  const pad = 40
  path.moveTo(pad, descender + pad)
  path.lineTo(w - pad, descender + pad)
  path.lineTo(w - pad, ascender - pad)
  path.lineTo(pad, ascender - pad)
  path.close()

  return new opentype.Glyph({
    name: '.notdef',
    advanceWidth: w,
    path,
  })
}

// ─── PNG export ───────────────────────────────────────────────────────────────
// Captures the live canvas as a PNG with alpha channel.

export function exportCanvasPNG(
  canvas: HTMLCanvasElement,
  filename: string = 'Handtype-001-preview.png'
): void {
  canvas.toBlob(
    (blob) => {
      if (!blob) return
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
    },
    'image/png'
  )
}
