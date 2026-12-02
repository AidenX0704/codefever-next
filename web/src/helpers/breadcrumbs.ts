import type { Group, RepositoryListItem } from '@/api/types'
import { PermissionCode, Role, hasPermission } from '@/config/uac'

export interface BreadcrumbItem {
  key: string
  label: string
  to?: string
  mono?: boolean
}

export interface RouteContextInfo {
  scope: 'repo' | 'group' | 'global'
  groupName?: string
  groupDisplayName?: string
  repositoryName?: string
  repositoryDisplayName?: string
  canCreateRepoInGroup?: boolean
  canWriteRepo?: boolean
}

const RESERVED_ROOTS = new Set([
  'repositories',
  'groups',
  'mergerequests',
  'settings',
  'admin',
  'user',
  'doc',
])

function splitSegments(pathname: string): string[] {
  return pathname
    .split('/')
    .filter(Boolean)
    .map((seg) => {
      try {
        return decodeURIComponent(seg)
      } catch {
        return seg
      }
    })
}

/**
 * 解析当前路径所处的仓库或仓库组上下文（供顶栏 `+ 新建` 菜单与面包屑共用）。
 */
export function resolveRouteContext(
  pathname: string,
  groups: ReadonlyArray<Group>,
  repositories: ReadonlyArray<RepositoryListItem>,
): RouteContextInfo {
  const segs = splitSegments(pathname)

  if (segs[0] === 'groups' && segs[1] && segs[1] !== 'new') {
    const groupName = segs[1]
    const group = groups.find((item) => item.name === groupName)
    return {
      scope: 'group',
      groupName,
      groupDisplayName: group?.displayName || groupName,
      canCreateRepoInGroup: group ? hasPermission(group.role, PermissionCode.GROUP_CREATE_REPO) : true,
    }
  }

  if (segs.length >= 2 && !RESERVED_ROOTS.has(segs[0])) {
    const [groupName, repositoryName] = segs
    const repo = repositories.find(
      (item) => item.group.name === groupName && item.name === repositoryName,
    )
    const group = repo?.group ?? groups.find((item) => item.name === groupName)
    return {
      scope: 'repo',
      groupName,
      groupDisplayName: group?.displayName || groupName,
      repositoryName,
      repositoryDisplayName: repo?.displayName || repositoryName,
      canWriteRepo: repo ? repo.role >= Role.DEVELOPER : true,
    }
  }

  return { scope: 'global' }
}

/**
 * 将当前 URL 转换为顶栏多级可点击面包屑（DESIGN.md §4.3）。
 */
export function resolveBreadcrumbs(
  pathname: string,
  options: {
    groups: ReadonlyArray<Group>
    repositories: ReadonlyArray<RepositoryListItem>
    t: (key: string, params?: Record<string, string | number>) => string
  },
): BreadcrumbItem[] {
  const { groups, repositories, t } = options
  const segs = splitSegments(pathname)

  if (segs.length === 0 || (segs[0] === 'repositories' && segs.length === 1)) {
    return [{ key: 'repositories', label: t('label.repository') }]
  }

  if (segs[0] === 'repositories') {
    if (segs[1] === 'new') {
      return [
        { key: 'repositories', label: t('label.repository'), to: '/repositories' },
        { key: 'new-repo', label: t('label.newRepository') },
      ]
    }
    if (segs[1] === 'fork' && segs[2]) {
      const source = repositories.find((item) => item.id === segs[2])
      if (source) {
        return [
          { key: 'repositories', label: t('label.repository'), to: '/repositories' },
          {
            key: 'source',
            label: `${source.group.displayName} / ${source.displayName}`,
            to: `/${source.group.name}/${source.name}`,
          },
          { key: 'fork', label: t('label.fork') },
        ]
      }
      return [
        { key: 'repositories', label: t('label.repository'), to: '/repositories' },
        { key: 'fork', label: t('label.fork') },
      ]
    }
    return [{ key: 'repositories', label: t('label.repository') }]
  }

  if (segs[0] === 'groups') {
    if (segs.length === 1) {
      return [{ key: 'groups', label: t('label.group') }]
    }
    if (segs[1] === 'new') {
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'new-group', label: t('label.newGroup') },
      ]
    }
    const groupName = segs[1]
    const group = groups.find((item) => item.name === groupName)
    const groupLabel = group?.displayName || groupName
    const groupBase = `/groups/${encodeURIComponent(groupName)}/repositories`
    const sub = segs[2] ?? 'repositories'

    if (sub === 'repositories' && segs[3] === 'new') {
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'group', label: groupLabel, to: groupBase },
        { key: 'new-repo', label: t('label.newRepository') },
      ]
    }
    if (sub === 'repositories') {
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'group', label: groupLabel },
      ]
    }
    if (sub === 'mergerequests' && segs[3] === 'new') {
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'group', label: groupLabel, to: groupBase },
        { key: 'mrs', label: t('label.mergeRequest_pl'), to: `/groups/${encodeURIComponent(groupName)}/mergerequests` },
        { key: 'new-mr', label: t('label.createMergeRequest') },
      ]
    }
    if (sub === 'mergerequests') {
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'group', label: groupLabel, to: groupBase },
        { key: 'mrs', label: t('label.mergeRequest_pl') },
      ]
    }
    if (sub === 'members') {
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'group', label: groupLabel, to: groupBase },
        { key: 'members', label: t('menu.member_pl') },
      ]
    }
    if (sub === 'activities') {
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'group', label: groupLabel, to: groupBase },
        { key: 'activities', label: t('menu.activity_pl') },
      ]
    }
    if (sub === 'settings') {
      const settingLabel = segs[3] === 'advanced' ? t('group.settingsAdvanced') : t('group.settingsGeneral')
      return [
        { key: 'groups', label: t('label.group'), to: '/groups' },
        { key: 'group', label: groupLabel, to: groupBase },
        { key: 'settings', label: settingLabel },
      ]
    }
    return [
      { key: 'groups', label: t('label.group'), to: '/groups' },
      { key: 'group', label: groupLabel },
    ]
  }

  if (segs[0] === 'mergerequests') {
    if (segs[1] === 'new') {
      return [
        { key: 'mrs', label: t('label.mergeRequest'), to: '/mergerequests' },
        { key: 'new-mr', label: t('label.createMergeRequest') },
      ]
    }
    return [{ key: 'mrs', label: t('label.mergeRequest') }]
  }

  if (segs[0] === 'settings') {
    const sub = segs[1] ?? 'profile'
    const labelMap: Record<string, string> = {
      profile: t('menu.profile'),
      sshkey: t('menu.SSHKey_pl'),
      notification: t('menu.notification'),
      tokens: t('tokens.title'),
      appearance: t('appearance.title'),
    }
    return [
      { key: 'settings', label: t('nav.personalSettings'), to: '/settings/profile' },
      { key: `settings-${sub}`, label: labelMap[sub] ?? t('menu.profile') },
    ]
  }

  if (segs[0] === 'admin') {
    const sub = segs[1] ?? 'dashboard'
    if (sub === 'dashboard') {
      return [{ key: 'admin', label: t('label.adminArea') }]
    }
    const labelMap: Record<string, string> = {
      users: t('menu.user_pl'),
      groups: t('label.group_pl'),
      repositories: t('label.repository_pl'),
      import: t('nav.adminImport'),
    }
    return [
      { key: 'admin', label: t('label.adminArea'), to: '/admin/dashboard' },
      { key: `admin-${sub}`, label: labelMap[sub] ?? sub },
    ]
  }

  if (segs.length >= 2 && !RESERVED_ROOTS.has(segs[0])) {
    const [groupName, repositoryName, sub = 'files', detail] = segs
    const repo = repositories.find(
      (item) => item.group.name === groupName && item.name === repositoryName,
    )
    const group = repo?.group ?? groups.find((item) => item.name === groupName)
    const groupLabel = group?.displayName || groupName
    const repoLabel = repo?.displayName || repositoryName
    const groupHref = `/groups/${encodeURIComponent(groupName)}/repositories`
    const repoHref = `/${encodeURIComponent(groupName)}/${encodeURIComponent(repositoryName)}`

    if (sub === 'files' && segs.length <= 3) {
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel },
      ]
    }
    if (sub === 'files' && segs.length > 3) {
      const leaf = segs[segs.length - 1]
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'path', label: leaf, mono: true },
      ]
    }
    if (sub === 'commits') {
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'commits', label: t('menu.commit_pl') },
      ]
    }
    if (sub === 'commit' && detail) {
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'commits', label: t('menu.commit_pl'), to: `${repoHref}/commits` },
        { key: 'commit', label: detail.slice(0, 7), mono: true },
      ]
    }
    if (sub === 'branches') {
      if (detail === 'new') {
        return [
          { key: 'group', label: groupLabel, to: groupHref },
          { key: 'repo', label: repoLabel, to: repoHref },
          { key: 'branches', label: t('menu.branch_pl'), to: `${repoHref}/branches` },
          { key: 'new-branch', label: t('label.newBranch') },
        ]
      }
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'branches', label: t('menu.branch_pl') },
      ]
    }
    if (sub === 'tags') {
      if (detail === 'new') {
        return [
          { key: 'group', label: groupLabel, to: groupHref },
          { key: 'repo', label: repoLabel, to: repoHref },
          { key: 'tags', label: t('menu.tag_pl'), to: `${repoHref}/tags` },
          { key: 'new-tag', label: t('label.newTag') },
        ]
      }
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'tags', label: t('menu.tag_pl') },
      ]
    }
    if (sub === 'mergerequests') {
      if (detail === 'new') {
        return [
          { key: 'group', label: groupLabel, to: groupHref },
          { key: 'repo', label: repoLabel, to: repoHref },
          { key: 'mrs', label: t('menu.mergeRequest_pl'), to: `${repoHref}/mergerequests` },
          { key: 'new-mr', label: t('label.createMergeRequest') },
        ]
      }
      if (detail) {
        return [
          { key: 'group', label: groupLabel, to: groupHref },
          { key: 'repo', label: repoLabel, to: repoHref },
          { key: 'mrs', label: t('menu.mergeRequest_pl'), to: `${repoHref}/mergerequests` },
          { key: 'mr', label: `!${detail}`, mono: true },
        ]
      }
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'mrs', label: t('menu.mergeRequest_pl') },
      ]
    }
    if (sub === 'members') {
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'members', label: t('menu.member_pl') },
      ]
    }
    if (sub === 'activities') {
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'activities', label: t('menu.activity_pl') },
      ]
    }
    if (sub === 'settings') {
      const settingMap: Record<string, string> = {
        general: t('label.basicInfo'),
        branch: t('repo.settingsBranch'),
        webhook: t('label.webhook_pl'),
        advanced: t('label.advanced'),
      }
      if (detail && detail !== 'general' && settingMap[detail]) {
        return [
          { key: 'group', label: groupLabel, to: groupHref },
          { key: 'repo', label: repoLabel, to: repoHref },
          { key: 'settings', label: t('menu.setting_pl'), to: `${repoHref}/settings/general` },
          { key: `settings-${detail}`, label: settingMap[detail] },
        ]
      }
      return [
        { key: 'group', label: groupLabel, to: groupHref },
        { key: 'repo', label: repoLabel, to: repoHref },
        { key: 'settings', label: t('menu.setting_pl') },
      ]
    }
  }

  return [{ key: 'repositories', label: t('label.repository'), to: '/repositories' }]
}
