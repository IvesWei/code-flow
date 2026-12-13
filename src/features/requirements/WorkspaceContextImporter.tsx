import * as React from 'react'
import { ChevronDown, Database, Download, LoaderCircle, RefreshCw } from 'lucide-react'
import type {
  RequirementContextCatalog,
  RequirementContextCatalogItem,
  RequirementContextSourceKind,
} from '../../../shared/requirements'
import { FilterSelect } from '../../components/FilterSelect'

interface WorkspaceContextImporterProps {
  disabled: boolean
  loadCatalog: (signal: AbortSignal) => Promise<RequirementContextCatalog>
  onImport: (payload: {
    kind: RequirementContextSourceKind
    targetId: string
    revisionId?: string
    snapshotId?: string
  }) => Promise<void>
}

const kindOptions: { value: RequirementContextSourceKind; label: string }[] = [
  { value: 'requirement-prd', label: '已确认 PRD（其他需求项目）' },
  { value: 'ui-design', label: 'UI 设计工作室设计稿' },
  { value: 'testing-package', label: '用例规划已发布用例包' },
]

export function WorkspaceContextImporter({ disabled, loadCatalog, onImport }: WorkspaceContextImporterProps) {
  const [open, setOpen] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [importing, setImporting] = React.useState(false)
  const [catalog, setCatalog] = React.useState<RequirementContextCatalog>()
  const [kind, setKind] = React.useState<RequirementContextSourceKind>('requirement-prd')
  const [targetId, setTargetId] = React.useState('')
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')

  const itemsForKind = React.useCallback((cat: RequirementContextCatalog | undefined, selectedKind: RequirementContextSourceKind): RequirementContextCatalogItem[] => {
    if (!cat) return []
    if (selectedKind === 'requirement-prd') return cat.requirementPrds
    if (selectedKind === 'ui-design') return cat.uiDesigns
    return cat.testingPackages
  }, [])

  const fetchCatalog = React.useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const result = await loadCatalog(signal ?? new AbortController().signal)
      if (signal?.aborted) return
      setCatalog(result)
      const firstAvailableKind: RequirementContextSourceKind = result.requirementPrds.length
        ? 'requirement-prd'
        : result.uiDesigns.length
          ? 'ui-design'
          : result.testingPackages.length
            ? 'testing-package'
            : kind
      setKind(prev => itemsForKind(result, prev).length ? prev : firstAvailableKind)
      const initialList = itemsForKind(result, itemsForKind(result, kind).length ? kind : firstAvailableKind)
      setTargetId(prev => initialList.some(item => item.id === prev) ? prev : (initialList[0]?.id ?? ''))
    } catch (caught) {
      if (!signal?.aborted) setError(caught instanceof Error ? caught.message : '无法读取站内上下文目录')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [loadCatalog, itemsForKind, kind])

  const handleToggle = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (nextOpen && !catalog && !loading) {
      void fetchCatalog()
    }
  }

  const activeItems = itemsForKind(catalog, kind)
  const selectedItem = activeItems.find(item => item.id === targetId) ?? activeItems[0]

  const handleKindChange = (nextKind: string) => {
    const typed = nextKind as RequirementContextSourceKind
    setKind(typed)
    setNotice('')
    const list = itemsForKind(catalog, typed)
    setTargetId(list[0]?.id ?? '')
  }

  const handleImport = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selectedItem || disabled || importing) return
    setImporting(true)
    setError('')
    setNotice('')
    try {
      await onImport({
        kind: selectedItem.kind,
        targetId: selectedItem.id,
        ...(selectedItem.revisionId ? { revisionId: selectedItem.revisionId } : {}),
        ...(selectedItem.snapshotId ? { snapshotId: selectedItem.snapshotId } : {}),
      })
      setNotice(`已导入「${selectedItem.title}」为只读上下文资料`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '导入站内上下文失败')
    } finally {
      setImporting(false)
    }
  }

  return <details
    className="requirements-source-additions requirements-context-importer"
    open={open}
    onToggle={event => handleToggle(event.currentTarget.open)}
  >
    <summary>
      <Database size={15} aria-hidden="true" />
      <span>引入站内已有上下文（历史 PRD / UI 设计稿 / 用例包）</span>
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    <form className="requirements-context-form" onSubmit={handleImport}>
      <p className="requirements-card-description">
        将工作台内已沉淀的确认 PRD、UI 设计规范或已发布用例包序列化为不可变只读参考快照，无需重复粘贴背景。
      </p>
      <fieldset disabled={disabled || loading || importing}>
      <div className="requirements-context-grid">
        <div className="prd-online-field">
          <span className="prd-field-caption">站内资产类型</span>
          <FilterSelect
            label="站内上下文类型"
            value={kind}
            options={kindOptions}
            onChange={handleKindChange}
          />
        </div>
        <div className="prd-online-field">
          <span className="prd-field-caption">选择引用对象</span>
          {activeItems.length > 0 ? (
            <FilterSelect
              label="站内上下文条目"
              value={selectedItem?.id ?? ''}
              options={activeItems.map(item => ({ value: item.id, label: `${item.title}（${item.subtitle}）` }))}
              onChange={setTargetId}
            />
          ) : (
            <p className="requirements-context-empty" role="status">
              {loading ? '正在加载站内可用资产…' : '当前分类暂无可引用的站内资产'}
            </p>
          )}
        </div>
      </div>
      </fieldset>

      <div className="requirements-toolbar requirements-compact-actions">
        <button
          type="submit"
          className="requirements-primary-action"
          disabled={disabled || loading || importing || !selectedItem}
        >
          {importing ? <LoaderCircle size={14} className="requirements-spinner" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
          <span>{importing ? '正在导入…' : '导入为需求资料'}</span>
        </button>
        <button
          type="button"
          disabled={loading || importing}
          onClick={() => void fetchCatalog()}
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span>刷新目录</span>
        </button>
      </div>

      {notice && <p className="requirements-preview-status" role="status">{notice}</p>}
      {error && <p className="requirements-error" role="alert">{error}</p>}
    </form>
  </details>
}
