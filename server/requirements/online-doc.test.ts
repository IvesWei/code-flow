import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { diffStructuredPrd } from '../../shared/prd-diff.js'
import { extractRichDocOutline, prdToRichDoc, richDocToMarkdown, richDocToStructuredPrd, sanitizeRichDoc } from '../../shared/prd-rich-doc.js'
import type { RequirementModel, StructuredPrd } from '../../shared/requirements.js'
import { registerRequirementsRoutes } from '../http/requirements.js'
import { createUiDesignRepository } from '../ui-design/repository.js'
import { UiDesignService } from '../ui-design/service.js'
import { createRequirementRepository } from './repository.js'
import { RequirementService } from './service.js'

function sampleV2Prd(sourceId: string): StructuredPrd {
  return {
    templateVersion: 2,
    title: '订单中心升级需求',
    summary: '支持按订单号检索与状态筛选，提升运营处理效率。',
    blocks: [
      { id: 'BLK-1', title: '订单列表页', module: '订单管理', content: '订单主列表与查询工具栏', requirementIds: ['REQ-1'], sourceIds: [sourceId] },
    ],
    requirements: [
      {
        id: 'REQ-1',
        title: '订单多条件检索',
        capability: '支持按订单号和状态组合查询订单列表',
        scenario: '运营人员在订单列表页筛选异常单据',
        description: '输入订单号并选择状态后点击查询\n列表返回匹配结果并展示总数',
        fields: [
          { name: '订单号', description: '精确或前缀匹配平台订单号' },
        ],
        acceptance: [
          { id: 'ACC-1', text: '输入有效订单号后 2 秒内返回精确匹配行' },
        ],
        sourceIds: [sourceId],
        specification: {
          fields: [
            { name: '订单号', id: 'FLD-01', type: '字符串', required: '否', source: '用户输入', change: '新增', options: [] },
          ],
          transitions: [
            { id: 'TR-01', from: '空闲', to: '查询中', event: '点击查询', precondition: '条件合法', role: '运营', effects: '发起列表请求' },
          ],
          rules: [
            { id: 'BR-01', kind: '校验规则', business: '订单号长度不超过 32 位', detail: '前端与接口均限制最大 32 字符', validation: '双端', scope: '订单列表查询', businessVisible: true },
          ],
          exceptions: [
            { id: 'EX-01', condition: '接口超时或返回 500', outcome: '保留上次列表并展示重试提示', dataImpact: '只读保留' },
          ],
          permissions: [
            { id: 'RM-01', role: '运营人员', operation: '查询本租户订单', availability: '可用', scope: '当前租户' },
          ],
          criteria: [
            { id: 'AC-01', acceptanceId: 'ACC-1', given: '存在 12 条订单数据', when: '输入 ORD-202601 并查询', then: '输入有效订单号后 2 秒内返回精确匹配行', example: '返回 1 条记录，耗时 <= 2 秒', refs: ['FR-01', 'FLD-01', 'BR-01'] },
          ],
        },
      },
    ],
  }
}

test('diffStructuredPrd detects meta, narrative, and 6-section specification changes accurately', () => {
  const before = sampleV2Prd('SRC-1')
  const after = structuredClone(before)
  after.title = '订单中心 V2 需求'
  after.requirements[0].scenario = '运营主管与客服在订单列表页检索异常订单'
  after.requirements[0].fields!.push({ name: '订单状态', description: '按流转状态过滤' })
  after.requirements[0].specification!.fields.push({
    name: '订单状态', id: 'FLD-02', type: '枚举', required: '否', source: '下拉选择', change: '新增', options: ['待发货', '已完成'],
  })
  after.requirements[0].specification!.rules[0].business = '订单号长度不超过 40 位'

  const diff = diffStructuredPrd(before, after)
  assert.equal(diff.hasChanges, true)
  assert.equal(diff.metaChanges.length, 1)
  assert.equal(diff.metaChanges[0].field, 'title')
  assert.equal(diff.summary.changed, 1)
  assert.equal(diff.summary.added, 0)
  const reqDiff = diff.requirements[0]
  assert.equal(reqDiff.narrativeChanges.some(c => c.field === 'scenario'), true)
  assert.equal(reqDiff.specChanges.some(c => c.section === 'fields' && c.itemId === 'FLD-02' && c.status === 'added'), true)
  assert.equal(reqDiff.specChanges.some(c => c.section === 'rules' && c.itemId === 'BR-01' && c.status === 'changed'), true)
})

test('online PRD editing, draft fork, local AI refinement with drift protection, comments and owner-scoped UI Design live links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-req-online-doc-'))
  try {
    const reqRepo = await createRequirementRepository('json', root)
    const uiRepo = await createUiDesignRepository('json', root)
    const uiService = new UiDesignService(uiRepo, root, { requirements: reqRepo })

    let refineCalls = 0
    const fakeModel: RequirementModel = {
      async generate(stage, project) {
        if (stage === 'analyze') {
          return {
            evidence: project.sources.map(s => ({ sourceId: s.id, summary: '已读取原始需求资料', limitations: '' })),
            questions: [],
          }
        }
        return { prd: sampleV2Prd(project.sources[0].id) }
      },
      async refinePrdRequirement(input) {
        refineCalls += 1
        const next = structuredClone(input.targetRequirement)
        next.description = `${next.description}\n第 ${refineCalls} 轮优化：${input.instruction}`
        next.specification!.rules.push({
          id: `BR-0${refineCalls + 1}`,
          kind: '校验规则',
          business: `支持按批注要求补充第 ${refineCalls} 轮校验`,
          detail: '服务端强制校验参数范围',
          validation: '仅后端',
          scope: '查询接口',
          businessVisible: true,
        })
        return { requirement: next, summary: `已完成第 ${refineCalls} 轮局部改写` }
      },
    }

    const service = new RequirementService(reqRepo, root, {
      model: fakeModel,
      availableModels: async () => [{ id: 'auto', name: 'Auto', capabilities: { supports: { vision: true } } }] as never,
      uiDesign: uiRepo,
    })

    const app = express()
    app.use('/api/requirements', express.json({ limit: '4mb' }))
    let activeOwner = 501
    let activeLogin = 'alice'
    registerRequirementsRoutes(app, reqRepo, {
      root,
      service,
      uiDesign: uiRepo,
      authenticate: async () => ({ ownerId: activeOwner, token: 'tok', login: activeLogin }),
    })

    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/requirements/projects`
    const origin = 'http://127.0.0.1:5174'
    const api = (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => fetch(`${base}${path}`, {
      method,
      headers: { Origin: origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

    try {
      // 1. Create project, upload source via service, analyze + generate v2 PRD
      const createdRes = await api('', { title: '在线文档测试', description: '订单查询在线协作', modelId: 'auto' })
      assert.equal(createdRes.status, 201)
      let project = await createdRes.json()
      project = await service.addSources(501, project.id, { expectedVersion: project.version }, [{ name: 'brief.md', buffer: Buffer.from('# 需求\n订单检索') }], 'tok')
      await api(`/${project.id}/jobs`, { version: project.version, stage: 'analyze' })
      await service.wait(project.id)
      project = await (await api(`/${project.id}`)).json()
      await api(`/${project.id}/jobs`, { version: project.version, stage: 'prd' })
      await service.wait(project.id)
      project = await (await api(`/${project.id}`)).json()
      assert.equal(project.revisions.length, 1)

      // 2. Phase 1: in-place edit keeps revision count at 1 and surfaces detailed validation error on invalid PRD
      const badPrd = structuredClone(project.revisions[0].prd)
      badPrd.requirements[0].specification.criteria[0].example = '无数字示例'
      const badEdit = await api(`/${project.id}/prd`, { version: project.version, prd: badPrd, editMode: 'in-place' }, 'PATCH')
      assert.equal(badEdit.status, 400)
      const badBody = await badEdit.json() as { error: string }
      assert.match(badBody.error, /数值示例/)

      const goodPrd = structuredClone(project.revisions[0].prd)
      goodPrd.summary = '在线直接修改后的摘要内容'
      const inPlaceRes = await api(`/${project.id}/prd`, { version: project.version, prd: goodPrd, editMode: 'in-place' }, 'PATCH')
      assert.equal(inPlaceRes.status, 200)
      project = await inPlaceRes.json()
      assert.equal(project.revisions.length, 1, 'in-place edit must not burn revision slots')
      assert.equal(project.revisions[0].prd.summary, '在线直接修改后的摘要内容')

      // 3. Phase 2: block comments, reply, and local AI refinement referencing open comments + stale target protection
      const addCommentRes = await api(`/${project.id}/comments`, {
        version: project.version,
        revisionId: project.revisions[0].id,
        anchor: { kind: 'requirement', requirementId: 'REQ-1', label: '订单多条件检索' },
        body: '请补充后端参数范围校验规则',
      })
      assert.equal(addCommentRes.status, 201)
      project = await addCommentRes.json()
      const commentId = project.revisions[0].comments[0].id
      assert.equal(project.revisions[0].comments[0].authorLogin, 'alice')

      const replyRes = await api(`/${project.id}/comments/${commentId}/replies`, {
        version: project.version,
        revisionId: project.revisions[0].id,
        body: '同意，长度和枚举都需要服务端校验',
      })
      assert.equal(replyRes.status, 201)
      project = await replyRes.json()
      assert.equal(project.revisions[0].comments[0].replies.length, 1)

      // Launch local AI refine with commentId
      const refineRes = await api(`/${project.id}/prd/refine`, {
        version: project.version,
        requirementId: 'REQ-1',
        instruction: '根据批注补充服务端校验规则',
        commentIds: [commentId],
      })
      assert.equal(refineRes.status, 200)
      project = await refineRes.json()
      const cand1 = project.revisions[0].prdRefinements[0]
      assert.equal(cand1.status, 'pending')
      assert.equal(cand1.targetRequirementId, 'REQ-1')

      // Multi-turn follow-up on cand1
      const refineRes2 = await api(`/${project.id}/prd/refine`, {
        version: project.version,
        requirementId: 'REQ-1',
        instruction: '再把文案精简一些',
        baseCandidateId: cand1.id,
        commentIds: [commentId],
      })
      assert.equal(refineRes2.status, 200)
      project = await refineRes2.json()
      const cand2 = project.revisions[0].prdRefinements.find((c: { status: string }) => c.status === 'pending')
      assert.equal(cand2.parentCandidateId, cand1.id)
      assert.equal(cand2.history.length, 2)

      // Mutate target requirement manually to trigger TARGET_MODIFIED drift conflict
      const driftedPrd = structuredClone(project.revisions[0].prd)
      driftedPrd.requirements[0].scenario = '人工并发改写后的场景'
      const driftEdit = await api(`/${project.id}/prd`, { version: project.version, prd: driftedPrd, editMode: 'in-place' }, 'PATCH')
      project = await driftEdit.json()

      const conflictAdopt = await api(`/${project.id}/prd/refine/${cand2.id}/resolve`, {
        version: project.version,
        action: 'adopt',
      })
      assert.equal(conflictAdopt.status, 409)
      const conflictJson = await conflictAdopt.json() as { code?: string }
      assert.equal(conflictJson.code, 'TARGET_MODIFIED')

      // Force adopt succeeds and auto-resolves linked comment
      const forceAdopt = await api(`/${project.id}/prd/refine/${cand2.id}/resolve`, {
        version: project.version,
        action: 'adopt',
        force: true,
        resolveComments: true,
      })
      assert.equal(forceAdopt.status, 200)
      project = await forceAdopt.json()
      assert.equal(project.revisions[0].prd.requirements[0].specification.rules.length, 3)
      assert.equal(project.revisions[0].comments[0].status, 'resolved')

      // 4. Phase 3: UI Design live links, snapshot drift detection, and cross-owner isolation
      const ownUiDoc = await uiService.createDocument(501, { title: '订单列表高保真稿' })
      const snap1Doc = await uiService.createSnapshot(501, ownUiDoc.id, { version: ownUiDoc.version, label: '评审定稿 v1' })
      const snap1 = snap1Doc.snapshots[0]
      const boardId = snap1.artboards[0].id
      const nodeId = snap1.artboards[0].children[0].id

      const otherUserDoc = await uiService.createDocument(999, { title: '他人私有设计稿' })

      // Cross-owner UI document link must be rejected (404)
      const crossLink = await api(`/${project.id}/ui-design-links`, {
        version: project.version,
        revisionId: project.revisions[0].id,
        links: [{ requirementId: 'REQ-1', documentId: otherUserDoc.id, artboardId: otherUserDoc.artboards[0].id }],
      }, 'PUT')
      assert.equal(crossLink.status, 404)

      // Link owned UI snapshot + pinned nodeId
      const bindRes = await api(`/${project.id}/ui-design-links`, {
        version: project.version,
        revisionId: project.revisions[0].id,
        links: [{
          requirementId: 'REQ-1',
          documentId: ownUiDoc.id,
          artboardId: boardId,
          snapshotId: snap1.snapshotId,
          pinnedNodeIds: [nodeId],
          caption: '订单列表主界面 v1',
        }],
      }, 'PUT')
      assert.equal(bindRes.status, 200)
      project = await bindRes.json()

      // Before v2 snapshot: preview reports available & no newer snapshot
      const preview1 = await (await api(`/${project.id}/ui-design-previews?revision=${project.revisions[0].id}`)).json()
      assert.equal(preview1.length, 1)
      assert.equal(preview1[0].available, true)
      assert.equal(preview1[0].hasNewerSnapshot, false)
      assert.equal(preview1[0].artboard.id, boardId)

      // Publish v2 snapshot in UI Design Studio -> PRD preview reports explicit drift (never silently mutates!)
      await uiService.createSnapshot(501, ownUiDoc.id, { version: snap1Doc.version, label: '视觉升级 v2' })
      const preview2 = await (await api(`/${project.id}/ui-design-previews?revision=${project.revisions[0].id}`)).json()
      assert.equal(preview2[0].hasNewerSnapshot, true)
      assert.equal(preview2[0].latestSnapshotVersionNumber, 2)
      assert.equal(preview2[0].link.snapshotId, snap1.snapshotId)

      // Confirm PRD, verify confirmed PRD is immutable, then fork editable draft revision preserving UI links!
      const confirmRes = await api(`/${project.id}/confirm`, { version: project.version, target: 'prd' })
      assert.equal(confirmRes.status, 200)
      project = await confirmRes.json()
      assert.equal((await api(`/${project.id}/prd`, { version: project.version, prd: project.revisions[0].prd, editMode: 'in-place' }, 'PATCH')).status, 409)

      const forkRes = await api(`/${project.id}/revisions/draft`, { version: project.version })
      assert.equal(forkRes.status, 201)
      project = await forkRes.json()
      assert.equal(project.revisions.length, 2)
      assert.equal(Boolean(project.revisions[0].confirmedAt), true, 'Confirmed revision stays immutable')
      assert.equal(project.revisions[1].confirmedAt, undefined, 'Forked draft revision is editable')
      assert.equal(project.revisions[1].uiDesignLinks.length, 1, 'UI Design links carry over cleanly to forked draft')

      // Syncing a PRD revision to UI Design Studio produces structured multi-node artboards even for draft revisions
      const syncedDoc = await uiService.createDocumentFromRequirement(501, {
        projectId: project.id,
        revisionId: project.revisions[1].id,
      })
      assert.ok(syncedDoc.artboards.length >= 1)
      assert.ok(syncedDoc.artboards[0].children.length >= 2, 'Generated artboard contains structured topbar and PRD requirement cards')
      assert.equal(syncedDoc.requirementLink?.projectId, project.id)
      assert.equal(syncedDoc.requirementLink?.revisionId, project.revisions[1].id)

      // Owner 999 cannot read Owner 501's previews
      activeOwner = 999
      activeLogin = 'mallory'
      assert.equal((await api(`/${project.id}/ui-design-previews?revision=${project.revisions[0].id}`)).status, 404)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('richDoc bidirectional conversion, XSS sanitization, permissive draft save, inline AI rewrite, AI align, inline comments and rich export', async () => {
  const basePrd = sampleV2Prd('SRC-1')
  const richDoc = prdToRichDoc(basePrd)
  assert.equal(richDoc.type, 'doc')
  const outline = extractRichDocOutline(richDoc)
  assert.ok(outline.some(item => item.level === 1 && item.text.includes('订单中心升级需求')))
  assert.ok(outline.some(item => item.level === 3 && item.requirementId === 'REQ-1'))

  // Round-trip sync keeps dual-template PRD valid after editing title in richDoc
  const editedDoc = structuredClone(richDoc)
  editedDoc.content[0].content = [{ type: 'text', text: '订单中心升级需求（富文本已改）' }]
  const synced = richDocToStructuredPrd(editedDoc, basePrd)
  assert.equal(synced.synced, true)
  assert.deepEqual(synced.issues, [])
  assert.equal(synced.prd.title, '订单中心升级需求（富文本已改）')

  // Sanitization strips unsafe javascript: links and data:text/html images while keeping safe content
  const sanitized = sanitizeRichDoc({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '点击链接', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
      { type: 'image', attrs: { src: 'data:text/html;base64,PHNjcmlwdD4=' } },
      { type: 'paragraph', content: [{ type: 'text', text: '安全文本', marks: [{ type: 'bold' }] }] },
    ],
  })
  assert.equal(sanitized.content[0].content?.[0].marks, undefined, 'javascript: link mark stripped')
  assert.equal(sanitized.content[1].type, 'paragraph', 'unsafe image replaced with empty paragraph')
  assert.match(richDocToMarkdown(editedDoc), /# 订单中心升级需求（富文本已改）/)

  // HTTP end-to-end test for PATCH /rich-doc, POST /rich-doc/ai, POST /rich-doc/align, text-selection comments, and scope=rich-doc export
  const root = await mkdtemp(join(tmpdir(), 'codeflow-req-rich-doc-'))
  try {
    const reqRepo = await createRequirementRepository('json', root)
    const fakeModel: RequirementModel = {
      async generate(stage, project) {
        if (stage === 'analyze') {
          return { evidence: project.sources.map(s => ({ sourceId: s.id, summary: '已读取', limitations: '' })), questions: [] }
        }
        return { prd: sampleV2Prd(project.sources[0].id) }
      },
      async inlineRewritePrd(input) {
        return { replacementText: `${input.selectedText}（AI 已润色）`, summary: '已润色选区文案' }
      },
      async alignRichDocToPrd(input) {
        const aligned = structuredClone(input.revision.prd)
        aligned.title = '订单中心升级需求（AI 已对齐）'
        return { prd: aligned, summary: '已按双模板规范对齐结构' }
      },
    }
    const service = new RequirementService(reqRepo, root, {
      model: fakeModel,
      availableModels: async () => [{ id: 'auto', name: 'Auto', capabilities: { supports: { vision: true } } }] as never,
    })
    const app = express()
    app.use('/api/requirements', express.json({ limit: '4mb' }))
    registerRequirementsRoutes(app, reqRepo, {
      root,
      service,
      authenticate: async () => ({ ownerId: 601, token: 'tok', login: 'editor' }),
    })
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/requirements/projects`
    const origin = 'http://127.0.0.1:5174'
    const api = (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => fetch(`${base}${path}`, {
      method,
      headers: { Origin: origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

    try {
      let project = await (await api('', { title: '在线文档协同', description: '自由富文本测试', modelId: 'auto' })).json()
      project = await service.addSources(601, project.id, { expectedVersion: project.version }, [{ name: 'brief.md', buffer: Buffer.from('# 订单') }], 'tok')
      await api(`/${project.id}/jobs`, { version: project.version, stage: 'analyze' })
      await service.wait(project.id)
      project = await (await api(`/${project.id}`)).json()
      await api(`/${project.id}/jobs`, { version: project.version, stage: 'prd' })
      await service.wait(project.id)
      project = await (await api(`/${project.id}`)).json()

      // 1. Save valid richDoc in-place -> syncs cleanly to revision.prd & revision.richDoc
      const rev0Doc = prdToRichDoc(project.revisions[0].prd)
      rev0Doc.content[0].content = [{ type: 'text', text: '订单中心在线协作文档' }]
      const saveOk = await api(`/${project.id}/rich-doc`, { version: project.version, richDoc: rev0Doc, editMode: 'in-place' }, 'PATCH')
      assert.equal(saveOk.status, 200)
      project = await saveOk.json()
      assert.equal(project.revisions[0].prd.title, '订单中心在线协作文档')
      assert.equal(project.revisions[0].richDoc.type, 'doc')
      assert.equal(project.revisions[0].richDocSyncIssues, undefined)

      // 2. Permissive free-form draft save (no prdSection) -> still saves richDoc & records non-blocking syncIssues
      const freeDoc = { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '自由草稿笔记' }] }, { type: 'paragraph', content: [{ type: 'text', text: '先记下核心思路' }] }] }
      const saveFree = await api(`/${project.id}/rich-doc`, { version: project.version, richDoc: freeDoc, editMode: 'in-place' }, 'PATCH')
      assert.equal(saveFree.status, 200)
      project = await saveFree.json()
      assert.ok(project.revisions[0].richDocSyncIssues?.length > 0)

      // 3. Inline AI rewrite returns replacement text
      const aiRes = await api(`/${project.id}/rich-doc/ai`, {
        version: project.version,
        revisionId: project.revisions[0].id,
        action: 'polish',
        selectedText: '先记下核心思路',
        instruction: '润色',
      })
      assert.equal(aiRes.status, 200)
      const aiBody = await aiRes.json()
      assert.equal(aiBody.replacementText, '先记下核心思路（AI 已润色）')

      // 4. AI Align restores canonical dual-template PRD & clears richDocSyncIssues
      const alignRes = await api(`/${project.id}/rich-doc/align`, { version: project.version, revisionId: project.revisions[0].id })
      assert.equal(alignRes.status, 200)
      project = await alignRes.json()
      assert.equal(project.revisions[0].prd.title, '订单中心升级需求（AI 已对齐）')
      assert.equal(project.revisions[0].richDocSyncIssues, undefined)

      // 5. Text-selection inline comment with quote persists cleanly
      const cmtRes = await api(`/${project.id}/comments`, {
        version: project.version,
        revisionId: project.revisions[0].id,
        anchor: { kind: 'text-selection', requirementId: 'REQ-1', label: '正文划词批注', quote: '输入订单号并选择状态' },
        body: '建议增加模糊检索开关',
      })
      assert.equal(cmtRes.status, 201)
      project = await cmtRes.json()
      assert.equal(project.revisions[0].comments[0].anchor.kind, 'text-selection')
      assert.equal(project.revisions[0].comments[0].anchor.quote, '输入订单号并选择状态')

      // 6. Export richDoc as Markdown and Word (.docx)
      const mdRes = await api(`/${project.id}/exports?revision=${project.revisions[0].id}&format=md&scope=rich-doc`)
      assert.equal(mdRes.status, 200)
      assert.match(await mdRes.text(), /订单中心升级需求（AI 已对齐）/)
      const docxRes = await api(`/${project.id}/exports?revision=${project.revisions[0].id}&format=docx&scope=rich-doc`)
      assert.equal(docxRes.status, 200)
      const docxBytes = Buffer.from(await docxRes.arrayBuffer())
      assert.equal(docxBytes.subarray(0, 2).toString('utf8'), 'PK', 'Word DOCX must be a valid ZIP container')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
