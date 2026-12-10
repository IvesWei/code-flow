function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function wrapAndDrawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  align: CanvasTextAlign,
) {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let current = ''
    for (const ch of paragraph) {
      const candidate = current + ch
      if (maxWidth > 0 && ctx.measureText(candidate).width > maxWidth && current.length > 0) {
        lines.push(current)
        current = ch
      } else {
        current = candidate
      }
    }
    lines.push(current)
  }
  ctx.textAlign = align
  const drawX = align === 'center' ? x + maxWidth / 2 : align === 'right' ? x + maxWidth : x
  lines.forEach((line, index) => {
    ctx.fillText(line, drawX, y + index * lineHeight)
  })
}

export async function exportArtboardElementToPng(element: HTMLElement, fileName: string, zoom = 1): Promise<void> {
  const rootRect = element.getBoundingClientRect()
  const scale = zoom > 0 ? zoom : 1
  const logicalWidth = Math.max(1, Math.round(rootRect.width / scale))
  const logicalHeight = Math.max(1, Math.round(rootRect.height / scale))
  const dpr = 2
  const canvas = document.createElement('canvas')
  canvas.width = logicalWidth * dpr
  canvas.height = logicalHeight * dpr
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 2D Canvas 导出')
  ctx.scale(dpr, dpr)

  const paintNode = async (el: HTMLElement) => {
    const computed = getComputedStyle(el)
    if (computed.display === 'none' || computed.visibility === 'hidden' || Number(computed.opacity) === 0) return
    if (el.dataset.exportSkip === 'true') return

    const rect = el.getBoundingClientRect()
    const x = (rect.left - rootRect.left) / scale
    const y = (rect.top - rootRect.top) / scale
    const w = rect.width / scale
    const h = rect.height / scale
    const radius = parseFloat(computed.borderTopLeftRadius) || 0

    ctx.save()
    ctx.globalAlpha = Number(computed.opacity) || 1

    const bg = computed.backgroundColor
    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
      drawRoundedRect(ctx, x, y, w, h, radius)
      ctx.fillStyle = bg
      ctx.fill()
    }

    const borderWidth = parseFloat(computed.borderTopWidth) || 0
    const borderColor = computed.borderTopColor
    if (borderWidth > 0 && borderColor && borderColor !== 'rgba(0, 0, 0, 0)' && borderColor !== 'transparent') {
      drawRoundedRect(ctx, x + borderWidth / 2, y + borderWidth / 2, Math.max(0, w - borderWidth), Math.max(0, h - borderWidth), radius)
      ctx.lineWidth = borderWidth
      ctx.strokeStyle = borderColor
      ctx.stroke()
    }

    if (el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0) {
      drawRoundedRect(ctx, x, y, w, h, radius)
      ctx.clip()
      ctx.drawImage(el, x, y, w, h)
    }

    // Paint direct text content of leaf text nodes
    const textChildren = [...el.childNodes].filter(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())
    if (textChildren.length > 0 && el.children.length === 0) {
      const fontSize = parseFloat(computed.fontSize) || 14
      const fontWeight = computed.fontWeight || '400'
      const fontFamily = computed.fontFamily || 'sans-serif'
      const lineHeight = parseFloat(computed.lineHeight) || fontSize * 1.45
      const padLeft = parseFloat(computed.paddingLeft) || 0
      const padRight = parseFloat(computed.paddingRight) || 0
      const padTop = parseFloat(computed.paddingTop) || 0
      ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`
      ctx.fillStyle = computed.color || '#252b2a'
      ctx.textBaseline = 'top'
      const align = (computed.textAlign === 'center' || computed.textAlign === 'right') ? computed.textAlign : 'left'
      wrapAndDrawText(
        ctx,
        el.textContent ?? '',
        x + padLeft,
        y + padTop,
        Math.max(10, w - padLeft - padRight),
        lineHeight,
        align,
      )
    }

    ctx.restore()

    for (const child of Array.from(el.children)) {
      if (child instanceof HTMLElement) await paintNode(child)
    }
  }

  await paintNode(element)

  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('生成 PNG 图片失败')
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = fileName.endsWith('.png') ? fileName : `${fileName}.png`
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
