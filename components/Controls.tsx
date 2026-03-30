'use client'

import type { DeformParams } from '@/types'
import { DEFAULT_DEFORM } from '@/types'
import styles from './Controls.module.css'

interface ControlsProps {
  deform: DeformParams
  onChange: (deform: DeformParams) => void
}

interface SliderDef {
  key: keyof DeformParams
  label: string
  min: number
  max: number
  description: string
}

const SLIDERS: SliderDef[] = [
  { key: 'wobbleAmt',   label: 'Wobble amt',  min: 0, max: 100, description: 'Sine displacement on control points' },
  { key: 'wobbleFreq',  label: 'Wobble freq', min: 0, max: 100, description: 'Oscillation cycles per glyph' },
  { key: 'shakeAmt',    label: 'Shake amt',   min: 0, max: 100, description: 'Per-char random offset + rotation' },
  { key: 'strokeWeight',label: 'Stroke wt',   min: 0, max: 100, description: 'Glyph outline expansion' },
  { key: 'tracking',    label: 'Tracking',    min: 0, max: 100, description: 'Letter spacing — 50 = neutral' },
]

export default function Controls({ deform, onChange }: ControlsProps) {
  const update = (key: keyof DeformParams, value: number) => {
    onChange({ ...deform, [key]: value })
  }

  const reset = () => onChange({ ...DEFAULT_DEFORM })

  const rollSeed = () => {
    onChange({ ...deform, shakeSeed: Math.floor(Math.random() * 1000) })
  }

  return (
    <div className={styles.root}>
      <div className={styles.head}>
        <span className={styles.label}>Deformation — Controls</span>
        <button className={styles.resetBtn} onClick={reset}>Reset</button>
      </div>

      {/* Variation row — dice button replaces the seed slider */}
      <div className={styles.row}>
        <span className={styles.sliderLabel}>Variation</span>
        <div className={styles.seedRow}>
          <button className={styles.diceBtn} onClick={rollSeed} title="Randomise layout variation">
            &#9654;
          </button>
          <span className={styles.seedVal}>{deform.shakeSeed}</span>
        </div>
      </div>

      {SLIDERS.map((s) => {
        const val = deform[s.key] as number
        const pct = ((val - s.min) / (s.max - s.min)) * 100

        return (
          <div key={s.key} className={styles.row} title={s.description}>
            <span className={styles.sliderLabel}>{s.label}</span>
            <div className={styles.sliderWrap}>
              <input
                type="range"
                min={s.min}
                max={s.max}
                value={val}
                className={styles.slider}
                style={{ '--pct': `${pct}%` } as React.CSSProperties}
                onChange={(e) => update(s.key, Number(e.target.value))}
              />
            </div>
            <span className={styles.val}>{val}</span>
          </div>
        )
      })}
    </div>
  )
}
