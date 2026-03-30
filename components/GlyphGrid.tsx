'use client'

import { useRef } from 'react'
import type { GlyphPath } from '@/types'
import styles from './GlyphGrid.module.css'

interface GlyphGridProps {
  glyphPaths: Map<string, GlyphPath>
  selectedChar: string | null
  onSelect: (char: string) => void
  onPatchGlyph: (char: string, file: File) => void
}

const ALL_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')

export default function GlyphGrid({ glyphPaths, selectedChar, onSelect, onPatchGlyph }: GlyphGridProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pendingCharRef = useRef<string | null>(null)

  const openPicker = (char: string) => {
    pendingCharRef.current = char
    fileInputRef.current?.click()
  }

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    const char = pendingCharRef.current
    if (file && char) onPatchGlyph(char, file)
    // reset so the same file can be picked again for a different char
    e.target.value = ''
    pendingCharRef.current = null
  }

  return (
    <div className={styles.root}>
      {/* Hidden file input shared by all cells */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handleFile}
      />

      <div className={styles.head}>
        <span className={styles.label}>Glyph set — a–z 0–9</span>
        <span className={styles.count}>
          {glyphPaths.size} / {ALL_CHARS.length}
        </span>
      </div>

      <div className={styles.grid}>
        {ALL_CHARS.map((char) => {
          const glyph = glyphPaths.get(char)
          const isSelected = selectedChar === char
          const isSynthesized = glyph?.synthesized

          return (
            <button
              key={char}
              className={[
                styles.cell,
                glyph ? styles.detected : styles.missing,
                isSynthesized ? styles.synthesized : '',
                isSelected ? styles.selected : '',
              ].join(' ')}
              onClick={() => openPicker(char)}
              title={
                glyph
                  ? isSynthesized
                    ? `Synthesized from "${glyph.sourceChar}" — click to replace`
                    : 'Click to replace'
                  : 'Missing — click to upload'
              }
            >
              <span className={styles.char}>{char}</span>
              {glyph ? (
                <span className={styles.badge}>
                  {isSynthesized ? 'syn' : 'ok'}
                </span>
              ) : (
                <span className={styles.uploadHint}>+</span>
              )}
            </button>
          )
        })}
      </div>

      <div className={styles.legend}>
        <div className={styles.legendItem}>
          <span className={`${styles.legendDot} ${styles.detected}`} />
          <span>Detected</span>
        </div>
        <div className={styles.legendItem}>
          <span className={`${styles.legendDot} ${styles.synthesized}`} />
          <span>Synthesized</span>
        </div>
        <div className={styles.legendItem}>
          <span className={`${styles.legendDot} ${styles.missing}`} />
          <span>Missing — click to upload</span>
        </div>
      </div>
    </div>
  )
}
