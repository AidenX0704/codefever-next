import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import type { CurrentUser, RepositoryConfig, RepositoryListItem } from '@/api/types'
import { starRepository, unstarRepository } from '@/api/repository'
import { Avatar } from '@/components/unit/Avatar'
import { Icon } from '@/components/unit/Icon'
import { useToast } from '@/components/unit/Toast'
import { forkIcon, starIcon } from '@/config/icons'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { cn } from '@/helpers/cn'
import { useT } from '@/i18n'


export interface RepositoryHeaderProps {
  /** `repository/config` 的完整数据。 */
  config: RepositoryConfig
  /** 当前登录用户（保留签名兼容调用方）。 */
  user?: CurrentUser | null
  /** fork 来源仓库（全局仓库列表里按 `forkFrom` 找到的那一条）。 */
  forkSource?: RepositoryListItem | null
  /**
   * 页内 Tabs（v5 §7.4：Tabs 行贴在仓库页头纸页底部）。
   * 由 RepositoryLayout 传入，本组件只负责摆位，不感知路由。
   */
  children?: ReactNode
}

/**
 * 仓库页头部（GitHub 精简风格 + DESIGN.md v5 §7.4）。
 *
 * 两块内容自上而下：
 *   1. 标题行：方块头像 + 可点击组名 / 仓库名 + 可选派生来源；
 *      右侧动作区：风格统一的 Star / Fork 计数按钮（克隆入口已下沉至代码页工具栏 Popover，
 *      避免内联展开撑开整页）；
 *   2. Tabs 行：贴纸页底，由调用方以 children 传入。
 */
export function RepositoryHeader({ config, forkSource, children }: RepositoryHeaderProps) {
  const t = useT()
  const navigate = useNavigate()
  const toast = useToast()
  const { updateRepositoryStar } = useAppData()
  // 星标字段在 config **顶层**（与 list 的列表项不同层级，见 types.ts 注记）。
  const [starred, setStarred] = useState(Boolean(config.starred))
  const [starCount, setStarCount] = useState(config.starCount ?? 0)

  useEffect(() => {
    setStarred(Boolean(config.starred))
    setStarCount(config.starCount ?? 0)
  }, [config.repository.id, config.starred, config.starCount])

  const toggleStar = async () => {
    const next = !starred
    const nextCount = Math.max(0, starCount + (next ? 1 : -1))
    setStarred(next)
    setStarCount(nextCount)
    try {
      await (next ? starRepository(config.repository.id) : unstarRepository(config.repository.id))
      updateRepositoryStar(config.repository.id, next, nextCount)
    } catch {
      setStarred(!next)
      setStarCount(starCount)
      toast.error(t('star.failed'))
    }
  }

  return (
    <div className="repo-head">
      <div className="repo-head__top">
        <Avatar
          square
          size="lg"
          src={config.repository.icon ? `/file/fetch/avatar/${config.repository.icon}` : undefined}
          name={config.repository.name}
        />
        <div className="repo-head__identity">
          <h1 className="repo-head__title">
            <Link className="repo-head__group" to={`/groups/${config.group.name}`}>
              {config.group.displayName}
            </Link>
            <span className="repo-head__sep" aria-hidden="true">/</span>
            <span className="repo-head__name">{config.repository.displayName}</span>
          </h1>
          {forkSource ? (
            <div className="repo-head__fork">
              <Icon icon={forkIcon} size={13} />
              <Link className="repo-head__fork-link" to={`/${forkSource.group.name}/${forkSource.name}`}>
                {t('label.forkFrom_S', { s: `${forkSource.group.displayName}/${forkSource.displayName}` })}
              </Link>
            </div>
          ) : null}
        </div>

        <div className="repo-head__actions">
          <button
            type="button"
            className={cn('repo-head__action-btn', starred && 'repo-head__action-btn--starred')}
            aria-pressed={starred}
            title={starred ? t('star.unstar') : t('star.star')}
            onClick={toggleStar}
          >
            <Icon icon={starIcon} size={15} weight={starred ? 'fill' : 'regular'} />
            <span>{starred ? t('star.unstar') : t('star.star')}</span>
            <span className="repo-head__count">{starCount}</span>
          </button>
          <button
            type="button"
            className="repo-head__action-btn"
            onClick={() => navigate(`/repositories/fork/${config.repository.id}`)}
          >
            <Icon icon={forkIcon} size={15} />
            <span>{t('label.fork')}</span>
            <span className="repo-head__count">{config.repository.forkCount}</span>
          </button>
        </div>
      </div>

      {children}
    </div>
  )
}
