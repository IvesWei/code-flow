import assert from 'node:assert/strict'
import test from 'node:test'
import type { SelfTestCase } from '../../shared/task.js'
import { parseBrowserEnvironmentInput } from './browser-environment.js'
import { indexBrowserSource } from './browser-source-index.js'
import { compileBrowserSourcePlan } from './browser-source-plans.js'

const config = parseBrowserEnvironmentInput({
  name: 'Reports', loginUrl: 'https://qa.example.invalid/login', checkUrl: 'https://qa.example.invalid/reports', ready: { kind: 'heading', name: '测试报表' },
}, 1, 'reports')
const files = [
  { path: 'src/Report.vue', content: `<template>
    <h1>测试报表</h1>
    <label>关键词<input /></label>
    <el-button>查询</el-button>
    <h2 aria-label="结果栏">待查询</h2>
    <h3 v-if="empty">暂无记录</h3>
    <button v-if="false">查询</button>
    <button>{{ dynamicLabel }}</button>
    <!-- <button>查询</button> -->
  </template><script>const text = '<button>查询</button>'</script>` },
  { path: 'src/routes.tsx', content: `export const routes = [{ path: '/alternate', element: <main><button aria-label="Refresh">{'Refresh report'}</button></main> }]
    const example = '<button>查询</button>'
    const hidden = <section hidden><button>查询</button></section>` },
  { path: 'src/Report.test.tsx', content: '<button>查询</button>' },
]
const index = indexBrowserSource(files)
const definition = (steps: string, assertions: string[], testData?: string): SelfTestCase =>
  ({ id: 'TC-1', title: 'Query report', source: 'Case package', status: 'pending', steps, expected: assertions.join('；'), assertions, testData })

test('source plans compile exact Vue and JSX locators and keep ordered original assertion semantics', () => {
  const result = compileBrowserSourcePlan(definition(`1. 打开「测试报表」页面
2. 在「关键词」字段中输入「样例；01」；3. 点击「查询」按钮`, [
    '「结果栏」标题的文字包含「样例；01」', '查询按钮可点击', '页面不显示「暂无记录」', '显示「测试报表」标题',
  ]), index, config)
  assert.ok('plan' in result)
  assert.deepEqual(result.plan, { path: '', actions: [
    { kind: 'fill', target: { kind: 'label', name: '关键词' }, value: '样例；01' },
    { kind: 'click', target: { kind: 'button', name: '查询' } },
  ], assertions: [
    { id: 'TC-1:A001', kind: 'contains', target: { kind: 'heading', name: '结果栏' }, expected: '样例；01' },
    { id: 'TC-1:A002', kind: 'enabled', target: { kind: 'button', name: '查询' } },
    { id: 'TC-1:A003', kind: 'hidden', target: { kind: 'heading', name: '暂无记录' } },
    { id: 'TC-1:A004', kind: 'visible', target: { kind: 'heading', name: '测试报表' } },
  ] })
  assert.deepEqual(result.evidence, [3, 4, 5, 6, 2].map(line => ({ file: 'src/Report.vue', line })))

  const alternate = compileBrowserSourcePlan(definition('Open /alternate; Click "Refresh" button', ['"Refresh" button is enabled']), index, config)
  assert.ok('plan' in alternate)
  assert.equal(alternate.plan.path, '/alternate')
  assert.equal(alternate.plan.actions[0].target.name, 'Refresh')
  const keyed = compileBrowserSourcePlan(definition('填写「关键词」字段；点击查询按钮', ['显示结果栏标题'], '关键词：「测试值」'), index, config)
  assert.ok('plan' in keyed)
  assert.deepEqual(keyed.plan.actions[0], { kind: 'fill', target: { kind: 'label', name: '关键词' }, value: '测试值' })
})

test('source plans report unsupported, unsafe, ambiguous and incomplete cases instead of approximating them', () => {
  const review = (steps: string, assertions = ['查询按钮可点击'], data?: string) =>
    compileBrowserSourcePlan(definition(steps, assertions, data), index, config)
  assert.deepEqual(review('点击「查」按钮'), { issue: 'missing_target', step: 1 })
  assert.deepEqual(review('读取数据库；点击查询按钮'), { issue: 'unsupported_step', step: 1 })
  assert.deepEqual(review('点击登录按钮'), { issue: 'unsupported_step', step: 1 })
  assert.deepEqual(review('点击查询按钮；打开 /alternate'), { issue: 'unsupported_step', step: 2 })
  assert.deepEqual(review('打开 https://other.example.invalid/reports'), { issue: 'unverified_path', step: 1 })
  assert.deepEqual(review('填写关键词字段'), { issue: 'missing_data', step: 1 })
  assert.deepEqual(review('填写关键词字段', undefined, '关键词：「a」；关键词：「b」'), { issue: 'missing_data', step: 1 })
  assert.deepEqual(review('点击查询按钮', ['显示测试报表', '最多返回五条且按日期排序']), { issue: 'unsupported_assertion', assertionId: 'TC-1:A002' })
  assert.deepEqual(review('点击查询按钮', ['显示动态文案']), { issue: 'missing_target', assertionId: 'TC-1:A001' })
  const duplicate = indexBrowserSource([...files, { path: 'src/Another.tsx', content: '<button>查询</button>' }])
  assert.deepEqual(compileBrowserSourcePlan(definition('点击查询按钮', ['显示测试报表']), duplicate, config), { issue: 'ambiguous_target', step: 1 })
  const loginRoute = indexBrowserSource([...files, { path: 'src/auth.ts', content: `[{ path: '/login', component: Login }]` }])
  assert.deepEqual(compileBrowserSourcePlan(definition('打开 /login', ['显示测试报表']), loginRoute, config), { issue: 'invalid_plan' })
})
