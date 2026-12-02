import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'

import type { RepositoryListItem } from '@/api/types'
import { starRepository, unstarRepository } from '@/api/repository'
import { avatarUrl } from '@/config/constants'
import { copyIcon, forkIcon, moreIcon, plMember, plMerge, psBranch, settingsIcon, starIcon } from '@/config/icons'
import { PermissionCode, Role, hasPermission } from '@/config/uac'
import { Dropdown, type MenuItemSpec } from '@/components/unit/Dropdown'
import { FormattedTime } from '@/components/unit/FormattedTime'
import { Icon } from '@/components/unit/Icon'
import { useToast } from '@/components/unit/Toast'
import { useAppData } from '@/features/app-data/AppDataProvider'
import {
  cloneUrls,
  getPreferredCloneProtocol,
  setPreferredCloneProtocol,
  type CloneProtocol,
} from '@/helpers/cloneUrl'
import { cn } from '@/helpers/cn'
import { activateOnKey } from '@/helpers/keyboard'
import { useT } from '@/i18n'


export interface RepositoryRowProps {
  repository: RepositoryListItem
  /** 组内视图隐藏重复的组名前缀。 */
  hideGroupPrefix?: boolean
  onStarChange?: (repositoryId: string, starred: boolean, starCount: number) => void
}

/**
 * 仓库列表行（纸页行式列表）。
 *
 * - 标题行保持纯粹（仅组名 / 仓库名 + 异常空仓库提示），分支与派生信息下沉第二行元信息；
 * - 角色标降噪为柔和标签并统一对齐到右侧固定列；
 * - 合并星标计数与标星动作，开放 MR > 0 可点击直达 MR 列表；
 * - 24 小时内更新时间展示相对时间（悬停精确到秒），超出 24 小时展示完整精确时间。
 */
export function RepositoryRow({ repository, hideGroupPrefix = false, onStarChange }: RepositoryRowProps) {
  const t = useT()
  const navigate = useNavigate()
  const toast = useToast()
  const { user, updateRepositoryStar } = useAppData()
  const [starred, setStarred] = useState(Boolean(repository.starred))
  const [starCount, setStarCount] = useState(repository.starCount ?? 0)
  const [cloneProtocol, setCloneProtocol] = useState<CloneProtocol>(() => getPreferredCloneProtocol())
  const group = repository.group

  useEffect(() => {
    setStarred(Boolean(repository.starred))
    setStarCount(repository.starCount ?? 0)
  }, [repository.starred, repository.starCount])

  const activeMembers =
    repository.memberCount ?? repository.members.filter((member) => !member.deleteFlag).length
  const openMrs = repository.mergeRequestCount.open

  const toggleStar = async (event?: React.MouseEvent) => {
    event?.stopPropagation()
    const next = !starred
    const nextCount = Math.max(0, starCount + (next ? 1 : -1))
    setStarred(next)
    setStarCount(nextCount)
    try {
      await (next ? starRepository(repository.id) : unstarRepository(repository.id))
      updateRepositoryStar(repository.id, next, nextCount)
      onStarChange?.(repository.id, next, nextCount)
    } catch {
      setStarred(!next)
      setStarCount(starCount)
      toast.error(t('star.failed'))
    }
  }

  const copyCloneUrl = async (protocol: CloneProtocol, url: string, event?: React.MouseEvent) => {
    event?.stopPropagation()
    setCloneProtocol(protocol)
    setPreferredCloneProtocol(protocol)
    try {
      await navigator.clipboard.writeText(url)
      toast.success(t('repo.copiedUrl'))
    } catch {
      toast.error(t('base_error_message'))
    }
  }

  const urls = cloneUrls(user, group.name, repository.name)
  const effectiveProtocol: CloneProtocol = cloneProtocol === 'ssh' && urls.ssh ? 'ssh' : 'https'
  const preferredUrl = effectiveProtocol === 'ssh' ? urls.ssh : urls.https
  const preferredCloneLabel = effectiveProtocol === 'ssh' ? t('repo.copySsh') : t('repo.copyHttps')

  const canEditInfo =
    hasPermission(repository.role, PermissionCode.REPO_CHANGE_INFO) ||
    hasPermission(repository.role, PermissionCode.REPO_CHANGE_MEMBER)
  const canRemove = hasPermission(repository.role, PermissionCode.REPO_REMOVE)

  const menuItems: MenuItemSpec[] = [
    {
      key: 'copy-https',
      label: t('repo.copyHttps'),
      icon: <Icon icon={copyIcon} size={15} />,
      onClick: () => void copyCloneUrl('https', urls.https),
    },
    ...(urls.ssh
      ? [
          {
            key: 'copy-ssh',
            label: t('repo.copySsh'),
            icon: <Icon icon={copyIcon} size={15} />,
            onClick: () => void copyCloneUrl('ssh', urls.ssh),
            dividerAfter: true,
          } as MenuItemSpec,
        ]
      : []),
    {
      key: 'star',
      label: starred ? t('star.unstar') : t('star.star'),
      icon: <Icon icon={starIcon} size={15} weight={starred ? 'fill' : 'regular'} />,
      onClick: () => void toggleStar(),
    },
    {
      key: 'fork',
      label: t('label.fork'),
      icon: <Icon icon={forkIcon} size={15} />,
      onClick: () => navigate(`/repositories/fork/${repository.id}`),
      dividerAfter: canEditInfo || canRemove,
    },
    ...(canEditInfo
      ? [
          {
            key: 'settings',
            label: t('menu.setting_pl'),
            icon: <Icon icon={settingsIcon} size={15} />,
            onClick: () => navigate(`/${group.name}/${repository.name}/settings`),
          } as MenuItemSpec,
        ]
      : []),
    ...(canRemove
      ? [
          {
            key: 'advanced',
            label: t('label.advanced'),
            icon: <Icon icon={settingsIcon} size={15} />,
            onClick: () => navigate(`/${group.name}/${repository.name}/settings/advanced`),
          } as MenuItemSpec,
        ]
      : []),
  ]

  return (
    <div
      className="repo-row"
      onClick={() => navigate(`/${group.name}/${repository.name}`)}
      onKeyDown={activateOnKey(() => navigate(`/${group.name}/${repository.name}`))}
      role="button"
      tabIndex={0}
    >
      <div className="repo-row__main">
        <span className="repo-row__avatar">
          {repository.icon ? (
            <img src={avatarUrl(repository.icon)} alt="" loading="lazy" />
          ) : (
            repository.name.slice(0, 1).toUpperCase()
          )}
        </span>
        <div className="repo-row__info">
          <div className="repo-row__title">
            {!hideGroupPrefix ? (
              <>
                <button
                  type="button"
                  className="repo-row__group-btn"
                  onClick={(event) => {
                    event.stopPropagation()
                    navigate(`/groups/${group.name}`)
                  }}
                >
                  {group.displayName}
                </button>
                <span className="repo-row__sep" aria-hidden="true">/</span>
              </>
            ) : null}
            <span className="repo-row__name" title={repository.displayName}>
              {repository.displayName}
            </span>
            {!repository.defaultBranch ? (
              <span className="repo-row__chip">{t('repo.emptyBranch')}</span>
            ) : null}
          </div>

          <div className="repo-row__sub">
            {repository.description ? (
              <span className="repo-row__desc" title={repository.description}>
                {repository.description}
              </span>
            ) : (
              <span className="repo-row__desc repo-row__desc--slug">
                {group.name}/{repository.name}
              </span>
            )}
            {repository.defaultBranch ? (
              <>
                <span className="repo-row__dot" aria-hidden="true">·</span>
                <span className="repo-row__meta repo-row__meta--mono" title={t('repo.defaultBranch')}>
                  <Icon icon={psBranch} size={12} />
                  {repository.defaultBranch}
                </span>
              </>
            ) : null}
            {repository.forkFrom ? (
              <>
                <span className="repo-row__dot" aria-hidden="true">·</span>
                <span className="repo-row__meta" title={t('repo.forkBadge')}>
                  <Icon icon={forkIcon} size={12} />
                  {t('repo.forkBadge')}
                </span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="repo-row__role-col">
        <span
          className={cn(
            'repo-role-badge',
            repository.role === Role.OWNER && 'repo-role-badge--owner',
          )}
        >
          {t(`label.roleID_${repository.role}`)}
        </span>
      </div>

      <div className="repo-row__counts repo-row__counts--aligned">
        {openMrs > 0 ? (
          <button
            type="button"
            className="repo-row__metric repo-row__mr-btn"
            title={t('repo.openMrsCount', { n: openMrs })}
            aria-label={t('repo.openMrsCount', { n: openMrs })}
            onClick={(event) => {
              event.stopPropagation()
              navigate(`/${group.name}/${repository.name}/mergerequests`)
            }}
          >
            <Icon icon={plMerge} size={14} />
            <span>{openMrs}</span>
          </button>
        ) : (
          <span
            className="repo-row__metric repo-row__count repo-row__count--zero"
            title={t('label.mergeRequest_pl')}
          >
            <Icon icon={plMerge} size={14} />
            <span>—</span>
          </span>
        )}
        <span
          className={cn(
            'repo-row__metric repo-row__count',
            repository.forkCount === 0 && 'repo-row__count--zero',
          )}
          title={t('label.fork')}
        >
          <Icon icon={forkIcon} size={14} />
          <span>{repository.forkCount > 0 ? repository.forkCount : '—'}</span>
        </span>
        <span className="repo-row__metric repo-row__count" title={t('label.memberCount')}>
          <Icon icon={plMember} size={14} />
          <span>{activeMembers}</span>
        </span>
        <button
          type="button"
          className={cn('repo-row__metric repo-row__star-btn', starred && 'repo-row__star-btn--on')}
          aria-pressed={starred}
          aria-label={starred ? t('star.unstar') : t('star.star')}
          title={starred ? t('star.unstar') : t('star.star')}
          onClick={toggleStar}
        >
          <Icon icon={starIcon} size={14} weight={starred ? 'fill' : 'regular'} />
          <span>{starCount}</span>
        </button>
      </div>

      <div className="repo-row__updated">
        <FormattedTime timestamp={repository.updated} relativeWithinHours={24} />
      </div>

      <div className="repo-row__action" onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          className="cf-icon-btn"
          aria-label={preferredCloneLabel}
          title={preferredCloneLabel}
          onClick={(event) => void copyCloneUrl(effectiveProtocol, preferredUrl, event)}
        >
          <Icon icon={copyIcon} size={16} />
        </button>
        <Dropdown
          align="right"
          minWidth={196}
          items={menuItems}
          trigger={
            <button
              type="button"
              className="cf-icon-btn"
              aria-label={t('label.moreActions')}
              title={t('label.moreActions')}
            >
              <Icon icon={moreIcon} size={18} />
            </button>
          }
        />
      </div>
    </div>
  )
}
