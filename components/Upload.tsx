'use client'

import { useCallback, useState, useRef } from 'react'
import styles from './Upload.module.css'

interface UploadProps {
  onUpload: (file: File) => void
  isProcessing: boolean
}

export default function Upload({ onUpload, isProcessing }: UploadProps) {
  const [isDragging, setIsDragging] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const handleFile = useCallback((file: File) => {
    if (!file.type.startsWith('image/')) return
    const url = URL.createObjectURL(file)
    setPreview(url)
    onUpload(file)
  }, [onUpload])

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) handleFile(file)
  }, [handleFile])

  const onDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true) }
  const onDragLeave = () => setIsDragging(false)
  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) handleFile(file)
  }

  return (
    <div className={styles.root}>
      <div className={styles.secHead}>
        <span className={styles.secLabel}>Source — Handwriting sample</span>
      </div>

      <div
        className={`${styles.dropzone} ${isDragging ? styles.dragging : ''} ${preview ? styles.hasPreview : ''}`}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onClick={() => inputRef.current?.click()}
      >
        {preview ? (
          <img src={preview} alt="Uploaded sample" className={styles.preview} />
        ) : (
          <div className={styles.instructions}>
            <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1">
              <rect x="4" y="6" width="24" height="20" rx="2"/>
              <path d="M16 12v8M12 16l4-4 4 4"/>
            </svg>
            <span className={styles.instructionPrimary}>Drop handwriting sheet here</span>
            <span className={styles.instructionSub}>or click to browse</span>
            <div className={styles.specs}>
              <span>JPG / PNG / HEIC / WEBP</span>
              <span>—</span>
              <span>High contrast recommended</span>
            </div>
          </div>
        )}

        {isProcessing && (
          <div className={styles.processing}>
            <span className={styles.processingDot} />
            <span>Processing with Gemini Vision</span>
          </div>
        )}
      </div>

      <div className={styles.guidelines}>
        <div className={styles.guideHead}>
          <span className={styles.secLabel}>Guidelines — Sample preparation</span>
        </div>
        <div className={styles.guideGrid}>
          <div className={styles.guideItem}>
            <span className={styles.guideNum}>01</span>
            <span>Write on white paper with black pen or marker</span>
          </div>
          <div className={styles.guideItem}>
            <span className={styles.guideNum}>02</span>
            <span>Leave space between each character</span>
          </div>
          <div className={styles.guideItem}>
            <span className={styles.guideNum}>03</span>
            <span>Partial alphabets accepted — missing glyphs are synthesized</span>
          </div>
          <div className={styles.guideItem}>
            <span className={styles.guideNum}>04</span>
            <span>Include lowercase a–z and/or digits 0–9</span>
          </div>
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        onChange={onChange}
        style={{ display: 'none' }}
      />
    </div>
  )
}
