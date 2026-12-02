import { NavLink, Outlet, useLocation, useParams } from 'react-router'

import { PageLoading } from '@/components/unit/Loading'
import { RepositoryHeader } from '@/components/view/unit/RepositoryHeader'
import { PermissionCode, Role, hasPermission } from '@/config/uac'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { RepositoryProvider, useRepository } from '@/features/repository/RepositoryProvider'
import { useT } from '@/i18n'
import NotFound from '@/pages/NotFound'

/** 仓库页内一级 Tabs（v5 §7.4 RepoHeader Tabs 行）：代码｜提交｜分支｜标签｜合并请求｜成员｜动态｜设置。 */
type RepoTabKey =
  | 'files'
  | 'commits'
  | 'branches'
  | 'tags'
  | 'mergerequests'
  | 'members'
  | 'activities'
  | 'settings'

function escapeRegex(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function RepositoryFrame() {
  const { summary, config, loading, notFound } = useRepository()
  const { user, repositories } = useAppData()

  if (notFound) {
    return <NotFound />
  }
  if (loading && !config) {
    return <PageLoading />
  }

  // fork 来源：config.repository.forkFrom 是源仓库主键，从全局列表里反查。
  const forkSource = repositories.find((item) => item.id === config?.repository.forkFrom) ?? null
  const role = summary?.role ?? Role.NO_PERMISSION
  const canManageRepo =
    hasPermission(role, PermissionCode.REPO_CHANGE_INFO) || role >= Role.MAINTAINER

  return (
    <div className="repo-page">
      {config ? (
        <RepositoryHeader config={config} user={user} forkSource={forkSource}>
          <RepoTabs config={config} canManageRepo={canManageRepo} />
        </RepositoryHeader>
      ) : null}
      <Outlet />
    </div>
  )
}

/** v5 §7.4：仓库内一级导航 = RepoHeader 底部的下划线 Tabs（支持窄屏横向滚动，无权用户不显示设置）。 */
function RepoTabs({
  config,
  canManageRepo,
}: {
  config: NonNullable<ReturnType<typeof useRepository>['config']>
  canManageRepo: boolean
}) {
  const t = useT()
  const { pathname } = useLocation()
  const repositoryPath = `/${config.group.name}/${config.repository.name}`
  const active = useRepoTab(repositoryPath, pathname)

  const aliveMemberCount = (config.members ?? []).filter((m) => !m.deleteFlag).length

  const tabs: Array<{ key: RepoTabKey; label: string; to: string; count?: number }> = [
    { key: 'files', label: t('menu.file_pl'), to: repositoryPath },
    { key: 'commits', label: t('menu.commit_pl'), to: `${repositoryPath}/commits` },
    {
      key: 'branches',
      label: t('menu.branch_pl'),
      to: `${repositoryPath}/branches`,
      count: config.branches?.length || undefined,
    },
    {
      key: 'tags',
      label: t('menu.tag_pl'),
      to: `${repositoryPath}/tags`,
      count: config.tags?.length || undefined,
    },
    {
      key: 'mergerequests',
      label: t('menu.mergeRequest_pl'),
      to: `${repositoryPath}/mergerequests`,
      count: config.repository.mergeRequestCount.open,
    },
    {
      key: 'members',
      label: t('menu.member_pl'),
      to: `${repositoryPath}/members`,
      count: aliveMemberCount || undefined,
    },
    { key: 'activities', label: t('menu.activity_pl'), to: `${repositoryPath}/activities` },
    ...(canManageRepo
      ? [{ key: 'settings' as const, label: t('menu.setting_pl'), to: `${repositoryPath}/settings` }]
      : []),
  ]

  return (
    <nav className="cf-tabs repo-tabs">
      {tabs.map((tab) => (
        <NavLink
          key={tab.key}
          to={tab.to}
          className={tab.key === active ? 'cf-tab cf-tab--active' : 'cf-tab'}
          aria-current={tab.key === active ? 'page' : undefined}
        >
          {tab.label}
          {tab.count !== undefined ? <span className="cf-tab__count">{tab.count}</span> : null}
        </NavLink>
      ))}
    </nav>
  )
}

/** 兼容仓库根路径、单条提交详情 `/commit/:hash` 及各子页路径。 */
function useRepoTab(repositoryPath: string, pathname: string): RepoTabKey {
  const base = escapeRegex(repositoryPath)
  if (new RegExp(`^${base}/commits?(/|$)`, 'i').test(pathname)) return 'commits'
  if (new RegExp(`^${base}/branches(/|$)`, 'i').test(pathname)) return 'branches'
  if (new RegExp(`^${base}/tags(/|$)`, 'i').test(pathname)) return 'tags'
  if (new RegExp(`^${base}/mergerequests(/|$)`, 'i').test(pathname)) return 'mergerequests'
  if (new RegExp(`^${base}/members(/|$)`, 'i').test(pathname)) return 'members'
  if (new RegExp(`^${base}/activities(/|$)`, 'i').test(pathname)) return 'activities'
  if (new RegExp(`^${base}/settings(/|$)`, 'i').test(pathname)) return 'settings'
  return 'files'
}

export function RepositoryLayout() {
  const { groupName, repositoryName } = useParams()

  return (
    <RepositoryProvider groupName={groupName} repositoryName={repositoryName}>
      <RepositoryFrame />
    </RepositoryProvider>
  )
}
