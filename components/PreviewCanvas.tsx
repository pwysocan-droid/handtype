'use client'

// ─────────────────────────────────────────────────────────────────────────────
// components/PreviewCanvas.tsx
//
// Canvas-based live preview. Draws glyph paths with wobble + shake applied
// per character. Re-renders on every deform param change via useEffect.
//
// Uses Path2D to convert SVG paths → canvas draw calls.
// Each character is drawn in its own save/restore context so transforms
// don't bleed between glyphs.
// ─────────────────────────────────────────────────────────────────────────────

import { useRef, useEffect, useCallback, forwardRef, useImperativeHandle, useLayoutEffect } from 'react'
import type { GlyphPath, DeformParams, FontMetrics } from '@/types'
import { getCanvasCharTransform, trackingToEm, deformSVGPath } from '@/lib/deform'

interface PreviewCanvasProps {
  text: string
  glyphPaths: Map<string, GlyphPath>
  metrics: FontMetrics | null
  deform: DeformParams
  fontSize?: number
  className?: string
}

export interface PreviewCanvasHandle {
  getCanvas: () => HTMLCanvasElement | null
}

const CANVAS_HEIGHT = 220
const BASELINE_Y = 160   // y position of baseline within canvas
const FALLBACK_GLYPH_W = 40

const PreviewCanvas = forwardRef<PreviewCanvasHandle, PreviewCanvasProps>(
  ({ text, glyphPaths, metrics: _metrics, deform, fontSize = 64, className }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement>(null)
    // Stable ref so the ResizeObserver always calls the latest render
    // without needing render in its dependency array (which would reset
    // canvas.width on every slider move).
    const renderRef = useRef<() => void>(() => {})

    useImperativeHandle(ref, () => ({
      getCanvas: () => canvasRef.current,
    }))

    const render = useCallback(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      // Clear in CSS pixels (canvas.offsetWidth, not canvas.width which is physical px)
      ctx.clearRect(0, 0, canvas.offsetWidth, CANVAS_HEIGHT)

      if (glyphPaths.size === 0) {
        // Draw placeholder text while no glyphs are loaded
        ctx.fillStyle = 'rgba(10,10,8,0.15)'
        ctx.font = `${fontSize}px 'Barlow Condensed', monospace`
        ctx.fillText('Upload a sample to begin', 24, BASELINE_Y)
        return
      }

      const scale = fontSize / 100  // normalize glyph paths to font size
      const trackingPx = trackingToEm(deform.tracking) * fontSize
      const chars = text.split('')

      // First pass: measure total width for centering
      let totalWidth = 0
      chars.forEach((char) => {
        if (char === ' ') { totalWidth += fontSize * 0.3; return }
        const glyph = glyphPaths.get(char.toLowerCase())
        totalWidth += ((glyph?.width ?? FALLBACK_GLYPH_W) * scale) + trackingPx
      })

      // offsetWidth is CSS pixels — matches the scaled drawing coordinate space
      let x = Math.max(24, (canvas.offsetWidth - totalWidth) / 2)

      // Second pass: draw each character
      chars.forEach((char, charIndex) => {
        if (char === ' ') {
          x += fontSize * 0.3 + trackingPx
          return
        }

        const glyphData = glyphPaths.get(char.toLowerCase())
        if (!glyphData) {
          x += FALLBACK_GLYPH_W * scale + trackingPx
          return
        }

        const glyphW = glyphData.width * scale
        const transform = getCanvasCharTransform(charIndex, fontSize, deform)

        ctx.save()

        // Apply per-character shake + wobble transform.
        // Translate so the BOTTOM of the glyph sits on BASELINE_Y (body above it).
        const cx = x + glyphW / 2
        const glyphH = glyphData.height * scale
        ctx.translate(cx + transform.translateX, BASELINE_Y + transform.translateY - glyphH)
        ctx.rotate((transform.rotate * Math.PI) / 180)
        ctx.translate(-glyphW / 2, 0)
        ctx.scale(scale, scale)

        // Build Path2D from SVG path string.
        // evenodd fill rule: correctly renders outlined/hollow letterforms where
        // imagetracerjs generates separate paths for each edge of a thin stroke —
        // overlapping regions alternate filled/unfilled instead of cancelling out.
        try {
          const wobblyPath = deformSVGPath(glyphData.svgPath, glyphData.width, deform, charIndex)
          const path2d = new Path2D(wobblyPath)
          ctx.fillStyle = '#0A0A08'
          ctx.fill(path2d, 'evenodd')
        } catch {
          ctx.fillStyle = 'rgba(10,10,8,0.2)'
          ctx.fillRect(0, -glyphData.height, glyphData.width, glyphData.height)
        }

        ctx.restore()

        x += glyphW + trackingPx
      })
    }, [text, glyphPaths, deform, fontSize])

    // Keep renderRef current so ResizeObserver always uses the latest render
    useLayoutEffect(() => {
      renderRef.current = render
    })

    // Re-render whenever deps change
    useEffect(() => {
      render()
    }, [render])

    // Resize canvas to fill container — runs once, uses renderRef to avoid
    // disconnecting/reconnecting the observer on every slider change
    useEffect(() => {
      const canvas = canvasRef.current
      if (!canvas) return
      const observer = new ResizeObserver(() => {
        canvas.width = canvas.offsetWidth * window.devicePixelRatio
        canvas.height = CANVAS_HEIGHT * window.devicePixelRatio
        const ctx = canvas.getContext('2d')
        if (ctx) ctx.scale(window.devicePixelRatio, window.devicePixelRatio)
        renderRef.current()
      })
      observer.observe(canvas)
      return () => observer.disconnect()
    }, []) // no render dep — renderRef is always up to date

    return (
      <canvas
        ref={canvasRef}
        className={className}
        style={{
          width: '100%',
          height: CANVAS_HEIGHT,
          display: 'block',
        }}
      />
    )
  }
)

PreviewCanvas.displayName = 'PreviewCanvas'
export default PreviewCanvas
