import type { UiStylePaletteHint } from '../../../shared/ui-design'
import { rgbToHex, rgbToHsl } from '../../../shared/ui-style-contrast'

interface ColorBucket {
  rSum: number
  gSum: number
  bSum: number
  count: number
  edgeCount: number
}

interface MergedCluster {
  r: number
  g: number
  b: number
  count: number
  edgeCount: number
  saturation: number
  lightness: number
}

export interface SampledScreenshotPalette {
  width: number
  height: number
  paletteHints: UiStylePaletteHint[]
  likelyDark: boolean
}

function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('无法解码截图图片，请确认文件未损坏'))
    img.src = url
  })
}

function colorDistanceSq(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const dr = a.r - b.r
  const dg = a.g - b.g
  const db = a.b - b.b
  return dr * dr + dg * dg + db * db
}

export async function sampleScreenshotPalette(file: Blob): Promise<SampledScreenshotPalette> {
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await loadImageFromUrl(objectUrl)
    const naturalW = img.naturalWidth || img.width || 1
    const naturalH = img.naturalHeight || img.height || 1
    const maxDim = 220
    const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH))
    const w = Math.max(1, Math.round(naturalW * scale))
    const h = Math.max(1, Math.round(naturalH * scale))

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return { width: naturalW, height: naturalH, paletteHints: [], likelyDark: false }

    ctx.drawImage(img, 0, 0, w, h)
    const { data } = ctx.getImageData(0, 0, w, h)

    const buckets = new Map<number, ColorBucket>()
    const borderMarginX = Math.max(1, Math.round(w * 0.06))
    const borderMarginY = Math.max(1, Math.round(h * 0.06))
    let totalOpaque = 0
    let luminanceSum = 0

    for (let y = 0; y < h; y += 1) {
      const isEdgeY = y < borderMarginY || y >= h - borderMarginY
      for (let x = 0; x < w; x += 1) {
        const idx = (y * w + x) * 4
        const alpha = data[idx + 3]
        if (alpha < 180) continue
        const r = data[idx]
        const g = data[idx + 1]
        const b = data[idx + 2]
        totalOpaque += 1
        luminanceSum += (0.299 * r + 0.587 * g + 0.114 * b) / 255

        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
        const isEdge = isEdgeY || x < borderMarginX || x >= w - borderMarginX
        const existing = buckets.get(key)
        if (existing) {
          existing.rSum += r
          existing.gSum += g
          existing.bSum += b
          existing.count += 1
          if (isEdge) existing.edgeCount += 1
        } else {
          buckets.set(key, { rSum: r, gSum: g, bSum: b, count: 1, edgeCount: isEdge ? 1 : 0 })
        }
      }
    }

    if (totalOpaque === 0) {
      return { width: naturalW, height: naturalH, paletteHints: [], likelyDark: false }
    }

    const sortedBuckets = [...buckets.values()]
      .sort((a, b) => b.count - a.count)
      .map(bucket => {
        const r = Math.round(bucket.rSum / bucket.count)
        const g = Math.round(bucket.gSum / bucket.count)
        const b = Math.round(bucket.bSum / bucket.count)
        const [, saturation, lightness] = rgbToHsl(r, g, b)
        return { r, g, b, count: bucket.count, edgeCount: bucket.edgeCount, saturation, lightness }
      })

    const merged: MergedCluster[] = []
    const mergeThresholdSq = 26 * 26
    for (const candidate of sortedBuckets) {
      let absorbed = false
      for (const existing of merged) {
        if (colorDistanceSq(candidate, existing) <= mergeThresholdSq) {
          const total = existing.count + candidate.count
          existing.r = Math.round((existing.r * existing.count + candidate.r * candidate.count) / total)
          existing.g = Math.round((existing.g * existing.count + candidate.g * candidate.count) / total)
          existing.b = Math.round((existing.b * existing.count + candidate.b * candidate.count) / total)
          existing.count = total
          existing.edgeCount += candidate.edgeCount
          const [, sat, light] = rgbToHsl(existing.r, existing.g, existing.b)
          existing.saturation = sat
          existing.lightness = light
          absorbed = true
          break
        }
      }
      if (!absorbed) merged.push({ ...candidate })
      if (merged.length >= 48) break
    }

    const dominant = [...merged].sort((a, b) => b.count - a.count).slice(0, 10)
    const accents = merged
      .filter(c => c.saturation >= 0.32 && c.lightness >= 0.14 && c.lightness <= 0.86 && c.count / totalOpaque >= 0.001)
      .sort((a, b) => (b.saturation * Math.sqrt(b.count)) - (a.saturation * Math.sqrt(a.count)))
      .slice(0, 6)

    const combined: MergedCluster[] = []
    const seenHex = new Set<string>()
    for (const cluster of [...dominant, ...accents]) {
      const hex = rgbToHex(cluster.r, cluster.g, cluster.b)
      if (seenHex.has(hex)) continue
      seenHex.add(hex)
      combined.push(cluster)
      if (combined.length >= 16) break
    }

    const topEdge = [...combined].sort((a, b) => b.edgeCount - a.edgeCount)[0]
    const likelyDark = (luminanceSum / totalOpaque) < 0.45

    const paletteHints: UiStylePaletteHint[] = combined.map(cluster => {
      const ratio = Math.round((cluster.count / totalOpaque) * 1000) / 1000
      let roleHint: UiStylePaletteHint['roleHint']
      if (cluster === topEdge && ratio >= 0.08) {
        roleHint = 'background'
      } else if (cluster.saturation >= 0.32 && cluster.lightness >= 0.14 && cluster.lightness <= 0.84) {
        roleHint = 'accent'
      } else if ((likelyDark && cluster.lightness >= 0.72) || (!likelyDark && cluster.lightness <= 0.28)) {
        roleHint = 'text'
      } else if (cluster.saturation <= 0.16 && ratio >= 0.04) {
        roleHint = 'surface'
      } else if (cluster.saturation <= 0.16 && ratio < 0.04) {
        roleHint = 'border'
      }
      return {
        hex: rgbToHex(cluster.r, cluster.g, cluster.b),
        ratio,
        ...(roleHint ? { roleHint } : {}),
        saturation: Math.round(cluster.saturation * 100) / 100,
        lightness: Math.round(cluster.lightness * 100) / 100,
      }
    })

    return { width: naturalW, height: naturalH, paletteHints, likelyDark }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function drawImageToPreviewCanvas(canvas: HTMLCanvasElement, imageUrl: string): Promise<{ width: number; height: number }> {
  return loadImageFromUrl(imageUrl).then(img => {
    const naturalW = img.naturalWidth || img.width || 1
    const naturalH = img.naturalHeight || img.height || 1
    const maxCanvasW = 1280
    const scale = Math.min(1, maxCanvasW / Math.max(naturalW, naturalH))
    const w = Math.max(1, Math.round(naturalW * scale))
    const h = Math.max(1, Math.round(naturalH * scale))
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (ctx) {
      ctx.clearRect(0, 0, w, h)
      ctx.drawImage(img, 0, 0, w, h)
    }
    return { width: naturalW, height: naturalH }
  })
}

export function readCanvasPixelHex(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { hex: string; x: number; y: number } | undefined {
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0 || canvas.width <= 0 || canvas.height <= 0) return undefined
  const px = Math.max(0, Math.min(canvas.width - 1, Math.floor(((clientX - rect.left) / rect.width) * canvas.width)))
  const py = Math.max(0, Math.min(canvas.height - 1, Math.floor(((clientY - rect.top) / rect.height) * canvas.height)))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return undefined
  const [r, g, b] = ctx.getImageData(px, py, 1, 1).data
  return { hex: rgbToHex(r, g, b), x: px, y: py }
}
