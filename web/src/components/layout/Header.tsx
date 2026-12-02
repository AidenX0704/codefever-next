import { Suspense, lazy, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { avatarUrl } from '@/config/constants'
import { HELP_LINKS } from '@/config/helpLinks'
import { publicApiDocUrl } from '@/config/publicApi'
import {
  adminIcon,
  arrowLeftIcon,
  caretDownIcon,
  checkIcon,
  globeIcon,
  groupIcon,
  keyIcon,
  listViewIcon,
  mergeRequestIcon,
  meterIcon,
  moonIcon,
  notificationIcon,
  plAngleRight,
  plExit,
  plusIcon,
  psBranch,
  psTag,
  questionIcon,
  repositoryIcon,
  settingsIcon,
  sunIcon,
  userIcon,
} from '@/config/icons'
import { Avatar } from '@/components/unit/Avatar'
import { Dropdown, type MenuItemSpec } from '@/components/unit/Dropdown'
import { Icon } from '@/components/unit/Icon'
import { SquareIconButton } from '@/components/unit/SquareIconButton'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { resolveBreadcrumbs, resolveRouteContext } from '@/helpers/breadcrumbs'
import { cn } from '@/helpers/cn'
import { docUrl } from '@/helpers/docUrl'
import { applyTheme, getTheme } from '@/helpers/theme'
import { useI18n, useT } from '@/i18n'

// 通知面板只在用到时才加载，避免把代码带进首屏。
const NotificationDrawer = lazy(() =>
  import('./NotificationDrawer').then((mod) => ({ default: mod.NotificationDrawer })),
)

export interface HeaderProps {
  /** ≤819px 窄屏下点击汉堡菜单唤起侧滑导航。 */
  onOpenMobileNav?: () => void
}

/**
 * 顶栏（v5 DESIGN.md §4.3：通栏雾面，承载多级上下文面包屑与全局快捷动作）。
 *
 * 结构：
 *   左：（≤819px 菜单钮）+ 多级可点击面包屑（小屏自动折叠为「← 上级 + 当前页」）
 *   右：上下文感知「＋新建」 / 通知 / 一键明暗主题 / 帮助 / 头像菜单（身份摘要 + 分组导航）
 */
export function Header({ onOpenMobileNav }: HeaderProps) {
  const t = useT()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { user, groups, repositories } = useAppData()
  const { lang, setLang } = useI18n()
  const [notificationOpen, setNotificationOpen] = useState(false)
  const notificationAnchorRef = useRef<HTMLSpanElement>(null)
  const [, setThemeTick] = useState(0)

  const currentTheme = getTheme()

  const crumbs = useMemo(
    () => resolveBreadcrumbs(pathname, { groups, repositories, t }),
    [pathname, groups, repositories, t],
  )

  const routeCtx = useMemo(
    () => resolveRouteContext(pathname, groups, repositories),
    [pathname, groups, repositories],
  )

  const parentCrumb = useMemo(() => {
    for (let i = crumbs.length - 2; i >= 0; i -= 1) {
      if (crumbs[i].to) {
        return crumbs[i]
      }
    }
    return undefined
  }, [crumbs])

  const currentCrumb = crumbs[crumbs.length - 1]

  const createItems = useMemo<MenuItemSpec[]>(() => {
    if (routeCtx.scope === 'repo' && routeCtx.groupName && routeCtx.repositoryName) {
      const repoBase = `/${encodeURIComponent(routeCtx.groupName)}/${encodeURIComponent(routeCtx.repositoryName)}`
      const contextual: MenuItemSpec[] = [
        {
          key: 'repo-new-mr',
          label: t('header.createMrInRepo'),
          icon: <Icon icon={mergeRequestIcon} size={16} />,
          onClick: () => navigate(`${repoBase}/mergerequests/new`),
        },
      ]
      if (routeCtx.canWriteRepo) {
        contextual.push(
          {
            key: 'repo-new-branch',
            label: t('label.newBranch'),
            icon: <Icon icon={psBranch} size={16} />,
            onClick: () => navigate(`${repoBase}/branches/new`),
          },
          {
            key: 'repo-new-tag',
            label: t('label.newTag'),
            icon: <Icon icon={psTag} size={16} />,
            onClick: () => navigate(`${repoBase}/tags/new`),
          },
        )
      }
      contextual[contextual.length - 1].dividerAfter = true
      return [
        ...contextual,
        {
          key: 'new-repository',
          label: t('label.newRepository'),
          icon: <Icon icon={repositoryIcon} size={16} />,
          onClick: () => navigate('/repositories/new'),
        },
        {
          key: 'new-group',
          label: t('label.newGroup'),
          icon: <Icon icon={groupIcon} size={16} />,
          onClick: () => navigate('/groups/new'),
        },
      ]
    }

    if (routeCtx.scope === 'group' && routeCtx.groupName) {
      const groupBase = `/groups/${encodeURIComponent(routeCtx.groupName)}`
      const contextual: MenuItemSpec[] = []
      if (routeCtx.canCreateRepoInGroup) {
        contextual.push({
          key: 'group-new-repo',
          label: t('header.createInGroup'),
          icon: <Icon icon={repositoryIcon} size={16} />,
          onClick: () => navigate(`${groupBase}/repositories/new`),
        })
      }
      contextual.push({
        key: 'group-new-mr',
        label: t('header.createMrInGroup'),
        icon: <Icon icon={mergeRequestIcon} size={16} />,
        onClick: () => navigate(`${groupBase}/mergerequests/new`),
        dividerAfter: true,
      })
      return [
        ...contextual,
        {
          key: 'new-repository',
          label: t('label.newRepository'),
          icon: <Icon icon={repositoryIcon} size={16} />,
          onClick: () => navigate('/repositories/new'),
        },
        {
          key: 'new-group',
          label: t('label.newGroup'),
          icon: <Icon icon={groupIcon} size={16} />,
          onClick: () => navigate('/groups/new'),
        },
      ]
    }

    return [
      {
        key: 'new-repository',
        label: t('label.newRepository'),
        icon: <Icon icon={repositoryIcon} size={16} />,
        onClick: () => navigate('/repositories/new'),
      },
      {
        key: 'new-group',
        label: t('label.newGroup'),
        icon: <Icon icon={groupIcon} size={16} />,
        onClick: () => navigate('/groups/new'),
      },
      {
        key: 'new-merge-request',
        label: t('label.createMergeRequest'),
        icon: <Icon icon={mergeRequestIcon} size={16} />,
        onClick: () => navigate('/mergerequests/new'),
      },
    ]
  }, [routeCtx, navigate, t])

  const helpItems: MenuItemSpec[] = [
    { key: 'docs', label: t('help.docs.title'), onClick: () => navigate(docUrl(lang)) },
    { key: 'api-docs', label: t('help.api.title'), onClick: () => navigate(publicApiDocUrl(lang)), dividerAfter: true },
    { key: 'support', label: t('label.support'), onClick: () => window.open(HELP_LINKS.support, '_blank', 'noopener') },
    { key: 'feedback', label: t('label.feedback'), onClick: () => window.open(HELP_LINKS.feedback, '_blank', 'noopener') },
    { key: 'contribute', label: t('label.contribute'), onClick: () => window.open(HELP_LINKS.contribute, '_blank', 'noopener') },
  ]

  const toggleTheme = () => {
    const next = currentTheme === 'dark' ? 'light' : 'dark'
    applyTheme(next)
    setThemeTick((tick) => tick + 1)
  }

  const userItems: MenuItemSpec[] = [
    {
      key: 'profile',
      label: t('menu.profile'),
      icon: <Icon icon={userIcon} size={16} />,
      onClick: () => navigate('/settings/profile'),
    },
    {
      key: 'sshkey',
      label: t('menu.SSHKey_pl'),
      icon: <Icon icon={keyIcon} size={16} />,
      onClick: () => navigate('/settings/sshkey'),
    },
    {
      key: 'tokens',
      label: t('tokens.title'),
      icon: <Icon icon={meterIcon} size={16} />,
      onClick: () => navigate('/settings/tokens'),
    },
    {
      key: 'appearance',
      label: t('appearance.title'),
      icon: <Icon icon={settingsIcon} size={16} />,
      onClick: () => navigate('/settings/appearance'),
      dividerAfter: true,
    },
    {
      key: 'zh-cn',
      label: t('lang.chinese'),
      icon: <Icon icon={globeIcon} size={16} />,
      trailing: lang === 'zh-cn' ? <Icon icon={checkIcon} size={14} /> : undefined,
      onClick: () => setLang('zh-cn'),
    },
    {
      key: 'en-us',
      label: t('lang.english'),
      icon: <span className="app-menu-icon-spacer" aria-hidden="true" />,
      trailing: lang === 'en-us' ? <Icon icon={checkIcon} size={14} /> : undefined,
      onClick: () => setLang('en-us'),
      dividerAfter: true,
    },
    ...(user?.admin
      ? [
          {
            key: 'admin',
            label: t('label.adminArea'),
            icon: <Icon icon={adminIcon} size={16} />,
            onClick: () => navigate('/admin/dashboard'),
            dividerAfter: true,
          } as MenuItemSpec,
        ]
      : []),
    {
      key: 'logout',
      label: t('menu.logout'),
      icon: <Icon icon={plExit} size={16} />,
      onClick: () => {
        window.location.href = '/user/logout'
      },
    },
  ]

  const createTitle =
    routeCtx.scope === 'repo'
      ? `${routeCtx.groupDisplayName} / ${routeCtx.repositoryDisplayName}`
      : routeCtx.scope === 'group'
        ? routeCtx.groupDisplayName
        : undefined

  const userSummary = user ? (
    <div className="app-user-summary">
      <div className="app-user-summary__name">{user.name}</div>
      <div className="app-user-summary__email">{user.email}</div>
    </div>
  ) : undefined

  return (
    <>
      <header className="app-header">
        <div className="app-header__inner">
          <div className="app-header__left">
            <SquareIconButton
              className="app-header__menu-btn"
              icon={listViewIcon}
              label={t('nav.openMenu')}
              onClick={onOpenMobileNav}
            />

            {/* 桌面与平板：完整多级可点击面包屑 */}
            <nav className="app-crumbs" aria-label="Breadcrumb">
              {crumbs.map((crumb, index) => {
                const isLast = index === crumbs.length - 1
                return (
                  <span key={crumb.key} className="app-crumbs__node">
                    {index > 0 ? (
                      <Icon icon={plAngleRight} size={12} className="app-crumbs__sep" />
                    ) : null}
                    {!isLast && crumb.to ? (
                      <Link
                        to={crumb.to}
                        className={cn('app-crumbs__link', crumb.mono && 'app-crumbs__mono')}
                      >
                        {crumb.label}
                      </Link>
                    ) : (
                      <span
                        className={cn('app-crumbs__current', crumb.mono && 'app-crumbs__mono')}
                        aria-current={isLast ? 'page' : undefined}
                      >
                        {crumb.label}
                      </span>
                    )}
                  </span>
                )
              })}
            </nav>

            {/* ≤767px 小屏：自动折叠为「← 上级 + 当前页」（DESIGN.md §4.3） */}
            <div className="app-crumbs-compact">
              {parentCrumb?.to ? (
                <Link
                  to={parentCrumb.to}
                  className="app-crumbs-compact__back"
                  aria-label={parentCrumb.label}
                >
                  <Icon icon={arrowLeftIcon} size={14} />
                  <span className="app-crumbs-compact__parent">{parentCrumb.label}</span>
                </Link>
              ) : null}
              {parentCrumb?.to ? (
                <span className="app-crumbs-compact__slash" aria-hidden="true">/</span>
              ) : null}
              <span className={cn('app-crumbs-compact__current', currentCrumb?.mono && 'app-crumbs__mono')}>
                {currentCrumb?.label}
              </span>
            </div>
          </div>

          <div className="app-header__right">
            <Dropdown
              trigger={<SquareIconButton icon={plusIcon} label={t('label.create')} />}
              title={createTitle}
              items={createItems}
              align="right"
              minWidth={224}
            />
            <span ref={notificationAnchorRef} className="app-header__anchor">
              <SquareIconButton
                icon={notificationIcon}
                label={t('label.notification')}
                badge={user?.unReadNotification ?? 0}
                aria-haspopup="dialog"
                aria-expanded={notificationOpen}
                onClick={() => setNotificationOpen((prev) => !prev)}
              />
            </span>
            <SquareIconButton
              icon={currentTheme === 'dark' ? sunIcon : moonIcon}
              label={currentTheme === 'dark' ? t('auth.switchToLight') : t('auth.switchToDark')}
              onClick={toggleTheme}
            />
            <Dropdown
              trigger={<SquareIconButton icon={questionIcon} label={t('label.help')} />}
              items={helpItems}
              align="right"
              minWidth={180}
            />
            <Dropdown
              align="right"
              minWidth={240}
              title={userSummary}
              items={userItems}
              trigger={
                <button
                  type="button"
                  className="app-header__user"
                  aria-label={user?.name || t('menu.profile')}
                >
                  <Avatar
                    size="sm"
                    src={user?.icon ? avatarUrl(user.icon) : undefined}
                    name={user?.name}
                  />
                  <Icon icon={caretDownIcon} size={12} />
                </button>
              }
            />
          </div>
        </div>
      </header>
      {notificationOpen ? (
        <Suspense fallback={null}>
          <NotificationDrawer open anchorRef={notificationAnchorRef} onClose={() => setNotificationOpen(false)} />
        </Suspense>
      ) : null}
    </>
  )
}
