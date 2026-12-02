import { NavLink, Outlet, useLocation, useParams } from 'react-router'

import { Icon } from '@/components/unit/Icon'
import { globeIcon, psBranch, settingsIcon, shieldCheckIcon } from '@/config/icons'
import type { IconComponent } from '@/config/icons'
import { PermissionCode, Role, hasPermission } from '@/config/uac'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { useT } from '@/i18n'
import NotFound from '@/pages/NotFound'

type RepoSettingTabKey = 'general' | 'branch' | 'webhook' | 'advanced'

interface RepoSettingNavItem {
  key: RepoSettingTabKey
  labelKey: string
  segment: string
  icon: IconComponent
}

const ITEMS: ReadonlyArray<RepoSettingNavItem> = [
  { key: 'general', labelKey: 'label.basicInfo', segment: 'general', icon: settingsIcon },
  { key: 'branch', labelKey: 'repo.settingsBranch', segment: 'branch', icon: psBranch },
  { key: 'webhook', labelKey: 'label.webhook_pl', segment: 'webhook', icon: globeIcon },
  { key: 'advanced', labelKey: 'label.advanced', segment: 'advanced', icon: shieldCheckIcon },
]

function activeSettingKey(pathname: string): RepoSettingTabKey {
  if (/\/settings\/branch(\/|$)/i.test(pathname)) return 'branch'
  if (/\/settings\/webhook(\/|$)/i.test(pathname)) return 'webhook'
  if (/\/settings\/advanced(\/|$)/i.test(pathname)) return 'advanced'
  return 'general'
}

/**
 * 仓库设置外壳（对齐 DESIGN.md §6 G11：左 200px 粘性锚点导航面板 + 右侧设置纸页）。
 *
 * 找回 v5 移除仓库全局左侧栏后断链的「分支保护 / Webhook / 高级设置」三个入口，
 * 并统一拦截无仓库管理权限的直接 URL 访问（不暴露越权表单）。
 */
export function RepoSettingsLayout() {
  const t = useT()
  const { pathname } = useLocation()
  const { groupName, repositoryName } = useParams()
  const { summary, loading } = useRepository()

  if (!loading && summary) {
    const canManage =
      hasPermission(summary.role, PermissionCode.REPO_CHANGE_INFO) ||
      summary.role >= Role.MAINTAINER
    if (!canManage) {
      return <NotFound />
    }
  }

  const active = activeSettingKey(pathname)
  const base = `/${groupName}/${repositoryName}/settings`

  return (
    <div className="page settings-page repo-settings-page">
      <aside className="settings-nav">
        <nav className="settings-nav__list" aria-label={t('menu.setting_pl')}>
          {ITEMS.map((item) => (
            <NavLink
              key={item.key}
              to={`${base}/${item.segment}`}
              className={
                item.key === active
                  ? 'settings-nav__item settings-nav__item--active'
                  : 'settings-nav__item'
              }
              aria-current={item.key === active ? 'page' : undefined}
            >
              <Icon icon={item.icon} size={15} className="settings-nav__icon" />
              <span>{t(item.labelKey)}</span>
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="settings-page__main">
        <Outlet />
      </div>
    </div>
  )
}
