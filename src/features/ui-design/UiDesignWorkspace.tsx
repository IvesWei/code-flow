import * as React from 'react'
import { useParams } from 'react-router-dom'
import {
  Archive,
  Copy,
  FileText,
  FolderKanban,
  Layers,
  LayoutGrid,
  LoaderCircle,
  Palette,
  PenTool,
  Plus,
  RotateCcw,
  Search,
  Shapes,
  Sparkles,
  X,
} from 'lucide-react'
import type {
  UiAsset,
  UiAssetCandidate,
  UiConfirmedRequirementSource,
  UiDesignDocument,
  UiDesignJob,
  UiStyle,
} from '../../../shared/ui-design'
import { useNavigation } from '../../app/navigation'
import { FilterSelect } from '../../components/FilterSelect'
import type { ModelOption } from '../../components/ModelPicker'
import { RecordSidebar, useRecordSidebar } from '../../components/RecordSidebar'
import { WorkbenchHeader } from '../../components/WorkbenchHeader'
import { uiDesignApi } from './api'
import { AssetLibraryPanel } from './AssetLibraryPanel'
import { DesignCanvasEditor } from './DesignCanvasEditor'
import { resolveStyleVersion } from './node-utils'
import { StyleLibraryPanel } from './StyleLibraryPanel'

type StudioView = 'documents' | 'editor' | 'styles' | 'assets'

export default function UiDesignWorkspace() {
  const { documentId = '' } = useParams<{ documentId: string }>()
  const navigate = useNavigation()
  const sidebar = useRecordSidebar()

  const [view, setView] = React.useState<StudioView>(() => documentId ? 'editor' : 'documents')
  const [loading, setLoading] = React.useState(true)
  const [connected, setConnected] = React.useState(true)
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')

  const [documents, setDocuments] = React.useState<UiDesignDocument[]>([])
  const [styles, setStyles] = React.useState<UiStyle[]>([])
  const [assets, setAssets] = React.useState<UiAsset[]>([])
  const [assetCandidates, setAssetCandidates] = React.useState<UiAssetCandidate[]>([])
  const [assetJobs, setAssetJobs] = React.useState<UiDesignJob[]>([])
  const [requirementSources, setRequirementSources] = React.useState<UiConfirmedRequirementSource[]>([])
  const [models, setModels] = React.useState<ModelOption[]>([])
  const [defaultModelId, setDefaultModelId] = React.useState('auto')

  const [sidebarSearch, setSidebarSearch] = React.useState('')
  const [sidebarStatus, setSidebarStatus] = React.useState('active')
  const [docSearch, setDocSearch] = React.useState('')
  const [docStatus, setDocStatus] = React.useState('active')

  // Quick create form state
  const [newTitle, setNewTitle] = React.useState('')
  const [newDesc, setNewDesc] = React.useState('')
  const [newStyleId, setNewStyleId] = React.useState('')
  const [selectedReqKey, setSelectedReqKey] = React.useState('')
  const [creating, setCreating] = React.useState(false)

  const refreshAll = React.useCallback(async (signal?: AbortSignal) => {
    try {
      const [docs, styleList, assetList, candRes, reqSources] = await Promise.all([
        uiDesignApi.listDocuments(signal),
        uiDesignApi.listStyles(signal),
        uiDesignApi.listAssets(signal),
        uiDesignApi.listAssetCandidates(signal),
        uiDesignApi.listConfirmedRequirements(signal).catch(() => [] as UiConfirmedRequirementSource[]),
      ])
      setDocuments(docs)
      setStyles(styleList)
      setAssets(assetList)
      setAssetCandidates(candRes.candidates)
      setAssetJobs(candRes.jobs)
      setRequirementSources(reqSources)
      setNewStyleId(prev => prev || styleList.find(s => s.status === 'active')?.id || styleList[0]?.id || '')
      setConnected(true)
    } catch (caught) {
      if (signal?.aborted) return
      setConnected(false)
      setError(caught instanceof Error ? caught.message : '无法加载 UI 设计工作室数据')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    const controller = new AbortController()
    void refreshAll(controller.signal)
    void uiDesignApi.listModels(controller.signal)
      .then(result => { setModels(result.models); setDefaultModelId(result.defaultModelId || 'auto') })
      .catch(() => {})
    return () => controller.abort()
  }, [refreshAll])

  React.useEffect(() => {
    if (documentId) setView('editor')
  }, [documentId])

  const activeDocument = React.useMemo(() => {
    if (documentId) return documents.find(d => d.id === documentId)
    return documents.find(d => d.status === 'active') ?? documents[0]
  }, [documents, documentId])

  // Poll while any design job or asset job is running (snappier cadence during multi-page batch streaming)
  const hasRunningJobs = React.useMemo(
    () => documents.some(d => d.jobs.some(j => j.status === 'running')) || assetJobs.some(j => j.status === 'running'),
    [documents, assetJobs],
  )
  const hasRunningMultiBatch = React.useMemo(
    () => documents.some(d => d.jobs.some(j => j.status === 'running' && j.strategy === 'multi-batch')),
    [documents],
  )
  React.useEffect(() => {
    if (!hasRunningJobs) return
    const timer = window.setInterval(() => {
      void refreshAll()
    }, hasRunningMultiBatch ? 1500 : 2500)
    return () => window.clearInterval(timer)
  }, [hasRunningJobs, hasRunningMultiBatch, refreshAll])

  const handleCreateBlank = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!newTitle.trim()) return
    setCreating(true)
    setError('')
    try {
      const created = await uiDesignApi.createDocument({
        title: newTitle.trim(),
        description: newDesc.trim(),
        ...(newStyleId ? { styleId: newStyleId } : {}),
      })
      setNewTitle('')
      setNewDesc('')
      setDocuments(prev => [created, ...prev])
      setNotice(`已创建设计稿「${created.title}」`)
      setView('editor')
      navigate(`/ui-design/${created.id}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '创建设计稿失败')
    } finally {
      setCreating(false)
    }
  }

  const handleCreateFromRequirement = async () => {
    if (!selectedReqKey) return
    const [projectId, revisionId] = selectedReqKey.split(':')
    if (!projectId || !revisionId) return
    setCreating(true)
    setError('')
    try {
      const created = await uiDesignApi.createDocumentFromRequirement({
        projectId,
        revisionId,
        ...(newStyleId ? { styleId: newStyleId } : {}),
      })
      setSelectedReqKey('')
      setDocuments(prev => [created, ...prev])
      setNotice(`已基于已确认需求创建设计稿「${created.title}」`)
      setView('editor')
      navigate(`/ui-design/${created.id}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '从需求创建设计稿失败')
    } finally {
      setCreating(false)
    }
  }

  const handleDuplicate = async (doc: UiDesignDocument) => {
    setError('')
    try {
      const copy = await uiDesignApi.duplicateDocument(doc.id)
      setDocuments(prev => [copy, ...prev])
      setNotice(`已复制为「${copy.title}」`)
      setView('editor')
      navigate(`/ui-design/${copy.id}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '复制设计稿失败')
    }
  }

  const handleToggleArchive = async (doc: UiDesignDocument) => {
    setError('')
    try {
      const nextStatus = doc.status === 'active' ? 'archived' : 'active'
      const updated = await uiDesignApi.setDocumentStatus(doc.id, doc.version, nextStatus)
      setDocuments(prev => prev.map(item => item.id === updated.id ? updated : item))
      setNotice(nextStatus === 'archived' ? `已归档「${doc.title}」` : `已恢复「${doc.title}」`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '更新状态失败')
    }
  }

  const sidebarDocs = React.useMemo(() => documents.filter(doc => {
    if (sidebarStatus !== 'all' && doc.status !== sidebarStatus) return false
    if (sidebarSearch.trim()) {
      const q = sidebarSearch.trim().toLowerCase()
      return doc.title.toLowerCase().includes(q) || doc.description.toLowerCase().includes(q)
    }
    return true
  }), [documents, sidebarStatus, sidebarSearch])

  const galleryDocs = React.useMemo(() => documents.filter(doc => {
    if (docStatus !== 'all' && doc.status !== docStatus) return false
    if (docSearch.trim()) {
      const q = docSearch.trim().toLowerCase()
      return doc.title.toLowerCase().includes(q) || doc.description.toLowerCase().includes(q)
    }
    return true
  }), [documents, docStatus, docSearch])

  React.useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const isEditorMode = !loading && view === 'editor' && Boolean(activeDocument)
  const pendingAssetCount = assetCandidates.filter(c => c.status === 'pending').length

  if (isEditorMode && activeDocument) {
    return <div className="workbench-shell ui-design-shell is-editor-mode">
      <div className="workbench-main ui-editor-main-shell">
        <DesignCanvasEditor
          document={activeDocument}
          documents={documents}
          styles={styles}
          assets={assets}
          models={models}
          defaultModelId={defaultModelId}
          connected={connected}
          notice={notice}
          error={error}
          pendingAssetCount={pendingAssetCount}
          onClearNotice={() => setNotice('')}
          onClearError={() => setError('')}
          onChangeView={nextView => {
            setView(nextView)
            if (nextView === 'documents') navigate('/ui-design')
          }}
          onSelectDocument={id => navigate(`/ui-design/${id}`)}
          onDocumentUpdated={updated => setDocuments(prev => prev.map(item => item.id === updated.id ? updated : item))}
          onError={setError}
          onNotice={setNotice}
        />
      </div>
    </div>
  }

  return <div className="workbench-shell ui-design-shell">
    <RecordSidebar
      ariaLabel="设计稿记录列表"
      heading="设计稿"
      count={documents.length}
      desktopCollapsed={sidebar.desktopCollapsed}
      mobileOpen={sidebar.mobileOpen}
      onCloseMobile={sidebar.closeMobile}
      triggerRef={sidebar.triggerRef}
      search={sidebarSearch}
      onSearchChange={setSidebarSearch}
      searchLabel="搜索设计稿记录"
      searchPlaceholder="搜索设计稿…"
      statusFilter={{
        label: '侧栏设计稿状态筛选',
        value: sidebarStatus,
        options: [
          { value: 'active', label: '进行中' },
          { value: 'archived', label: '已归档' },
          { value: 'all', label: '全部状态' },
        ],
        onChange: setSidebarStatus,
      }}
      primaryAction={
        <button type="button" className={view === 'documents' ? 'is-active' : ''} onClick={() => { setView('documents'); navigate('/ui-design'); sidebar.closeMobile() }}>
          <Plus size={15} aria-hidden="true" />
          <span>新建 / 全部设计稿</span>
        </button>
      }
      hasItems={sidebarDocs.length > 0}
      emptyText="暂无设计稿，点击上方新建或从已确认需求导入。"
    >
      {sidebarDocs.map(doc => {
        const runningJob = doc.jobs.find(j => j.status === 'running')
        const running = Boolean(runningJob)
        const pendingCand = doc.candidates.some(c => c.status === 'pending' && !c.inProgress)
        const tone = running ? 'running' : pendingCand ? 'warning' : doc.status === 'archived' ? 'neutral' : 'success'
        const selected = activeDocument?.id === doc.id && view === 'editor'
        const runningSummary = runningJob?.slots?.length
          ? `AI 并行生成中 (${runningJob.slots.filter(s => s.status === 'completed').length}/${runningJob.slots.length} 页)`
          : 'AI 生成中…'
        return <a
          key={doc.id}
          href={`/ui-design/${doc.id}`}
          className={`record-card${selected ? ' selected' : ''}`}
          aria-current={selected ? 'page' : undefined}
          onClick={event => {
            event.preventDefault()
            setView('editor')
            navigate(`/ui-design/${doc.id}`)
            sidebar.closeMobile()
          }}
        >
          <span className="record-card-dot" data-tone={tone} aria-hidden="true" />
          <div className="record-card-body">
            <div className="record-card-top">
              <strong>{doc.title}</strong>
              <span className="record-card-id">{doc.artboards.length} 屏</span>
            </div>
            <span className="record-card-meta">
              {running ? runningSummary : pendingCand ? '有候选稿待审查' : `v${doc.version} · ${doc.snapshots.length} 个快照`}
            </span>
          </div>
        </a>
      })}
    </RecordSidebar>

    <div className="workbench-main">
      <WorkbenchHeader
        moduleName="UI 设计工作室"
        currentTitle={view === 'editor' && activeDocument ? activeDocument.title : view === 'styles' ? '风格库' : view === 'assets' ? '资产库' : '设计稿总览'}
        sidebarOpen={sidebar.isOpen}
        onToggleSidebar={sidebar.toggleSidebar}
        sidebarToggleRef={sidebar.triggerRef}
        sidebarCount={documents.length}
        connected={connected}
        onError={setError}
      />

      <main className="ui-studio-main">
        <div className="workbench-view-bar ui-studio-nav-bar" role="region" aria-label="UI 设计工作室子视图">
          <div className="workbench-view-pills">
            <button type="button" className={`workbench-view-pill${view === 'documents' ? ' active' : ''}`} aria-pressed={view === 'documents'} onClick={() => setView('documents')}>
              <LayoutGrid size={15} aria-hidden="true" />
              <span>设计稿</span>
              <small>{documents.length}</small>
            </button>
            <button
              type="button"
              className={`workbench-view-pill${view === 'editor' ? ' active' : ''}`}
              aria-pressed={view === 'editor'}
              disabled={!activeDocument}
              onClick={() => setView('editor')}
            >
              <PenTool size={15} aria-hidden="true" />
              <span>编辑器</span>
              {activeDocument && <small>{activeDocument.artboards.length}</small>}
            </button>
            <button type="button" className={`workbench-view-pill${view === 'styles' ? ' active' : ''}`} aria-pressed={view === 'styles'} onClick={() => setView('styles')}>
              <Palette size={15} aria-hidden="true" />
              <span>风格库</span>
              <small>{styles.length}</small>
            </button>
            <button type="button" className={`workbench-view-pill${view === 'assets' ? ' active' : ''}`} aria-pressed={view === 'assets'} onClick={() => setView('assets')}>
              <Shapes size={15} aria-hidden="true" />
              <span>资产库</span>
              <small>{assets.length}{pendingAssetCount > 0 ? `+${pendingAssetCount}` : ''}</small>
            </button>
          </div>
        </div>

        {error && (
          <div className="error-banner ui-studio-banner" role="alert">
            <span>{error}</span>
            <button type="button" aria-label="关闭错误提示" onClick={() => setError('')}><X size={15} aria-hidden="true" /></button>
          </div>
        )}
        {notice && (
          <div className="ui-notice-banner" role="status">
            <span>{notice}</span>
            <button type="button" aria-label="关闭通知" onClick={() => setNotice('')}><X size={14} aria-hidden="true" /></button>
          </div>
        )}

        {loading ? (
          <div className="route-loading" role="status"><LoaderCircle className="spin" size={20} />正在加载 UI 设计工作室…</div>
        ) : view === 'styles' ? (
          <StyleLibraryPanel
            styles={styles}
            models={models}
            defaultModelId={defaultModelId}
            onRefresh={() => refreshAll()}
            onError={setError}
            onNotice={setNotice}
          />
        ) : view === 'assets' ? (
          <AssetLibraryPanel
            assets={assets}
            styles={styles}
            candidates={assetCandidates}
            assetJobs={assetJobs}
            models={models}
            defaultModelId={defaultModelId}
            onRefresh={() => refreshAll()}
            onError={setError}
            onNotice={setNotice}
          />
        ) : (
          <section className="ui-documents-overview" aria-label="设计稿管理">
            <div className="ui-overview-header">
              <div>
                <h1>UI 设计工作室</h1>
                <p className="heading-note">基于已维护的风格变量与版本化资产（图标、Logo、组件库），以多画板画布生成、编辑并交付可信 UI 设计稿。</p>
              </div>
            </div>

            <div className="ui-create-cards">
              <form className="ui-create-card" onSubmit={handleCreateBlank}>
                <div className="ui-create-card-head">
                  <Sparkles size={16} aria-hidden="true" />
                  <h2>新建设计稿</h2>
                </div>
                <div className="ui-form-grid">
                  <div className="ui-field">
                    <label htmlFor="new-doc-title">设计稿名称</label>
                    <input id="new-doc-title" type="text" required value={newTitle} placeholder="如：订单列表与详情改版" onChange={e => setNewTitle(e.target.value)} />
                  </div>
                  <div className="ui-field">
                    <span className="ui-field-caption">绑定初始风格</span>
                    <FilterSelect
                      label="初始设计风格"
                      value={newStyleId}
                      options={styles.filter(s => s.status === 'active').map(s => ({
                        value: s.id,
                        label: `${s.name} (v${s.latestVersionNumber})`,
                      }))}
                      onChange={setNewStyleId}
                    />
                  </div>
                  <div className="ui-field ui-field-wide">
                    <label htmlFor="new-doc-desc">设计目标与场景说明（可选，将预填至 AI 生成提示词）</label>
                    <input id="new-doc-desc" type="text" value={newDesc} placeholder="例如：运营后台订单列表，需包含指标概览、筛选搜索、空态和加载态" onChange={e => setNewDesc(e.target.value)} />
                  </div>
                </div>
                <button type="submit" className="primary-button ui-compact-btn" disabled={creating || !styles.length}>
                  <Plus size={15} aria-hidden="true" />
                  <span>创建并进入画布编辑器</span>
                </button>
              </form>

              <div className="ui-create-card">
                <div className="ui-create-card-head">
                  <FileText size={16} aria-hidden="true" />
                  <h2>从已确认需求导入</h2>
                </div>
                <p className="ui-muted-note">复用「需求与设计」中已人工确认 PRD 的修订，自动带入业务目标与需求清单。</p>
                {requirementSources.length > 0 ? (
                  <div className="ui-req-import-controls">
                    <FilterSelect
                      label="选择已确认需求修订"
                      value={selectedReqKey}
                      options={requirementSources.map(src => ({
                        value: `${src.projectId}:${src.revisionId}`,
                        label: `${src.title} (${src.requirementCount} 项需求)`,
                        description: src.summary.slice(0, 72),
                      }))}
                      onChange={setSelectedReqKey}
                    />
                    <button type="button" className="ui-secondary-btn" disabled={creating || !selectedReqKey} onClick={() => void handleCreateFromRequirement()}>
                      <FolderKanban size={15} aria-hidden="true" />
                      <span>基于所选需求创建设计稿</span>
                    </button>
                  </div>
                ) : (
                  <p className="ui-empty-hint">暂无已人工确认 PRD 的需求修订；可先在「需求与设计」确认 PRD，或直接新建空白设计稿。</p>
                )}
              </div>
            </div>

            <div className="ui-gallery-filter-bar">
              <div className="ui-search-field">
                <Search size={15} aria-hidden="true" />
                <input type="search" aria-label="筛选设计稿" value={docSearch} placeholder="按名称或说明搜索设计稿…" onChange={e => setDocSearch(e.target.value)} />
              </div>
              <FilterSelect
                label="设计稿状态筛选"
                value={docStatus}
                options={[
                  { value: 'active', label: '进行中' },
                  { value: 'archived', label: '已归档' },
                  { value: 'all', label: '全部设计稿' },
                ]}
                onChange={setDocStatus}
              />
              <span className="ui-result-count">共 {galleryDocs.length} 份设计稿</span>
            </div>

            <div className="ui-doc-gallery">
              {galleryDocs.length === 0 && <p className="ui-empty-hint">暂无匹配设计稿，请在上方新建第一份设计稿。</p>}
              {galleryDocs.map(doc => {
                const { style, version } = resolveStyleVersion(styles, doc.styleRef)
                const pendingCount = doc.candidates.filter(c => c.status === 'pending').length
                return <article key={doc.id} className="ui-doc-card">
                  <div className="ui-doc-card-head">
                    <div>
                      <h3>{doc.title}</h3>
                      <span className="ui-doc-meta">
                        <Layers size={13} aria-hidden="true" /> {doc.artboards.length} 张画板 · 风格：{style?.name ?? '未知'} v{version?.versionNumber ?? '?'}
                      </span>
                    </div>
                    {pendingCount > 0 && <span className="ui-candidate-pill">{pendingCount} 份待审候选</span>}
                  </div>
                  <p className="ui-doc-desc">{doc.description || '无描述'}</p>
                  <div className="ui-doc-card-foot">
                    <button
                      type="button"
                      className="primary-button ui-compact-btn"
                      onClick={() => { setView('editor'); navigate(`/ui-design/${doc.id}`) }}
                    >
                      <PenTool size={14} aria-hidden="true" />
                      <span>打开画布</span>
                    </button>
                    <button type="button" className="ui-secondary-btn" onClick={() => void handleDuplicate(doc)}>
                      <Copy size={14} aria-hidden="true" />
                      <span>复制</span>
                    </button>
                    <button type="button" className="ui-secondary-btn" onClick={() => void handleToggleArchive(doc)}>
                      {doc.status === 'active' ? <Archive size={14} aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}
                      <span>{doc.status === 'active' ? '归档' : '恢复'}</span>
                    </button>
                  </div>
                </article>
              })}
            </div>
          </section>
        )}
      </main>
    </div>
  </div>
}
