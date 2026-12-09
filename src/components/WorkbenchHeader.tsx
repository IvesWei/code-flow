import * as React from 'react'
import { LogOut, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useAuth } from '../features/auth/auth-session'

export interface WorkbenchHeaderProps {
  moduleName: string
  moduleHref?: string
  currentTitle?: string
  sidebarOpen?: boolean
  onToggleSidebar?: () => void
  sidebarToggleRef?: React.RefObject<HTMLButtonElement | null>
  sidebarCount?: number
  relations?: React.ReactNode
  actions?: React.ReactNode
  connected?: boolean
  className?: string
  onFollowHref?: (event: React.MouseEvent<HTMLAnchorElement>, href: string) => void
  onError?: (message: string) => void
}

export function WorkbenchHeader({
  moduleName,
  currentTitle,
  sidebarOpen,
  onToggleSidebar,
  sidebarToggleRef,
  sidebarCount,
  relations,
  actions,
  connected,
  className = '',
  onError,
}: WorkbenchHeaderProps) {
  const { auth, logout } = useAuth()
  async function handleLogout() {
    try {
      await logout()
    } catch (caught) {
      onError?.(caught instanceof Error ? caught.message : '退出失败')
    }
  }
  return <header className={`workbench-header${className ? ` ${className}` : ''}`}>
    <div className="workbench-header-left">
      {onToggleSidebar && <button
        ref={sidebarToggleRef}
        type="button"
        className="workbench-sidebar-toggle"
        aria-expanded={sidebarOpen}
        aria-label={sidebarOpen ? '收起记录列表' : '展开记录列表'}
        title={sidebarOpen ? '收起记录列表' : '展开记录列表'}
        onClick={onToggleSidebar}
      >
        {sidebarOpen ? <PanelLeftClose size={16} aria-hidden="true" /> : <PanelLeftOpen size={16} aria-hidden="true" />}
        <span className="workbench-sidebar-toggle-text">记录{typeof sidebarCount === 'number' ? ` ${sidebarCount}` : ''}</span>
      </button>}
      <nav className="workbench-breadcrumb" aria-label="当前位置">
        <span className="workbench-module-name">{moduleName}</span>
        {currentTitle && <>
          <span className="workbench-crumb-sep" aria-hidden="true">/</span>
          <span className="workbench-crumb-current" title={currentTitle}>{currentTitle}</span>
        </>}
      </nav>
      {relations && <div className="workbench-relations">{relations}</div>}
    </div>
    <div className="workbench-header-right">
      {actions}
      {connected !== undefined && <span className="workbench-connection-pill" data-online={connected || undefined} title={connected ? '本地服务已连接' : '无法连接后台服务'}>
        <span className={`connection-dot${connected ? '' : ' offline'}`} aria-hidden="true" />
        <span>{connected ? '服务在线' : '连接中断'}</span>
      </span>}
      {auth?.authenticated ? <button type="button" className="workbench-auth-button auth-button" onClick={() => void handleLogout()} title="点击退出 GitHub 登录">
        <span className="workbench-auth-dot" aria-hidden="true" />
        <span>{auth.login || 'GitHub'} · 已登录</span>
        <LogOut size={14} aria-hidden="true" />
      </button> : auth && !auth.configured ? <span className="workbench-auth-status testing-auth" role="status">登录尚未配置</span> : <a className="workbench-auth-link testing-auth" href="/api/auth/start">登录 Copilot</a>}
    </div>
  </header>
}
