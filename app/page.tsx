'use client'

import { useState, useRef, useCallback } from 'react'
import type { AppState, FontMetrics } from '@/types'
import { DEFAULT_DEFORM } from '@/types'
import { segmentImage, synthesizeMissingGlyphs, generateGlyphImage } from '@/lib/gemini'
import { traceGlyphs } from '@/lib/tracer'
import { exportTTF, exportCanvasPNG } from '@/lib/fontExport'
import Upload from '@/components/Upload'
import GlyphGrid from '@/components/GlyphGrid'
import Controls from '@/components/Controls'
import PreviewCanvas, { type PreviewCanvasHandle } from '@/components/PreviewCanvas'
import styles from './page.module.css'

const INITIAL_STATE: AppState = {
  step: 'upload',
  sourceImage: null,
  detectedGlyphs: [],
  glyphPaths: new Map(),
  fontMetrics: null,
  deform: DEFAULT_DEFORM,
  previewText: 'handtype.',
  isProcessing: false,
  error: null,
}

const STEPS = ['upload', 'segment', 'preview', 'export'] as const

export default function Home() {
  const [state, setState] = useState<AppState>(INITIAL_STATE)
  const [selectedChar, setSelectedChar] = useState<string | null>(null)
  const [fontSize, setFontSize] = useState(42)
  const [fontName, setFontName] = useState('Handtype-001')
  const canvasRef = useRef<PreviewCanvasHandle>(null)

  const update = (patch: Partial<AppState>) =>
    setState((s) => ({ ...s, ...patch }))

  // ─── Upload + Gemini pipeline ───────────────────────────────────────────────

  const handleUpload = useCallback(async (file: File) => {
    update({ sourceImage: file, isProcessing: true, error: null, step: 'segment' })

    try {
      // STUB: this calls the Gemini stub — wire up real key to activate
      const { detected, metrics, missingGlyphs } = await segmentImage(file)

      // Crop + vectorize each detected glyph using imagetracerjs
      // Hard-filter: only trace valid a-z / 0-9 characters
      const validDetected = detected.filter((d) => /^[a-z0-9]$/.test(d.char))
      const glyphPaths = await traceGlyphs(file, validDetected)

      // STUB: Gemini synthesizes missing glyphs from detected set
      if (missingGlyphs.length > 0) {
        const pathStrings = new Map<string, string>()
        for (const [char, glyph] of glyphPaths) pathStrings.set(char, glyph.svgPath)

        const { synthesized } = await synthesizeMissingGlyphs(
          pathStrings,
          missingGlyphs,
          metrics.styleNotes
        )

        for (const s of synthesized) {
          const sourceGlyph = glyphPaths.get(s.sourceChar)
          glyphPaths.set(s.char, {
            char: s.char,
            svgPath: s.svgPath,
            width:  sourceGlyph?.width  ?? 80,
            height: sourceGlyph?.height ?? 90,
            synthesized: true,
            sourceChar: s.sourceChar,
          })
        }
      }

      update({
        detectedGlyphs: detected,
        glyphPaths,
        fontMetrics: metrics,
        isProcessing: false,
        step: 'preview',
      })
    } catch (err) {
      update({
        isProcessing: false,
        error: err instanceof Error ? err.message : 'Processing failed',
        step: 'upload',
      })
    }
  }, [])

  // ─── Patch a single glyph from a new image ─────────────────────────────────
  // Treats the uploaded image as a single-character crop (full-image bbox).
  // The traced result replaces whatever was there before (detected, synthesized, or missing).

  const handlePatchGlyph = useCallback(async (char: string, file: File) => {
    update({ isProcessing: true, error: null })
    try {
      const patched = await traceGlyphs(file, [{
        char,
        bbox: { x: 0, y: 0, w: 1, h: 1 },
        confidence: 1,
      }])
      const result = patched.get(char)
      if (result) {
        const next = new Map(state.glyphPaths)
        next.set(char, { ...result, synthesized: false })
        update({ glyphPaths: next })
      }
    } catch (err) {
      update({ error: err instanceof Error ? err.message : 'Patch failed' })
    } finally {
      update({ isProcessing: false })
    }
  }, [state.glyphPaths])

  // ─── Generate missing glyphs via Gemini image generation ───────────────────

  const handleGenerateMissing = useCallback(async () => {
    if (!state.fontMetrics) return
    const ALL_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')
    const missing = ALL_CHARS.filter((c) => !state.glyphPaths.has(c))
    if (missing.length === 0) return

    update({ isProcessing: true, error: null })

    // Build reference map from non-synthesized detected glyphs
    const refPaths = new Map<string, { svgPath: string; width: number; height: number }>()
    for (const [char, glyph] of state.glyphPaths) {
      if (!glyph.synthesized) refPaths.set(char, glyph)
    }

    const next = new Map(state.glyphPaths)
    let failed = 0

    for (const char of missing) {
      try {
        const imageFile = await generateGlyphImage(char, refPaths, state.fontMetrics.styleNotes)
        const patched = await traceGlyphs(imageFile, [{
          char,
          bbox: { x: 0, y: 0, w: 1, h: 1 },
          confidence: 1,
        }])
        const result = patched.get(char)
        if (result) {
          next.set(char, { ...result, synthesized: true, sourceChar: undefined })
        }
      } catch {
        failed++
      }
    }

    update({ glyphPaths: next, isProcessing: false })
    if (failed > 0) update({ error: `${failed} glyph(s) could not be generated` })
  }, [state.glyphPaths, state.fontMetrics])

  // ─── Export handlers ────────────────────────────────────────────────────────

  const handleExportTTF = async () => {
    if (!state.fontMetrics) return
    update({ isProcessing: true })
    try {
      await exportTTF(state.glyphPaths, state.fontMetrics, state.deform, fontName || 'Handtype-001')
    } finally {
      update({ isProcessing: false })
    }
  }

  const handleExportPNG = () => {
    const canvas = canvasRef.current?.getCanvas()
    if (!canvas) return
    exportCanvasPNG(canvas)
  }

  // ─── Render ─────────────────────────────────────────────────────────────────

  const stepIndex = STEPS.indexOf(state.step)
  const metrics = state.fontMetrics

  return (
    <div className={styles.app}>

      {/* HEADER */}
      <header className={styles.header}>
        <div className={styles.headerTitle}>
          <span className={styles.toolLabel}>Tool — 001</span>
          <h1 className={styles.appName}>Handtype<span className={styles.acc}>.</span></h1>
        </div>
        <div className={styles.headerMeta}>
          <div className={styles.metaRow}>
            <span className={styles.metaKey}>Model</span>
            <span className={styles.metaVal}>Gemini 2.5 Flash</span>
          </div>
          <div className={styles.metaRow}>
            <span className={styles.metaKey}>Glyphs</span>
            <span className={styles.metaVal}>{state.glyphPaths.size} / 36</span>
          </div>
          <div className={styles.metaRow}>
            <span className={styles.metaKey}>UPM</span>
            <span className={styles.metaVal}>1000</span>
          </div>
        </div>
        <div className={styles.headerStatus}>
          <span className={`${styles.statusDot} ${state.isProcessing ? styles.active : ''}`} />
          <span className={styles.statusText}>
            {state.isProcessing ? 'Processing' : state.error ? 'Error' : 'Ready'}
          </span>
        </div>
      </header>

      {/* STEP BAR */}
      <nav className={styles.stepBar}>
        {STEPS.map((step, i) => (
          <button
            key={step}
            className={[
              styles.step,
              i === stepIndex ? styles.stepActive : '',
              i < stepIndex ? styles.stepDone : '',
            ].join(' ')}
            onClick={() => i <= stepIndex && update({ step })}
          >
            <span className={styles.stepNum}>0{i + 1}</span>
            <span className={styles.stepLabel}>{step}</span>
          </button>
        ))}
      </nav>

      {/* ERROR BANNER */}
      {state.error && (
        <div className={styles.errorBanner}>
          <span className={styles.errorLabel}>Error</span>
          <span>{state.error}</span>
          <button onClick={() => update({ error: null })}>Dismiss</button>
        </div>
      )}

      {/* MAIN */}
      <main className={styles.main}>

        {/* SIDEBAR */}
        <aside className={styles.sidebar}>
          {state.step === 'upload' ? (
            <Upload onUpload={handleUpload} isProcessing={state.isProcessing} />
          ) : (
            <GlyphGrid
              glyphPaths={state.glyphPaths}
              selectedChar={selectedChar}
              onSelect={setSelectedChar}
              onPatchGlyph={handlePatchGlyph}
            />
          )}
        </aside>

        {/* CONTENT */}
        <section className={styles.content}>

          {/* PREVIEW HEADER */}
          <div className={styles.secHead}>
            <span className={styles.secLabel}>Live Preview</span>
            <div className={styles.previewControls}>
              <span className={styles.secLabel}>Size</span>
              <input
                type="range" min={24} max={80} value={fontSize}
                className={styles.sizeSlider}
                style={{ '--pct': `${((fontSize - 24) / 56) * 100}%` } as React.CSSProperties}
                suppressHydrationWarning
                onChange={(e) => setFontSize(Number(e.target.value))}
              />
              <span className={styles.secLabel}>{fontSize}px</span>
            </div>
          </div>

          {/* CANVAS */}
          <div className={styles.canvasWrap}>
            <svg className={styles.canvasGrid} viewBox="0 0 500 220" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
                  <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#0A0A08" strokeWidth="0.5"/>
                </pattern>
              </defs>
              <rect width="500" height="220" fill="url(#grid)"/>
            </svg>
            <div className={styles.baselineMarker}>
              <span className={styles.baselineLabel}>Baseline</span>
            </div>
            <PreviewCanvas
              ref={canvasRef}
              text={state.previewText}
              glyphPaths={state.glyphPaths}
              metrics={state.fontMetrics}
              deform={state.deform}
              fontSize={fontSize}
            />
          </div>

          {/* PREVIEW TEXT EDIT */}
          <div className={styles.textEditRow}>
            <span className={styles.secLabel}>Preview text</span>
            <input
              type="text"
              value={state.previewText}
              className={styles.textInput}
              onChange={(e) => update({ previewText: e.target.value })}
              placeholder="type something..."
            />
          </div>

          {/* CONTROLS */}
          <Controls
            deform={state.deform}
            onChange={(deform) => update({ deform })}
          />

          {/* METRICS */}
          {metrics && (
            <div className={styles.metricsBar}>
              <div className={styles.metric}>
                <span className={styles.metricKey}>x-height</span>
                <span className={styles.metricVal}>{metrics.xHeight.toFixed(2)}</span>
              </div>
              <div className={styles.metric}>
                <span className={styles.metricKey}>Cap height</span>
                <span className={styles.metricVal}>{metrics.capHeight.toFixed(2)}</span>
              </div>
              <div className={styles.metric}>
                <span className={styles.metricKey}>Slant</span>
                <span className={`${styles.metricVal} ${styles.acc}`}>
                  {metrics.slant > 0 ? '+' : ''}{metrics.slant.toFixed(1)}°
                </span>
              </div>
              <div className={styles.metric}>
                <span className={styles.metricKey}>Stroke wt</span>
                <span className={styles.metricVal}>{metrics.strokeWeight}</span>
              </div>
              <div className={styles.metric}>
                <span className={styles.metricKey}>Glyphs</span>
                <span className={styles.metricVal}>{state.glyphPaths.size} / 36</span>
              </div>
            </div>
          )}

          {/* EXPORT BAR */}
          <div className={styles.exportBar}>
            <button
              className={`${styles.btn} ${styles.btnAcc}`}
              onClick={handleExportTTF}
              disabled={state.glyphPaths.size === 0 || state.isProcessing}
            >
              ↓ Export TTF
            </button>
            <button
              className={`${styles.btn} ${styles.btnPrimary}`}
              onClick={handleExportPNG}
              disabled={state.glyphPaths.size === 0}
            >
              ↓ Export PNG
            </button>
            <button
              className={styles.btn}
              onClick={handleGenerateMissing}
              disabled={state.glyphPaths.size === 0 || state.isProcessing || !state.fontMetrics}
              title="Use Gemini to draw missing glyphs in the same style"
            >
              ✦ Generate missing
            </button>
            <input
              className={styles.fontNameInput}
              value={fontName}
              onChange={(e) => setFontName(e.target.value)}
              placeholder="Handtype-001"
              spellCheck={false}
            />
          </div>

        </section>
      </main>
    </div>
  )
}

