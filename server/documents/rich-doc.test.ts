import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { CopilotSession, SessionConfig, SessionEvent } from '@github/copilot-sdk'
import {
  countRichDocumentStats,
  extractRichDocumentOutline,
  richDocumentToMarkdown,
  sanitizeRichDocument,
  type RichDocument,
} from '../../shared/rich-doc.js'
import { InlineDocAiOutputError, runInlineDocAiRewrite } from './inline-ai-rewrite.js'
import { richDocToDocxBuffer } from './rich-doc-docx.js'

const sampleWikiDoc: RichDocument = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '订单域架构 Wiki' }] },
    {
      type: 'callout',
      attrs: { tone: 'info' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '涵盖订单创建、履约与逆向退款核心边界。' }] }],
    },
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '核心接口清单' }] },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '接口路径' }] }] },
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '说明' }] }] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'POST /api/orders', marks: [{ type: 'code' }] }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '创建订单并校验幂等键', marks: [{ type: 'bold' }] }] }] },
          ],
        },
      ],
    },
    {
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '完成主表分库评估' }] }] },
        { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '补充退款幂等单测' }] }] },
      ],
    },
  ],
}

test('common shared/rich-doc works standalone for generic Wiki/Spec documents, sanitizes XSS, extracts outline/stats and exports Markdown & DOCX', async () => {
  const clean = sanitizeRichDocument({
    type: 'doc',
    content: [
      ...sampleWikiDoc.content,
      { type: 'paragraph', content: [{ type: 'text', text: '危险外链', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
      { type: 'image', attrs: { src: 'https://untrusted.example/pixel.png' } },
    ],
  })

  // Unsafe javascript: link and external image are stripped cleanly
  const linkPara = clean.content.find(n => n.type === 'paragraph' && n.content?.[0]?.text === '危险外链')
  assert.equal(linkPara?.content?.[0]?.marks, undefined)
  assert.equal(clean.content.some(n => n.type === 'image'), false)

  // Rejects unknown custom node unless explicitly opted-in via extraNodeTypes
  assert.throws(() => sanitizeRichDocument({ type: 'doc', content: [{ type: 'customWidget' }] }), /不支持的节点类型/)
  const withExtra = sanitizeRichDocument({ type: 'doc', content: [{ type: 'customWidget' }] }, { extraNodeTypes: ['customWidget'] })
  assert.equal(withExtra.content[0].type, 'customWidget')

  // Outline, stats and Markdown work without any PRD coupling
  const outline = extractRichDocumentOutline(sampleWikiDoc)
  assert.equal(outline.length, 2)
  assert.equal(outline[0].text, '订单域架构 Wiki')
  assert.equal(outline[1].level, 2)

  const stats = countRichDocumentStats(sampleWikiDoc)
  assert.equal(stats.headings, 2)
  assert.equal(stats.tables, 1)
  assert.ok(stats.chars > 30)

  const md = richDocumentToMarkdown(sampleWikiDoc)
  assert.match(md, /# 订单域架构 Wiki/)
  assert.match(md, /\| `POST \/api\/orders` \| \*\*创建订单并校验幂等键\*\* \|/)
  assert.match(md, /- \[x\] 完成主表分库评估/)
  assert.match(md, /- \[ \] 补充退款幂等单测/)

  // Generic DOCX export produces valid ZIP-backed Word document
  const docx = await richDocToDocxBuffer(sampleWikiDoc, { title: '订单域架构 Wiki' })
  assert.equal(docx.subarray(0, 2).toString('utf8'), 'PK')
  assert.ok(docx.length > 2000)
})

test('common server/documents/inline-ai-rewrite runs zero-tool single-turn rewrite for any module and rejects malformed JSON', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeflow-common-inline-ai-'))
  try {
    const makeFactory = (reply: string) => () => ({
      async createSession(_config: SessionConfig) {
        let handler: ((event: SessionEvent) => void) | undefined
        return {
          on(cb: (event: SessionEvent) => void) { handler = cb; return () => { handler = undefined } },
          async send() {
            queueMicrotask(() => {
              handler?.({ type: 'assistant.message', data: { content: reply } } as SessionEvent)
              handler?.({ type: 'session.idle', data: {} } as SessionEvent)
            })
            return 'msg-1'
          },
          async abort() {},
          async disconnect() {},
        } as unknown as CopilotSession
      },
      async stop() {},
    })

    const ok = await runInlineDocAiRewrite(
      {
        role: 'requirements',
        resource: 'wiki:inline-ai:doc-1',
        revision: 1,
        modelId: 'auto',
        documentTitle: '订单域架构 Wiki',
        action: 'concise',
        selectedText: '此处用于详细描述订单创建接口在并发请求下的幂等校验流程与重试兜底机制。',
        instruction: '精简为一句话',
      },
      { root, token: 'tok', signal: new AbortController().signal },
      makeFactory(JSON.stringify({ summary: '精简为单句要点', replacementText: '订单创建接口通过幂等键保证并发重试安全。' })),
    )
    assert.equal(ok.summary, '精简为单句要点')
    assert.equal(ok.replacementText, '订单创建接口通过幂等键保证并发重试安全。')

    await assert.rejects(
      runInlineDocAiRewrite(
        {
          role: 'requirements',
          resource: 'wiki:inline-ai:doc-2',
          revision: 1,
          modelId: 'auto',
          documentTitle: '订单域架构 Wiki',
          action: 'polish',
          selectedText: '原文',
          instruction: '润色',
        },
        { root, token: 'tok', signal: new AbortController().signal },
        makeFactory('not valid json'),
      ),
      InlineDocAiOutputError,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
