import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { createUiDesignRepository } from '../ui-design/repository.js'
import { UiDesignService } from '../ui-design/service.js'
import { registerUiDesignRoutes } from './ui-design.js'

const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

test('UI Design HTTP routes enforce auth, origin, image upload isolation, snapshots and export', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-http-'))
  const repo = await createUiDesignRepository('json', root)
  const app = express()
  app.use('/api/ui-design', express.json({ limit: '4mb' }))

  let currentOwner: number | undefined = 501
  registerUiDesignRoutes(app, repo, {
    root,
    authenticate: async () => currentOwner ? { ownerId: currentOwner, token: 'test-token' } : undefined,
  })

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const origin = 'http://127.0.0.1:5174'

  try {
    // 1. Unauthenticated -> 401
    currentOwner = undefined
    const unauth = await fetch(`${base}/api/ui-design/styles`)
    assert.equal(unauth.status, 401)

    // 2. Untrusted origin on mutation -> 403
    currentOwner = 501
    const badOrigin = await fetch(`${base}/api/ui-design/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ title: 'bad' }),
    })
    assert.equal(badOrigin.status, 403)

    // 3. Initial list auto-seeds starter styles & assets
    const stylesRes = await fetch(`${base}/api/ui-design/styles`)
    assert.equal(stylesRes.status, 200)
    const styles = await stylesRes.json() as { id: string; versions: { versionId: string }[] }[]
    assert.ok(styles.length >= 2)

    // 4. Upload image asset and verify owner-scoped serving
    const form = new FormData()
    form.append('name', '产品横幅图')
    form.append('file', new Blob([tinyPng], { type: 'image/png' }), 'banner.png')
    const uploadRes = await fetch(`${base}/api/ui-design/assets/upload`, {
      method: 'POST',
      headers: { Origin: origin },
      body: form,
    })
    assert.equal(uploadRes.status, 201)
    const uploaded = await uploadRes.json() as { id: string; versions: { imageFile: { fileId: string } }[] }
    const fileId = uploaded.versions[0].imageFile.fileId

    const ownFile = await fetch(`${base}/api/ui-design/files/${fileId}`)
    assert.equal(ownFile.status, 200)
    assert.equal(ownFile.headers.get('content-type')?.startsWith('image/png'), true)

    // Another user cannot download Owner 501's uploaded image
    currentOwner = 999
    const otherFile = await fetch(`${base}/api/ui-design/files/${fileId}`)
    assert.equal(otherFile.status, 404)

    // 5. Create document, snapshot, confirm, export JSON & Markdown
    currentOwner = 501
    const docRes = await fetch(`${base}/api/ui-design/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ title: '运营控制台', styleId: styles[0].id }),
    })
    assert.equal(docRes.status, 201)
    const doc = await docRes.json() as { id: string; version: number }

    const snapRes = await fetch(`${base}/api/ui-design/documents/${doc.id}/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ version: doc.version, label: '评审确认版' }),
    })
    assert.equal(snapRes.status, 201)
    const withSnap = await snapRes.json() as { version: number; snapshots: { snapshotId: string }[] }
    const snapshotId = withSnap.snapshots[0].snapshotId

    const confirmRes = await fetch(`${base}/api/ui-design/documents/${doc.id}/snapshots/${snapshotId}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ version: withSnap.version }),
    })
    assert.equal(confirmRes.status, 200)

    const exportJson = await fetch(`${base}/api/ui-design/documents/${doc.id}/export?snapshotId=${snapshotId}`)
    assert.equal(exportJson.status, 200)
    const pkg = await exportJson.json() as { schemaVersion: number; document: { confirmedForHandoff: boolean } }
    assert.equal(pkg.schemaVersion, 1)
    assert.equal(pkg.document.confirmedForHandoff, true)

    const exportMd = await fetch(`${base}/api/ui-design/documents/${doc.id}/export?format=markdown&snapshotId=${snapshotId}`)
    assert.equal(exportMd.status, 200)
    assert.match(await exportMd.text(), /运营控制台/)

    // 6. Retry slot route requires valid origin and returns 404 for unknown job/slot
    const badSlotOrigin = await fetch(`${base}/api/ui-design/documents/${doc.id}/jobs/missing-job/slots/slot-1/retry`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(badSlotOrigin.status, 403)
    const missingSlot = await fetch(`${base}/api/ui-design/documents/${doc.id}/jobs/missing-job/slots/slot-1/retry`, {
      method: 'POST',
      headers: { Origin: origin },
    })
    assert.equal(missingSlot.status, 404)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})

test('POST /api/ui-design/styles/detect-from-image validates auth, origin, image type and returns non-persistent style draft', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-detect-http-'))
  const repo = await createUiDesignRepository('json', root)
  const service = new UiDesignService(repo, root, {
    model: {
      async generateDesign() { throw new Error('unused') },
      async generateAssets() { throw new Error('unused') },
      async detectStyleFromImage(input) {
        return {
          draft: {
            name: '清透浅蓝仪表盘',
            description: '从截图自动检测的 SaaS 风格',
            summary: input.targetStyle ? `v${input.targetStyle.latestVersionNumber + 1} 截图迭代` : '初始版本 v1：截图检测',
            rules: ['以浅灰白为主画布，主色用于主要 CTA'],
            forbiddenRules: ['禁止大面积霓虹渐变'],
            tokens: {
              colors: {
                primary: '#2563eb',
                secondary: '#334155',
                accent: '#0ea5e9',
                background: '#f8fafc',
                surface: '#ffffff',
                surfaceSubtle: '#f1f5f9',
                ink: '#0f172a',
                muted: '#64748b',
                border: '#e2e8f0',
                success: '#16a34a',
                warning: '#d97706',
                danger: '#dc2626',
              },
              typography: {
                fontFamily: '"Inter", "Noto Sans SC", system-ui, sans-serif',
                headingFont: '"Inter", "Noto Sans SC", system-ui, sans-serif',
                baseSize: 14,
                scale: { xs: 11, sm: 12, md: 14, lg: 16, xl: 20, xxl: 26 },
                lineHeight: 1.5,
                headingWeight: 600,
              },
              spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
              radius: { sm: 4, md: 8, lg: 12, pill: 999 },
              shadow: {
                sm: '0px 1px 2px rgba(15, 23, 42, 0.06)',
                md: '0px 8px 20px rgba(15, 23, 42, 0.1)',
              },
            },
          },
          analysis: {
            themeMode: 'light',
            density: 'comfortable',
            visualTags: ['浅色画布', '现代蓝调'],
            styleNotes: '清晰留白与蓝灰层次。',
            tokenSources: {
              primary: 'observed', secondary: 'observed', accent: 'observed',
              background: 'observed', surface: 'observed', surfaceSubtle: 'observed',
              ink: 'observed', muted: 'observed', border: 'observed',
              success: 'inferred', warning: 'inferred', danger: 'inferred',
            },
            warnings: [],
          },
          contrastChecks: [],
          agentRunId: 'run-http-1',
          model: input.modelId,
          providerId: 'copilot',
        }
      },
    },
  })

  const app = express()
  app.use('/api/ui-design', express.json({ limit: '4mb' }))
  let currentOwner: number | undefined = 602
  registerUiDesignRoutes(app, repo, {
    root,
    service,
    authenticate: async () => currentOwner ? { ownerId: currentOwner, token: 'test-token' } : undefined,
  })

  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const origin = 'http://127.0.0.1:5174'

  try {
    // Unauthenticated -> 401
    currentOwner = undefined
    const form0 = new FormData()
    form0.append('file', new Blob([tinyPng], { type: 'image/png' }), 'shot.png')
    assert.equal((await fetch(`${base}/api/ui-design/styles/detect-from-image`, { method: 'POST', headers: { Origin: origin }, body: form0 })).status, 401)

    // Untrusted origin -> 403
    currentOwner = 602
    const form1 = new FormData()
    form1.append('file', new Blob([tinyPng], { type: 'image/png' }), 'shot.png')
    assert.equal((await fetch(`${base}/api/ui-design/styles/detect-from-image`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: form1 })).status, 403)

    // Invalid file type (plain text masquerading as PNG) -> 400
    const badForm = new FormData()
    badForm.append('file', new Blob(['not a png'], { type: 'image/png' }), 'fake.png')
    assert.equal((await fetch(`${base}/api/ui-design/styles/detect-from-image`, { method: 'POST', headers: { Origin: origin }, body: badForm })).status, 400)

    const beforeStyles = await (await fetch(`${base}/api/ui-design/styles`)).json() as unknown[]

    // Valid PNG -> 200 with structured draft, without mutating repository
    const validForm = new FormData()
    validForm.append('file', new Blob([tinyPng], { type: 'image/png' }), 'dashboard.png')
    validForm.append('modelId', 'auto')
    validForm.append('hint', '提取 SaaS 仪表盘风格')
    validForm.append('paletteHints', JSON.stringify([{ hex: '#2563eb', ratio: 0.12, roleHint: 'accent' }]))
    const res = await fetch(`${base}/api/ui-design/styles/detect-from-image`, {
      method: 'POST',
      headers: { Origin: origin },
      body: validForm,
    })
    assert.equal(res.status, 200)
    const body = await res.json() as { draft: { name: string; tokens: { colors: { primary: string } } }; analysis: { themeMode: string } }
    assert.equal(body.draft.name, '清透浅蓝仪表盘')
    assert.equal(body.draft.tokens.colors.primary, '#2563eb')
    assert.equal(body.analysis.themeMode, 'light')

    const afterStyles = await (await fetch(`${base}/api/ui-design/styles`)).json() as unknown[]
    assert.equal(afterStyles.length, beforeStyles.length)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
