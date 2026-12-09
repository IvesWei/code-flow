import * as React from 'react'
import { Archive, ArrowRight } from 'lucide-react'
import type { TaskSummary } from '../../../shared/task-summary'
import { executionEngine, structuredExecutionState, type ExecutionEvidenceSource } from '../testing/execution/TestExecutionResults'

export function AutomationDashboard({ tasks, onOpenRun }: {
  tasks: TaskSummary[]
  onOpenRun: (taskId: string, caseId: string) => void
}) {
  const archived = tasks.filter(task => task.caseCount || task.automationCount)
  return <React.Fragment><div className="page-wrap automation-dashboard">
    <div className="page-heading">
      <div>
        <p className="eyebrow">ARCHIVE <span>/ 归档只读</span></p>
        <h1>历史编码自测</h1>
        <p className="heading-note">仅供查阅早期编码任务附带的历史自测证据；新测试用例生成与执行已独立拆分为专用工作区。<a className="inline-action-link" href="/execution">前往用例执行工作区 <ArrowRight size={13} aria-hidden="true" /></a></p>
      </div>
      <span className="heading-glyph" aria-hidden="true"><Archive size={22} /></span>
    </div>
    {!archived.length && <div className="empty-state-card"><Archive size={20} aria-hidden="true" /><strong>当前已加载的任务没有历史自测记录</strong><p>新建编码任务仅负责代码实现与分支交付；如需规划或运行自动化测试，请使用左侧「用例规划」与「用例执行」。</p></div>}
    {archived.map((task) => {
      const runs = task.runs
      return <section className="self-test-section" key={task.id}>
        <div className="content-header"><div><h2>{task.repository.split('/').at(-1)?.replace(/\.git$/, '')} <small className="record-card-id">#{task.id.slice(0, 8)}</small></h2><p>{task.caseCount} 条用例 · {task.automationCount} 条自动化记录</p></div><span>{task.status}</span></div>
        <div className="archived-card-links"><a href={`/?task=${encodeURIComponent(task.id)}&automation=history`}>查看历史用例和快照</a><a href={`/?task=${encodeURIComponent(task.id)}`}>打开原编码任务</a></div>
        {runs.map((run) => {
          const source = run as typeof run & ExecutionEvidenceSource
          const result = source.executionResult
          return <button type="button" className="automation-run-row" key={run.caseId} onClick={() => onOpenRun(task.id, run.caseId)}><span>{run.caseId} · {run.title}<br /><small>执行引擎：{executionEngine(source)}{result && <> · 必验断言 {result.assertions.filter(assertion => assertion.status === 'passed').length}/{result.assertions.length}<br />执行原因：{result.reason || '未记录'}</>}</small></span><strong>{result ? structuredExecutionState(result).label : run.status}</strong><ArrowRight size={15} /></button>
        })}
      </section>
    })}
  </div></React.Fragment>
}