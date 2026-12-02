import { useEffect, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'

import { closeIcon, plMenuCollapse } from '@/config/icons'
import { platformNavGroups } from '@/config/platformNav'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { cn } from '@/helpers/cn'
import { useT } from '@/i18n'
import { Icon } from '@/components/unit/Icon'


const RAIL_STORAGE_KEY = 'codefever.rail.collapsed'

export interface PlatformSidebarProps {
  /** ≤819px 抽屉模式下是否展开。 */
  mobileOpen?: boolean
  /** 关闭移动端侧滑抽屉。 */
  onCloseMobile?: () => void
}

/**
 * 平台级侧栏（v5 DESIGN.md §4.1：悬浮玻璃面板 + 响应式三态）。
 *
 * - ≥1200px：可手动展开（224px）或收起（72px），状态持久化至 localStorage；
 * - 820–1199px：CSS 自动收起为 72px 图标栏，不遮挡主画布；
 * - ≤819px：收进左侧抽屉，由顶栏汉堡按钮唤起，点击遮罩 / 导航项 / Esc 关闭。
 */
export function PlatformSidebar({ mobileOpen = false, onCloseMobile }: PlatformSidebarProps) {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAppData()
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(RAIL_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    try {
      window.localStorage.setItem(RAIL_STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
      /* localStorage 不可用时忽略：只影响下次是否记住折叠状态 */
    }
    document.documentElement.dataset.rail = collapsed ? 'collapsed' : 'expanded'
    return () => {
      delete document.documentElement.dataset.rail
    }
  }, [collapsed])

  const groups = platformNavGroups().map((group) => ({
    ...group,
    // 「管理」按账号权限门控（CurrentUser.admin 以服务端返回为准）。
    entries: group.titleKey === 'nav.admin' && !user?.admin ? [] : group.entries,
  }))

  return (
    <>
      {mobileOpen ? (
        <div
          className="cf-rail-backdrop"
          aria-hidden="true"
          onClick={onCloseMobile}
        />
      ) : null}
      <aside
        className={cn(
          'cf-rail',
          collapsed && 'cf-rail--collapsed',
          mobileOpen && 'cf-rail--mobile-open',
        )}
      >
        <div className="cf-rail__head">
          <button
            type="button"
            className="cf-rail__brand"
            onClick={() => {
              onCloseMobile?.()
              navigate('/repositories')
            }}
          >
            <span className="cf-rail__mark" aria-hidden="true">
              <i /><i /><i /><i />
            </span>
            <span className="cf-rail__brand-name">CodeFever</span>
          </button>
          <button
            type="button"
            className="cf-rail__mobile-close"
            aria-label={t('nav.closeMenu')}
            onClick={onCloseMobile}
          >
            <Icon icon={closeIcon} size={18} />
          </button>
        </div>

        <nav className="cf-rail__nav">
          {groups.map((group) =>
            group.entries.length ? (
              <div key={group.titleKey} className="cf-rail__group">
                <div className="cf-rail__group-title">{t(group.titleKey)}</div>
                {group.entries.map((entry) => {
                  const active = entry.active(location.pathname)
                  const label = t(entry.labelKey)
                  return (
                    <NavLink
                      key={entry.to}
                      to={entry.to}
                      title={label}
                      onClick={onCloseMobile}
                      className={active ? 'cf-rail__item cf-rail__item--active' : 'cf-rail__item'}
                      aria-current={active ? 'page' : undefined}
                    >
                      <Icon icon={entry.icon} size={18} />
                      <span className="cf-rail__label">{label}</span>
                    </NavLink>
                  )
                })}
              </div>
            ) : null,
          )}
        </nav>

        <button
          type="button"
          className="cf-rail__collapse"
          title={collapsed ? t('nav.expandRail') : t('nav.collapseRail')}
          aria-label={collapsed ? t('nav.expandRail') : t('nav.collapseRail')}
          onClick={() => setCollapsed((value) => !value)}
        >
          <Icon icon={plMenuCollapse} size={16} className={collapsed ? 'cf-rail__collapse-icon--flip' : undefined} />
          <span className="cf-rail__label">{t('nav.collapseRail')}</span>
        </button>
      </aside>
    </>
  )
}
