import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { repositoryArchiveUrl } from '@/api/repository'
import type { Commit, RepositoryMember } from '@/api/types'
import { Button } from '@/components/unit/Button'
import { Dropdown } from '@/components/unit/Dropdown'
import { EmptyState } from '@/components/unit/EmptyState'
import { FilterBar } from '@/components/unit/FilterBar'
import { FormattedTime } from '@/components/unit/FormattedTime'
import { Icon } from '@/components/unit/Icon'
import { ListSkeleton } from '@/components/unit/Skeleton'
import { Tag } from '@/components/unit/Tag'
import { downloadIcon, lockIcon, mergeRequestIcon, psBranch, psTag } from '@/config/icons'
import { resolveMember } from '@/helpers/members'
import { useT } from '@/i18n'


/** 分支 / 标签列表的一行（页面把自己的数据结构映射成这个形状）。 */
export interface RefListItem {
  key: string
  name: string
  /** 分支/标签说明（后端只有标签有）。 */
  detail?: string
  commit?: Commit
  protected?: boolean
  /** 默认分支标记。 */
  isDefault?: boolean
  /** 已合并标记（后端 `isMerge`：与默认分支无差异）。 */
  isMerge?: boolean
}

export interface RefListViewProps {
  kind: 'branch' | 'tag'
  items: RefListItem[]
  loading?: boolean
  /** 仓库主键（标签行提供 ZIP / TAR.GZ 源码归档下载用）。 */
  repositoryId?: string
  /** 仓库成员（用于把提交邮箱解析成"更新者"姓名）。 */
  members?: RepositoryMember[]
  /** 删除回调；缺省则不渲染删除按钮。 */
  onDelete?: (name: string) => void
  /** 逐行判定能否删除（默认分支不能删）。 */
  canDelete?: (item: RefListItem) => boolean
  /** 新建回调；缺省则不渲染新建按钮。 */
  onCreate?: () => void
  /** 非默认分支快速发起合并请求。 */
  onCreateMergeRequest?: (branchName: string) => void
  /** 是否提供"活跃 / 非活跃"页签（分支列表有，标签列表没有）。 */
  showActiveTabs?: boolean
  /** 跳转前缀（`/{组}/{仓库}`）。 */
  base: string
  /** 顶部错误提示区。 */
  error?: ReactNode
}

const PER_PAGE = 10
const THREE_MONTHS = 7776000

/**
 * 分支 / 标签列表（DESIGN.md §6 G7：单张纸页 `.list-sheet`，默认分支置顶，支持快捷建 MR 与归档下载）。
 */
export function RefListView({
  kind,
  items,
  loading = false,
  repositoryId,
  members,
  onDelete,
  canDelete,
  onCreate,
  onCreateMergeRequest,
  showActiveTabs = false,
  base,
  error,
}: RefListViewProps) {
  const t = useT()
  const [keyword, setKeyword] = useState('')
  const [tab, setTab] = useState<'all' | 'active' | 'inactive'>('all')
  const [sortDesc, setSortDesc] = useState(true)
  const [page, setPage] = useState(1)

  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase()
    const matched = items.filter((item) => (needle ? item.name.toLowerCase().includes(needle) : true))
    matched.sort((left, right) => {
      // 默认分支恒置顶（DESIGN.md §6 G7）。
      const leftDef = left.isDefault ? 0 : 1
      const rightDef = right.isDefault ? 0 : 1
      if (leftDef !== rightDef) {
        return leftDef - rightDef
      }
      const leftTime = Number(left.commit?.time ?? 0)
      const rightTime = Number(right.commit?.time ?? 0)
      return sortDesc ? rightTime - leftTime : leftTime - rightTime
    })
    return matched
  }, [items, keyword, sortDesc])

  const groups = useMemo(() => {
    if (!showActiveTabs) {
      return [{ title: '', items: filtered }]
    }
    const now = Math.floor(Date.now() / 1000)
    const active: RefListItem[] = []
    const inactive: RefListItem[] = []
    filtered.forEach((item) => {
      const time = Number(item.commit?.time ?? 0)
      if (item.isDefault || now - time <= THREE_MONTHS) {
        active.push(item)
      } else {
        inactive.push(item)
      }
    })
    if (tab === 'active') {
      return [{ title: t('label.active'), items: active }]
    }
    if (tab === 'inactive') {
      return [{ title: t('label.inactive'), items: inactive }]
    }
    return [
      { title: t('label.active'), items: active },
      { title: t('label.inactive'), items: inactive },
    ]
  }, [filtered, showActiveTabs, tab, t])

  const visibleCount = page * PER_PAGE
  const total = filtered.length
  const hasMore = total > visibleCount

  const tabs = showActiveTabs
    ? [
        { key: 'all', label: t('label.all'), count: items.length },
        { key: 'active', label: t('label.active') },
        { key: 'inactive', label: t('label.inactive') },
      ]
    : undefined

  const resetPage = () => setPage(1)

  const nonEmptyGroups = groups.filter((group) => group.items.length > 0)

  return (
    <div className="page">
      {error ? <div className="auth-message">{error}</div> : null}
      <FilterBar
        tabs={tabs}
        activeTab={tab}
        onTabChange={(key) => {
          setTab(key as 'all' | 'active' | 'inactive')
          resetPage()
        }}
        searchValue={keyword}
        onSearchChange={(value) => {
          setKeyword(value)
          resetPage()
        }}
        searchPlaceholder={t('message.input_S_name', { s: t(kind === 'branch' ? 'label.branch' : 'label.tag') })}
        sortDesc={sortDesc}
        onSortToggle={() => setSortDesc((value) => !value)}
        sortLabel={t('label.sort')}
        actions={
          onCreate ? (
            <Button variant="contained" onClick={onCreate}>
              {kind === 'branch' ? t('label.newBranch') : t('label.newTag')}
            </Button>
          ) : null
        }
      />

      {loading ? (
        <div className="list-sheet">
          <ListSkeleton rows={4} />
        </div>
      ) : total === 0 ? (
        <div className="list-sheet">
          <EmptyState
            imageName={kind === 'branch' ? 'branches-empty.png' : 'tags-empty.png'}
            title={
              keyword.trim()
                ? t('repo.noMatchingRef')
                : t('message._S_listEmpty', { s: t(kind === 'branch' ? 'label.branch_pl' : 'label.tag_pl') })
            }
            action={
              keyword.trim() ? (
                <Button variant="outlined" onClick={() => setKeyword('')}>
                  {t('repo.clearFilters')}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="list-sheet">
          {nonEmptyGroups.map((group) => (
            <div key={group.title || 'default'} className="ref-group">
              {group.title ? <div className="ref-group__title">{group.title}</div> : null}
              <div className="list-body">
                {group.items.slice(0, visibleCount).map((item) => (
                  <RefRow
                    key={item.key}
                    item={item}
                    kind={kind}
                    base={base}
                    repositoryId={repositoryId}
                    members={members}
                    onDelete={onDelete}
                    canDelete={canDelete}
                    onCreateMergeRequest={onCreateMergeRequest}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && hasMore ? (
        <div className="list-more">
          <Button variant="outlined" onClick={() => setPage((value) => value + 1)}>
            {t('label.more')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function RefRow({
  item,
  kind,
  base,
  repositoryId,
  members,
  onDelete,
  canDelete,
  onCreateMergeRequest,
}: {
  item: RefListItem
  kind: 'branch' | 'tag'
  base: string
  repositoryId?: string
  members?: RepositoryMember[]
  onDelete?: (name: string) => void
  canDelete?: (item: RefListItem) => boolean
  onCreateMergeRequest?: (branchName: string) => void
}) {
  const t = useT()
  const commit = item.commit
  const updater = resolveMember(members, commit?.email)
  const filesHref = `${base}/files?rev=${encodeURIComponent(item.name)}`
  const commitHref = commit?.sha ? `${base}/commit/${commit.sha.slice(0, 8)}` : ''
  const allowDelete = onDelete && (canDelete ? canDelete(item) : true)

  return (
    <div className="ref-row">
      <div className="ref-row__lead">
        <span className="ref-row__icon">
          <Icon icon={kind === 'branch' ? psBranch : psTag} size={16} />
        </span>
        <span className="ref-row__name">
          <Link to={filesHref}>{item.name}</Link>
        </span>
        <span className="ref-row__badges">
          {item.isDefault ? <Tag tone="info">{t('label.default')}</Tag> : null}
          {item.protected ? (
            <Tag tone="default">
              <Icon icon={lockIcon} size={11} />
              {t('label.protected')}
            </Tag>
          ) : null}
          {item.isMerge && !item.isDefault ? <Tag tone="success">{t('message.merged')}</Tag> : null}
        </span>
      </div>

      {item.detail ? <span className="ref-row__detail">{item.detail}</span> : null}

      <span className="ref-row__commit text-overflow">
        {commit ? (
          commitHref ? (
            <Link className="ref-row__commit-link" to={commitHref}>
              {commit.commit}
            </Link>
          ) : (
            commit.commit
          )
        ) : null}
      </span>

      <span className="ref-row__updater">
        <span className="ref-row__updater-avatar" aria-hidden="true">
          {updater.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="ref-row__updater-name">{updater.name}</span>
      </span>

      <span className="ref-row__time">
        {commit ? <FormattedTime timestamp={Number(commit.time)} /> : null}
      </span>

      {commit?.sha ? (
        <Link className="ref-row__hash" to={commitHref}>
          {commit.sha.slice(0, 7)}
        </Link>
      ) : null}

      <span className="ref-row__actions">
        {kind === 'branch' && !item.isDefault && onCreateMergeRequest ? (
          <Button
            size="sm"
            variant="text"
            startIcon={<Icon icon={mergeRequestIcon} size={14} />}
            onClick={() => onCreateMergeRequest(item.name)}
          >
            {t('repo.newMergeRequestShort')}
          </Button>
        ) : null}

        {kind === 'tag' && repositoryId ? (
          <Dropdown
            align="right"
            minWidth={148}
            trigger={
              <Button size="sm" variant="text" startIcon={<Icon icon={downloadIcon} size={14} />}>
                {t('repo.downloadArchive')}
              </Button>
            }
            items={[
              {
                key: 'zip',
                label: 'ZIP',
                onClick: () => {
                  window.location.href = repositoryArchiveUrl(repositoryId, item.name, 'zip')
                },
              },
              {
                key: 'targz',
                label: 'TAR.GZ',
                onClick: () => {
                  window.location.href = repositoryArchiveUrl(repositoryId, item.name, 'tar.gz')
                },
              },
            ]}
          />
        ) : null}

        {allowDelete ? (
          <Button size="sm" variant="text" tone="danger" onClick={() => onDelete(item.name)}>
            {t('label.delete')}
          </Button>
        ) : null}
      </span>
    </div>
  )
}
