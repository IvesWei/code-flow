import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { createUiDesignRepository } from '../ui-design/repository.js'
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
