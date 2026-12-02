import { Link } from 'react-router'

import type { RepositoryConfig, RepositoryListItem } from '@/api/types'
import { AvatarStack } from '@/components/unit/Avatar'
import { Icon } from '@/components/unit/Icon'
import {
  arrowRightIcon,
  databaseIcon,
  editIcon,
  forkIcon,
  mergeRequestIcon,
  psBranch,
  psTag,
} from '@/config/icons'
import { formatBytes } from '@/helpers/format'
import { useT } from '@/i18n'

export interface RepoAboutSidebarProps {
  config: RepositoryConfig
  /** 仓库根路由前缀（`/{组}/{仓库}`）。 */
  base: string
  /** 是否具有仓库管理权限（用于展示简介右侧的轻量编辑入口）。 */
  canManageRepo: boolean
  /** 若为 Fork 仓库，展示来源仓库直达链。 */
  forkSource?: RepositoryListItem | null
  /** 点击标签项时快速切换当前视图到该标签。 */
  onSelectTag: (tagName: string) => void
}

const MAX_PREVIEW_TAGS = 3

/**
 * 仓库根目录右侧「关于」吸顶侧栏（DESIGN.md §6 G4）。
 *
 * 全部基于 `repository/config` 已有字段，单张纸页内用 1px 发丝线分段（不套卡片）：
 *   1. 关于：简介 + 派生来源（如有）+ 管理员轻编辑入口；
 *   2. 概览：默认分支 / 仓库体积 / 开放合并请求快捷入口；
 *   3. 标签：最新 3 个标签快切 + 查看全部入口；
 *   4. 成员：头像叠放 + 成员总数直达入口。
 */
export function RepoAboutSidebar({
  config,
  base,
  canManageRepo,
  forkSource,
  onSelectTag,
}: RepoAboutSidebarProps) {
  const t = useT()
  const aliveMembers = (config.members ?? []).filter((member) => !member.deleteFlag)
  const tags = config.tags ?? []
  const previewTags = tags.slice(0, MAX_PREVIEW_TAGS)
  const defaultBranch = config.repository.defaultBranch || config.branches?.[0]?.name || ''
  const openMrs = config.repository.mergeRequestCount?.open ?? 0

  return (
    <aside className="repo-about" aria-label={t('repo.aboutTitle')}>
      <section className="repo-about__section">
        <div className="repo-about__head">
          <h2 className="repo-about__title">{t('repo.aboutTitle')}</h2>
          {canManageRepo ? (
            <Link
              className="repo-about__edit"
              to={`${base}/settings/general`}
              aria-label={t('repo.editDescription')}
              title={t('repo.editDescription')}
            >
              <Icon icon={editIcon} size={15} />
            </Link>
          ) : null}
        </div>

        {config.repository.description ? (
          <p className="repo-about__desc">{config.repository.description}</p>
        ) : (
          <p className="repo-about__desc repo-about__desc--empty">{t('repo.noDescription')}</p>
        )}

        {forkSource ? (
          <Link
            className="repo-about__fork"
            to={`/${forkSource.group.name}/${forkSource.name}`}
          >
            <Icon icon={forkIcon} size={14} />
            <span className="text-overflow">
              {forkSource.group.displayName}/{forkSource.displayName}
            </span>
          </Link>
        ) : null}

        <dl className="repo-about__facts">
          {defaultBranch ? (
            <div className="repo-about__fact">
              <dt className="repo-about__fact-label">
                <Icon icon={psBranch} size={14} />
                <span>{t('repo.aboutDefaultBranch')}</span>
              </dt>
              <dd className="repo-about__fact-value">
                <span className="repo-about__chip">{defaultBranch}</span>
              </dd>
            </div>
          ) : null}

          <div className="repo-about__fact">
            <dt className="repo-about__fact-label">
              <Icon icon={databaseIcon} size={14} />
              <span>{t('repo.aboutSize')}</span>
            </dt>
            <dd className="repo-about__fact-value repo-about__num">
              {formatBytes(config.count.file ?? 0)}
            </dd>
          </div>

          {openMrs > 0 ? (
            <div className="repo-about__fact">
              <dt className="repo-about__fact-label">
                <Icon icon={mergeRequestIcon} size={14} />
                <span>{t('menu.mergeRequest_pl')}</span>
              </dt>
              <dd className="repo-about__fact-value">
                <Link className="repo-about__inline-link" to={`${base}/mergerequests`}>
                  {t('repo.openMrsCount', { n: openMrs })}
                </Link>
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section className="repo-about__section">
        <div className="repo-about__head">
          <Link className="repo-about__section-link" to={`${base}/tags`}>
            <h2 className="repo-about__title">{t('repo.aboutTags')}</h2>
            {tags.length > 0 ? <span className="repo-about__count">{tags.length}</span> : null}
          </Link>
        </div>

        {previewTags.length > 0 ? (
          <div className="repo-about__tag-list">
            {previewTags.map((tag) => (
              <button
                key={tag.id || tag.name}
                type="button"
                className="repo-about__tag-item"
                onClick={() => onSelectTag(tag.name)}
              >
                <Icon icon={psTag} size={14} className="repo-about__tag-icon" />
                <span className="repo-about__tag-name">{tag.name}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="repo-about__muted">{t('repo.noTagsYet')}</p>
        )}

        {tags.length > MAX_PREVIEW_TAGS ? (
          <Link className="repo-about__more" to={`${base}/tags`}>
            <span>{t('repo.viewAllTags', { n: tags.length })}</span>
            <Icon icon={arrowRightIcon} size={13} />
          </Link>
        ) : null}
      </section>

      <section className="repo-about__section">
        <div className="repo-about__head">
          <Link className="repo-about__section-link" to={`${base}/members`}>
            <h2 className="repo-about__title">{t('repo.aboutMembers')}</h2>
            {aliveMembers.length > 0 ? (
              <span className="repo-about__count">{aliveMembers.length}</span>
            ) : null}
          </Link>
        </div>

        {aliveMembers.length > 0 ? (
          <AvatarStack items={aliveMembers} max={6} className="repo-about__avatars" />
        ) : null}

        {aliveMembers.length > 6 ? (
          <Link className="repo-about__more" to={`${base}/members`}>
            <span>{t('repo.viewAllMembers', { n: aliveMembers.length })}</span>
            <Icon icon={arrowRightIcon} size={13} />
          </Link>
        ) : null}
      </section>
    </aside>
  )
}
