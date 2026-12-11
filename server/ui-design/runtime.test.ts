import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createUiDesignRepository } from './repository.js'
import { initializeUiDesignStorage, type UiDesignStorageDependencies } from './runtime.js'
import { UiDesignService } from './service.js'

function noMysql(): never { assert.fail('JSON storage must not initialize MySQL') }
const jsonDependencies: UiDesignStorageDependencies = {
  config: noMysql, createPool: noMysql, readCa: noMysql, createRepository: createUiDesignRepository,
}

for (const [taskBackend, override] of [['mysql', 'json'], ['json', undefined]] as const) {
  test(`UI design persists and reopens local records with TASK_STORAGE=${taskBackend}, override=${override}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'codeflow-ui-design-runtime-'))
    const runtime = await initializeUiDesignStorage(root, taskBackend, override, jsonDependencies)
    try {
      assert.equal(runtime.backend, 'json', runtime.error)
      assert.ok(runtime.repository)
      const service = new UiDesignService(runtime.repository, root)
      const [style] = await service.listStyles(501)
      const document = await service.createDocument(501, { title: '本地设计稿', styleId: style.id })
      const persisted = await readFile(join(root, 'ui-design', 'documents', `${document.id}.json`), 'utf8')
      assert.equal(JSON.parse(persisted).title, '本地设计稿')
      await runtime.close()

      const reopened = await initializeUiDesignStorage(root, taskBackend, override, jsonDependencies)
      try {
        assert.ok(reopened.repository, reopened.error)
        assert.deepEqual(await reopened.repository.getDocument(document.id, 501), document)
        assert.equal(await reopened.repository.getDocument(document.id, 502), undefined)
      } finally { await reopened.close() }
    } finally {
      await runtime.close()
      await rm(root, { recursive: true, force: true })
    }
  })
}

test('UI design rejects a mistyped override without attempting either backend', async () => {
  const runtime = await initializeUiDesignStorage('unused', 'mysql', 'jsno', {
    ...jsonDependencies, acquireLease: noMysql, createRepository: noMysql,
  })
  assert.match(runtime.error ?? '', /Invalid UI_DESIGN_STORAGE/)
  assert.equal(runtime.repository, undefined)
  await runtime.close()
})

test('UI design inherits MySQL without an override and does not fall back on a missing table', async () => {
  let queries = 0, closed = 0, released = 0
  const runtime = await initializeUiDesignStorage('unused', 'mysql', undefined, {
    config: () => ({ host: 'fixture', port: 3306, user: 'fixture', password: 'fixture', database: 'fixture', connectionLimit: 2, connectTimeout: 1000, tls: false }),
    createPool: () => ({
      async query(sql) {
        queries++
        assert.match(sql, /\bcodeflow_ui_design_records\b/)
        throw new Error('Missing fixture table')
      },
      async end() { closed++ },
    }),
    readCa: noMysql,
    createRepository: createUiDesignRepository,
    acquireLease: async () => ({ async release() { released++ } }),
  })
  assert.equal(runtime.repository, undefined)
  assert.match(runtime.error ?? '', /UI Design MySQL storage not ready/)
  await runtime.close()
  assert.deepEqual({ queries, closed, released }, { queries: 1, closed: 1, released: 1 })
})
