import { Archive, ClipboardList, Code2, FileText, Palette, Play } from 'lucide-react'
import { useLocation } from 'react-router-dom'

const workflowFeatures = [
  { id: 'requirements', step: '01', label: '需求与设计', href: '/requirements', icon: FileText },
  { id: 'ui-design', step: '02', label: 'UI 设计', href: '/ui-design', icon: Palette },
  { id: 'coding', step: '03', label: '代码开发', href: '/', icon: Code2 },
  { id: 'planning', step: '04', label: '用例规划', href: '/planning', icon: ClipboardList },
  { id: 'execution', step: '05', label: '用例执行', href: '/execution', icon: Play },
] as const

const archiveFeatures = [
  { id: 'automation', label: '历史自测', href: '/?automation=overview', icon: Archive },
] as const

export function FeatureMenu() {
  const location = useLocation()
  const query = new URLSearchParams(location.search)
  const current = /^\/requirements(?:\/[^/]+)?$/.test(location.pathname) ? 'requirements'
    : /^\/ui-design(?:\/[^/]+)?$/.test(location.pathname) ? 'ui-design'
    : location.pathname === '/planning' ? 'planning' : location.pathname === '/execution' ? 'execution'
    : location.pathname === '/' ? query.get('view') || (query.has('automation') ? 'automation' : 'coding') : undefined
  return <aside className="feature-rail">
    <a className="feature-brand" href="/" aria-label="Code/Flow 工作台" title="Code/Flow 工作台">
      <span className="feature-brand-mark" aria-hidden="true"><Code2 size={18} /></span>
      <span className="feature-brand-copy"><strong>CODE/FLOW</strong><small>研发协同工作台</small></span>
    </a>
    <nav className="feature-menu" aria-label="功能菜单">
      <div className="feature-menu-group">
        <span className="feature-group-caption" aria-hidden="true">研发闭环</span>
        {workflowFeatures.map(({ id, step, label, href, icon: Icon }) => <a key={id} href={href} aria-label={label} aria-current={current === id ? 'page' : undefined}>
          <Icon size={19} aria-hidden="true" />
          <span className="feature-label">{label}</span>
          <span className="feature-step" aria-hidden="true">{step}</span>
          <span className="feature-tooltip" role="tooltip">{label}</span>
        </a>)}
      </div>
      <div className="feature-menu-archive">
        <span className="feature-group-caption" aria-hidden="true">归档记录</span>
        {archiveFeatures.map(({ id, label, href, icon: Icon }) => <a key={id} href={href} aria-label={label} aria-current={current === id ? 'page' : undefined}>
          <Icon size={18} aria-hidden="true" />
          <span className="feature-label">{label}</span>
          <span className="feature-archive-tag" aria-hidden="true">只读</span>
          <span className="feature-tooltip" role="tooltip">{label}</span>
        </a>)}
      </div>
    </nav>
  </aside>
}