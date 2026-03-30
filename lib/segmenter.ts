// ─────────────────────────────────────────────────────────────────────────────
// lib/segmenter.ts — Browser-side connected component analysis
//
// Replaces Gemini bounding-box detection with pixel-accurate CCA:
//
//   1. Binarize the source image (threshold)
//   2. Label connected dark-pixel regions (BFS)
//   3. Filter blobs by size / aspect ratio (remove noise, borders, small text)
//   4. Sort into reading order (top→bottom, left→right within each row)
//   5. Draw numbered red bounding boxes on a copy of the image
//   6. Return: normalized blob coords + annotated PNG blob
//
// The annotated image goes to Gemini, which only needs to say
// "box 1 is 'a', box 2 is 'b'..." — a pure classification task it's good at.
// ─────────────────────────────────────────────────────────────────────────────

import type { ComponentBlob } from '@/types'

// ─── Internal pixel-space blob ────────────────────────────────────────────────

interface PixelBlob {
  minX: number
  minY: number
  maxX: number
  maxY: number
  area: number
}

// ─── Otsu's threshold ─────────────────────────────────────────────────────────
// Finds the luma split point that maximises between-class variance.
// Works regardless of paper tone, ink density, or scan exposure.

export function otsuThreshold(data: Uint8ClampedArray): number {
  const hist = new Float64Array(256)
  const total = data.length / 4
  for (let i = 0; i < data.length; i += 4) {
    const luma = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114)
    hist[luma]++
  }
  const totalMean = hist.reduce((s, c, v) => s + c * v, 0) / total
  let w0 = 0, sum0 = 0, bestVar = 0, best = 128
  for (let t = 0; t < 256; t++) {
    w0 += hist[t] / total
    sum0 += t * hist[t] / total
    const w1 = 1 - w0
    if (w0 === 0 || w1 === 0) continue
    const mu0 = sum0 / w0
    const mu1 = (totalMean - sum0) / w1
    const v = w0 * w1 * (mu0 - mu1) ** 2
    if (v > bestVar) { bestVar = v; best = t }
  }
  return best
}

// ─── Binarize ─────────────────────────────────────────────────────────────────

function binarizeToArray(imageData: ImageData): Uint8Array {
  const { data, width, height } = imageData
  const threshold = otsuThreshold(data)
  const binary = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i++) {
    const luma = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114
    binary[i] = luma <= threshold ? 0 : 255  // 0 = ink, 255 = paper (≤ is correct Otsu convention)
  }
  return binary
}

// ─── Connected component labeling (BFS, 4-connectivity) ──────────────────────

function labelComponents(binary: Uint8Array, width: number, height: number): PixelBlob[] {
  const visited = new Uint8Array(binary.length)
  const blobs: PixelBlob[] = []

  for (let startY = 0; startY < height; startY++) {
    for (let startX = 0; startX < width; startX++) {
      const startIdx = startY * width + startX
      if (binary[startIdx] !== 0 || visited[startIdx]) continue

      // New component — BFS
      const blob: PixelBlob = { minX: startX, minY: startY, maxX: startX, maxY: startY, area: 0 }
      const queue: number[] = [startIdx]
      visited[startIdx] = 1
      let head = 0

      while (head < queue.length) {
        const idx = queue[head++]
        const x = idx % width
        const y = (idx - x) / width
        blob.area++
        if (x < blob.minX) blob.minX = x
        if (x > blob.maxX) blob.maxX = x
        if (y < blob.minY) blob.minY = y
        if (y > blob.maxY) blob.maxY = y

        if (x > 0          && !visited[idx - 1]     && binary[idx - 1]     === 0) { visited[idx - 1]     = 1; queue.push(idx - 1) }
        if (x < width - 1  && !visited[idx + 1]     && binary[idx + 1]     === 0) { visited[idx + 1]     = 1; queue.push(idx + 1) }
        if (y > 0          && !visited[idx - width] && binary[idx - width] === 0) { visited[idx - width] = 1; queue.push(idx - width) }
        if (y < height - 1 && !visited[idx + width] && binary[idx + width] === 0) { visited[idx + width] = 1; queue.push(idx + width) }
      }

      blobs.push(blob)
    }
  }

  return blobs
}

// ─── Filter ───────────────────────────────────────────────────────────────────
// Keeps blobs that look like individual glyphs.
// Size bounds are relative to the shorter image dimension — this correctly
// ignores small auxiliary text (page numbers, titles, labels) while accepting
// the main letter glyphs regardless of how large or small they are relative
// to the page.
//
// Also suppresses blobs whose bbox is fully inside a larger blob — these are
// inner contours of outlined letters (O, B, D, P, Q, R) which imagetracerjs
// captures anyway from the outer bbox.

function filterBlobs(blobs: PixelBlob[], imgW: number, imgH: number): PixelBlob[] {
  if (blobs.length === 0) return []

  const minDim = Math.min(imgW, imgH)
  const minH   = minDim * 0.04   // ≥ 4% — rejects labels/page numbers, keeps main glyphs
  const maxH   = minDim * 0.65   // ≤ 65% — rejects full-page blobs
  const minArea = minH * minH * 0.04

  const sized = blobs.filter((b) => {
    const h = b.maxY - b.minY
    const w = b.maxX - b.minX
    const aspect = w / Math.max(h, 1)
    return h >= minH && h <= maxH && b.area >= minArea && aspect >= 0.08 && aspect <= 8
  })

  // Suppress inner contours: if blob A is fully inside blob B, drop A.
  return sized.filter((a, i) =>
    !sized.some((b, j) =>
      i !== j &&
      b.minX <= a.minX && b.minY <= a.minY &&
      b.maxX >= a.maxX && b.maxY >= a.maxY
    )
  )
}

// ─── Merge nearby blobs into single glyph bboxes ─────────────────────────────
// Thin-stroke outlined letters (e.g. Dr. Stranglove) have multiple disconnected
// ink components per character (two verticals + crossbar of H, legs of A, etc).
// Merge blobs that:
//   - overlap in their Y range (they're on the same vertical band), AND
//   - are horizontally close (gap < gapThreshold × average blob height)
// Uses single-linkage clustering: keeps merging until no more pairs qualify.

function mergeNearbyBlobs(blobs: PixelBlob[]): PixelBlob[] {
  if (blobs.length === 0) return []

  const avgH = blobs.reduce((s, b) => s + (b.maxY - b.minY), 0) / blobs.length
  // Only merge blobs that are essentially touching (gap < 4% of letter height).
  // This catches stroke fragments that share an edge (outlined letters where
  // separate CCA blobs are separated by ~0–a few pixels) without merging
  // adjacent letters which are typically 10%+ of letter height apart.
  const gapThreshold = avgH * 0.04

  const merged = blobs.map((b) => ({ ...b }))
  let changed = true

  while (changed) {
    changed = false
    for (let i = 0; i < merged.length; i++) {
      for (let j = i + 1; j < merged.length; j++) {
        const a = merged[i]
        const b = merged[j]

        // Y overlap check
        const yOverlap = a.minY <= b.maxY && b.minY <= a.maxY
        if (!yOverlap) continue

        // Horizontal gap check
        const gap = Math.max(0, Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX))
        if (gap > gapThreshold) continue

        // Merge b into a
        a.minX = Math.min(a.minX, b.minX)
        a.minY = Math.min(a.minY, b.minY)
        a.maxX = Math.max(a.maxX, b.maxX)
        a.maxY = Math.max(a.maxY, b.maxY)
        a.area += b.area
        merged.splice(j, 1)
        changed = true
        break
      }
      if (changed) break
    }
  }

  return merged
}

// ─── Sort into reading order ──────────────────────────────────────────────────
// Group into rows by Y-center proximity, then sort each row left→right.

function sortReadingOrder(blobs: PixelBlob[]): PixelBlob[] {
  if (blobs.length === 0) return []
  const avgH = blobs.reduce((s, b) => s + (b.maxY - b.minY), 0) / blobs.length
  const rowTol = avgH * 0.55  // two blobs are in the same row if centers are within this

  return [...blobs].sort((a, b) => {
    const aCy = (a.minY + a.maxY) / 2
    const bCy = (b.minY + b.maxY) / 2
    return Math.abs(aCy - bCy) < rowTol
      ? a.minX - b.minX   // same row → left to right
      : aCy - bCy         // different rows → top to bottom
  })
}

// ─── Draw annotated image ─────────────────────────────────────────────────────
// Overlays numbered red boxes on a copy of the original canvas.
// Numbers match the blob IDs sent to Gemini for classification.

function drawAnnotation(original: HTMLCanvasElement, blobs: PixelBlob[]): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width  = original.width
  out.height = original.height
  const ctx = out.getContext('2d')!
  ctx.drawImage(original, 0, 0)

  const fontSize = Math.max(14, Math.round(Math.min(original.width, original.height) * 0.022))
  ctx.font = `bold ${fontSize}px sans-serif`

  blobs.forEach((b, i) => {
    const x = b.minX, y = b.minY
    const w = b.maxX - b.minX, h = b.maxY - b.minY
    const label = String(i + 1)

    // Box
    ctx.strokeStyle = '#FF0000'
    ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.12))
    ctx.strokeRect(x, y, w, h)

    // Label pill
    const tw = ctx.measureText(label).width
    const lx = x, ly = Math.max(0, y - fontSize - 4)
    ctx.fillStyle = '#FF0000'
    ctx.fillRect(lx, ly, tw + 8, fontSize + 4)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillText(label, lx + 4, ly + fontSize)
  })

  return out
}

// ─── Public entry point ───────────────────────────────────────────────────────

export async function detectComponents(file: File): Promise<{
  blobs: ComponentBlob[]
  annotatedBlob: Blob
}> {
  // Load
  const url = URL.createObjectURL(file)
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload  = () => { URL.revokeObjectURL(url); resolve(el) }
    el.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image load failed')) }
    el.src = url
  })

  const imgW = img.naturalWidth
  const imgH = img.naturalHeight

  const canvas = document.createElement('canvas')
  canvas.width = imgW
  canvas.height = imgH
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0)

  // CCA
  const imageData = ctx.getImageData(0, 0, imgW, imgH)
  const binary    = binarizeToArray(imageData)
  const raw       = labelComponents(binary, imgW, imgH)
  const filtered  = filterBlobs(raw, imgW, imgH)
  const sorted    = sortReadingOrder(filtered)

  // Normalize to 0–1
  const blobs: ComponentBlob[] = sorted.map((b, i) => ({
    id: i + 1,
    x:  b.minX / imgW,
    y:  b.minY / imgH,
    w:  (b.maxX - b.minX) / imgW,
    h:  (b.maxY - b.minY) / imgH,
  }))

  // Annotated image — cap at 1500px wide so Gemini doesn't time out
  let annotatedCanvas = drawAnnotation(canvas, sorted)
  if (imgW > 1500) {
    const scale = 1500 / imgW
    const resized = document.createElement('canvas')
    resized.width  = 1500
    resized.height = Math.round(imgH * scale)
    resized.getContext('2d')!.drawImage(annotatedCanvas, 0, 0, resized.width, resized.height)
    annotatedCanvas = resized
  }

  const annotatedBlob = await new Promise<Blob>((resolve, reject) =>
    annotatedCanvas.toBlob(b => b ? resolve(b) : reject(new Error('toBlob failed')), 'image/png')
  )

  return { blobs, annotatedBlob }
}
