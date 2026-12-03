import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'

import { fetchBlameInfo, fetchObject, fetchPathStack } from '@/api/repository'
import { isDirectoryView } from '@/api/types'
import type { BlameBlock, FileObject, ObjectEntry, ObjectView, PathStackEntry } from '@/api/types'
import { Avatar } from '@/components/unit/Avatar'
import { Button } from '@/components/unit/Button'
import { CopyButton } from '@/components/unit/CopyButton'
import { EmptyState } from '@/components/unit/EmptyState'
import { FormattedTime } from '@/components/unit/FormattedTime'
import { Icon } from '@/components/unit/Icon'
import { ListSkeleton } from '@/components/unit/Skeleton'
import { Table, TableWrap, TBody, TD, TR } from '@/components/unit/Table'
import { TextField } from '@/components/unit/TextField'
import { ClonePopover } from '@/components/view/unit/ClonePopover'
import { ObjectViewer } from '@/components/view/unit/ObjectViewer'
import { RepoAboutSidebar } from '@/components/view/unit/RepoAboutSidebar'
import { RepositoryEmpty } from '@/components/view/unit/RepositoryEmpty'
import { RevisionSelect } from '@/components/view/unit/RevisionSelect'
import { avatarUrl } from '@/config/constants'
import {
  closeIcon,
  moreIcon,
  plSearch,
  psBranch,
  psClock,
  psFile,
  psFolder,
  psRepository,
  psTag,
} from '@/config/icons'
import { PermissionCode, Role, hasPermission } from '@/config/uac'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { formatNumber } from '@/helpers/format'
import { resolveMember } from '@/helpers/members'
import { useT } from '@/i18n'

/** 30 天内以相对时间展示（悬停显示精确到秒的绝对时间），超出自动回落为精确时间。 */
const RELATIVE_TIME_HOURS = 24 * 30

const README_PRIORITY = ['readme.md', 'readme.markdown', 'readme.txt', 'readme']

function findReadmeEntry(entries: ReadonlyArray<ObjectEntry>): ObjectEntry | undefined {
  for (const target of README_PRIORITY) {
    const matched = entries.find(
      (entry) => entry.type !== 'tree' && entry.type !== 'commit' && entry.name.toLowerCase() === target,
    )
    if (matched) {
      return matched
    }
  }
  return undefined
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function encodeSubPath(segments: ReadonlyArray<string>): string {
  return segments.map(encodeURIComponent).join('/')
}

/**
 * 仓库文件浏览页（`/{组}/{仓库}/files[/{path}]`）。
 *
 * 布局结构（GitHub 口径 + DESIGN.md v5 §6 G4/G5）：
 *   - 根目录：75/25 双栏（左：工具栏 + 文件列表纸页 + README 纸页｜右：吸顶「关于」纸页）；
 *   - 子目录 / 单文件视图：自动隐藏右侧「关于」栏，100% 通栏专注浏览目录与阅读源码；
 *   - 快捷操作：`b` 切换分支/标签，`/` 聚焦当前目录筛选，`Esc` 清空筛选。
 */
export default function FileTree() {
  const t = useT()
  const { groupName, repositoryName } = useParams()
  const { summary, config } = useRepository()
  const { user, repositories } = useAppData()
  const navigate = useNavigate()
  const location = useLocation().pathname
  const [searchParams, setSearchParams] = useSearchParams()

  const rev = searchParams.get('rev') ?? ''
  const blameMode = searchParams.get('blame') === '1'
  const defaultBranch = config?.repository.defaultBranch || config?.branches?.[0]?.name || 'master'
  const effectiveRev = rev || defaultBranch
  const base = `/${groupName}/${repositoryName}`

  const path = useMemo(() => {
    const marker = `/${groupName}/${repositoryName}/files`
    const raw = location.startsWith(marker) ? location.slice(marker.length).replace(/^\//, '') : ''
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }, [location, groupName, repositoryName])

  const [stack, setStack] = useState<PathStackEntry[]>([])
  const [object, setObject] = useState<ObjectView | null>(null)
  const [readme, setReadme] = useState<ObjectView | null>(null)
  const [readmeName, setReadmeName] = useState('')
  const [blame, setBlame] = useState<BlameBlock[]>([])
  const [filter, setFilter] = useState('')
  const [commitDetailOpen, setCommitDetailOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadSeq = useRef(0)
  const filterInputRef = useRef<HTMLInputElement>(null)
  const isEmptyRepo = (config?.branches?.length ?? 0) === 0
  const isRoot = !path

  const forkSource = useMemo(
    () => repositories.find((item) => item.id === config?.repository.forkFrom) ?? null,
    [repositories, config?.repository.forkFrom],
  )
  const role = summary?.role ?? Role.NO_PERMISSION
  const canManageRepo =
    hasPermission(role, PermissionCode.REPO_CHANGE_INFO) || role >= Role.MAINTAINER

  const load = useCallback(async () => {
    if (!summary) {
      return
    }
    const seq = loadSeq.current + 1
    loadSeq.current = seq
    setLoading(true)
    setError(null)
    setStack([])
    setObject(null)
    setReadme(null)
    setReadmeName('')
    setBlame([])
    setFilter('')
    setCommitDetailOpen(false)

    if (isEmptyRepo) {
      return
    }

    const entries = path
      ? await fetchPathStack({ repositoryKey: summary.id, revision: effectiveRev, path })
      : []
    const calculatedPath = entries.map((entry) => entry.name).join('/')
    const parent = entries.length > 0 ? entries[entries.length - 1].object : effectiveRev
    const view = await fetchObject({
      repositoryKey: summary.id,
      parent,
      path: calculatedPath,
      revision: effectiveRev,
    })
    if (seq !== loadSeq.current) {
      return
    }
    setStack(entries)
    setObject(view)

    if (isDirectoryView(view)) {
      const readmeEntry = findReadmeEntry(view.object)
      if (readmeEntry) {
        const readmeView = await fetchObject({
          repositoryKey: summary.id,
          parent: readmeEntry.object,
          path: calculatedPath ? `${calculatedPath}/${readmeEntry.name}` : readmeEntry.name,
          revision: effectiveRev,
        })
        if (seq !== loadSeq.current) {
          return
        }
        setReadme(readmeView)
        setReadmeName(readmeEntry.name)
      }
    }

    if (blameMode && view.type === 'blob') {
      const result = await fetchBlameInfo({
        repositoryKey: summary.id,
        revision: effectiveRev,
        path: calculatedPath,
      })
      if (seq !== loadSeq.current) {
        return
      }
      setBlame(result.blame)
    }
  }, [summary, effectiveRev, path, blameMode, isEmptyRepo])

  useEffect(() => {
    let cancelled = false
    load()
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t('base_error_message'))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [load, t])

  const file = object?.type === 'blob' ? (object.object as FileObject) : null

  useEffect(() => {
    if (isEmptyRepo || file) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (isEditableElement(event.target)) {
        return
      }
      event.preventDefault()
      filterInputRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isEmptyRepo, file])

  const handleSelectRevision = useCallback(
    (nextRef: string) => {
      const encodedPath = path ? `/${encodeSubPath(path.split('/'))}` : ''
      navigate(`${base}/files${encodedPath}?rev=${encodeURIComponent(nextRef)}`)
    },
    [base, navigate, path],
  )

  const sortedEntries = useMemo(() => {
    const list = isDirectoryView(object) ? object.object : []
    const rank = (entry: ObjectEntry) => (entry.type === 'tree' ? 0 : entry.type === 'commit' ? 1 : 2)
    return [...list].sort((left, right) => {
      const diff = rank(left) - rank(right)
      if (diff !== 0) {
        return diff
      }
      return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
    })
  }, [object])

  const visibleEntries = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (!needle) {
      return sortedEntries
    }
    return sortedEntries.filter((entry) => entry.name.toLowerCase().includes(needle))
  }, [sortedEntries, filter])

  const crumbs = useMemo(() => {
    if (stack.length > 0) {
      return stack.map((entry) => entry.name)
    }
    return path ? path.split('/').filter(Boolean) : []
  }, [stack, path])

  const parentHref = useMemo(() => {
    if (crumbs.length === 0) {
      return null
    }
    const parentSegments = crumbs.slice(0, -1)
    const encoded = parentSegments.length > 0 ? `/${encodeSubPath(parentSegments)}` : ''
    return `${base}/files${encoded}?rev=${encodeURIComponent(effectiveRev)}`
  }, [crumbs, base, effectiveRev])

  const toggleBlame = () => {
    const params = new URLSearchParams(searchParams)
    if (blameMode) {
      params.delete('blame')
    } else {
      params.set('blame', '1')
    }
    setSearchParams(params)
  }

  const historyHref = path
    ? `${base}/commits/${encodeURIComponent(effectiveRev)}/${encodeSubPath(path.split('/'))}`
    : `${base}/commits/${encodeURIComponent(effectiveRev)}`

  const commitDetailText = useMemo(() => {
    const detail = object?.commit?.detail?.trim() ?? ''
    if (!detail) {
      return ''
    }
    const subject = object?.commit?.commit?.trim() ?? ''
    if (detail === subject) {
      return ''
    }
    if (subject && detail.startsWith(subject)) {
      return detail.slice(subject.length).trim()
    }
    return detail
  }, [object?.commit])

  const showAbout = !isEmptyRepo && isRoot && !file && Boolean(config)
  const branchCount = config?.branches?.length ?? 0
  const tagCount = config?.tags?.length ?? 0
  const commitCount = config?.count?.commit ?? 0

  const mainStage = (
    <div className="repo-code-layout__main">
      {!isEmptyRepo ? (
        <div className="file-toolbar">
          <div className="file-toolbar__left">
            <RevisionSelect
              value={effectiveRev}
              branches={config?.branches ?? []}
              tags={config?.tags ?? []}
              defaultBranch={config?.repository.defaultBranch}
              repositoryBase={base}
              enableShortcut
              onSelect={handleSelectRevision}
            />

            {isRoot && !file ? (
              <div className="file-toolbar__refs">
                <Link className="file-toolbar__ref-link" to={`${base}/branches`}>
                  <Icon icon={psBranch} size={14} />
                  <span>{t('repo.branchesCount', { n: branchCount })}</span>
                </Link>
                <Link className="file-toolbar__ref-link" to={`${base}/tags`}>
                  <Icon icon={psTag} size={14} />
                  <span>{t('repo.tagsCount', { n: tagCount })}</span>
                </Link>
              </div>
            ) : (
              <div className="file-toolbar__path-wrap">
                <nav className="breadcrumb breadcrumb--mono" aria-label={t('menu.file_pl')}>
                  <Link
                    className="breadcrumb__link"
                    to={`${base}/files?rev=${encodeURIComponent(effectiveRev)}`}
                  >
                    {repositoryName}
                  </Link>
                  {crumbs.map((name, index) => {
                    const sub = `${base}/files/${encodeSubPath(crumbs.slice(0, index + 1))}?rev=${encodeURIComponent(effectiveRev)}`
                    const isLast = index === crumbs.length - 1
                    return (
                      <span key={sub} className="breadcrumb__item">
                        <span className="breadcrumb__sep" aria-hidden="true">/</span>
                        {isLast ? (
                          <span className="breadcrumb__current">{name}</span>
                        ) : (
                          <Link className="breadcrumb__link" to={sub}>
                            {name}
                          </Link>
                        )}
                      </span>
                    )
                  })}
                </nav>
                {path ? (
                  <CopyButton
                    text={path}
                    label={t('label.copyPath')}
                    message={t('label.copyPath')}
                    className="file-toolbar__copy-path"
                  />
                ) : null}
              </div>
            )}
          </div>

          {!file ? (
            <div className="file-toolbar__right">
              <TextField
                inputRef={filterInputRef}
                containerClassName="file-toolbar__search"
                placeholder={t('repo.filterFilesShortPlaceholder')}
                value={filter}
                startAdornment={<Icon icon={plSearch} size={15} />}
                endAdornment={
                  filter ? (
                    <button
                      type="button"
                      className="file-filter__clear"
                      aria-label={t('repo.clearFilter')}
                      title={t('repo.clearFilter')}
                      onClick={() => {
                        setFilter('')
                        filterInputRef.current?.focus()
                      }}
                    >
                      <Icon icon={closeIcon} size={14} />
                    </button>
                  ) : (
                    <kbd className="file-filter__kbd" aria-hidden="true">/</kbd>
                  )
                }
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    if (filter) {
                      setFilter('')
                    } else {
                      event.currentTarget.blur()
                    }
                  }
                }}
                onChange={(event) => setFilter(event.target.value)}
              />

              {config ? (
                <ClonePopover
                  user={user}
                  groupName={config.group.name}
                  repositoryName={config.repository.name}
                  repositoryId={config.repository.id}
                  activeRef={effectiveRev}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="list-sheet">
          <EmptyState
            title={path ? t('repo.pathMissingOnRef', { s: effectiveRev }) : error}
            notice={path ? error : undefined}
            action={
              path ? (
                <Button
                  variant="contained"
                  onClick={() => navigate(`${base}/files?rev=${encodeURIComponent(effectiveRev)}`)}
                >
                  {t('repo.backToRepoRoot')}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : null}

      {loading ? (
        <div className="list-sheet">
          <ListSkeleton rows={6} />
        </div>
      ) : null}

      {!loading && !error && !file && (object?.commit || sortedEntries.length > 0) ? (
        <div className="list-sheet file-sheet">
          {object?.commit ? (
            (() => {
              const commit = object.commit
              const commitAuthor = resolveMember(config?.members, commit.email)
              const authorName = commitAuthor?.name ?? commit.email
              const shortSha = commit.sha.slice(0, 7)
              const commitHref = `${base}/commit/${commit.sha.slice(0, 8)}`
              return (
                <div className="file-sheet-head-wrap">
                  <div className="file-sheet-head">
                    <div className="file-sheet-head__left">
                      <Avatar
                        size="sm"
                        src={commitAuthor?.icon ? avatarUrl(commitAuthor.icon) : undefined}
                        name={authorName}
                        className="file-sheet-head__avatar"
                      />
                      <span className="file-sheet-head__author" title={commit.email}>
                        {authorName}
                      </span>
                      <Link
                        className="file-sheet-head__message text-overflow"
                        to={commitHref}
                        title={commit.commit}
                      >
                        {commit.commit}
                      </Link>
                      {commitDetailText ? (
                        <button
                          type="button"
                          className="file-sheet-head__more"
                          aria-expanded={commitDetailOpen}
                          aria-label={t('repo.toggleCommitDetail')}
                          title={t('repo.toggleCommitDetail')}
                          onClick={() => setCommitDetailOpen((prev) => !prev)}
                        >
                          <Icon icon={moreIcon} size={14} />
                        </button>
                      ) : null}
                    </div>

                    <div className="file-sheet-head__right">
                      <span className="file-sheet-head__sha-group">
                        <Link
                          className="file-sheet-head__hash"
                          to={commitHref}
                          title={commit.sha}
                        >
                          {shortSha}
                        </Link>
                        <CopyButton
                          text={commit.sha}
                          label={t('repo.copyCommitSha')}
                          className="file-sheet-head__copy"
                        />
                      </span>
                      <span className="file-sheet-head__time">
                        <FormattedTime
                          timestamp={commit.time}
                          relativeWithinHours={RELATIVE_TIME_HOURS}
                        />
                      </span>
                      <Link className="file-sheet-head__history" to={historyHref}>
                        <Icon icon={psClock} size={15} />
                        <span>
                          {isRoot && commitCount > 0
                            ? t('repo.commitsCount', { n: formatNumber(commitCount) })
                            : t('label.history')}
                        </span>
                      </Link>
                    </div>
                  </div>

                  {commitDetailOpen && commitDetailText ? (
                    <pre className="file-sheet-head__detail">{commitDetailText}</pre>
                  ) : null}
                </div>
              )
            })()
          ) : null}

          {sortedEntries.length > 0 && visibleEntries.length === 0 ? (
            <EmptyState
              title={t('repo.noMatchingFile')}
              action={
                <Button variant="outlined" onClick={() => setFilter('')}>
                  {t('repo.clearFilters')}
                </Button>
              }
            />
          ) : sortedEntries.length > 0 ? (
            <TableWrap className="file-table-wrap">
              <Table className="cf-table--file">
                <TBody>
                  {parentHref && !filter.trim() ? (
                    <TR className="file-table__parent-row">
                      <TD colSpan={3} className="file-table__name-cell">
                        <Link
                          className="file-table__name file-table__parent-link"
                          to={parentHref}
                          title={t('repo.parentDir')}
                        >
                          <Icon icon={psFolder} size={16} weight="fill" className="file-table__folder-icon" />
                          <span className="file-table__name-label">..</span>
                        </Link>
                      </TD>
                    </TR>
                  ) : null}

                  {visibleEntries.map((entry) => {
                    if (entry.type === 'commit') {
                      return (
                        <TR key={entry.object + entry.name}>
                          <TD className="file-table__name-cell">
                            <span className="file-table__name file-table__name--static" title={entry.url || entry.name}>
                              <Icon icon={psRepository} size={16} className="file-table__sub-icon" />
                              <span className="file-table__name-label">{entry.name}</span>
                              <span className="file-table__submodule">@{entry.object.slice(0, 8)}</span>
                            </span>
                          </TD>
                          <TD className="file-table__commit-cell">
                            {entry.commit ? (
                              <Link
                                className="file-table__commit"
                                to={`${base}/commit/${entry.commit.sha.slice(0, 8)}`}
                                title={entry.commit.commit}
                              >
                                {entry.commit.commit}
                              </Link>
                            ) : null}
                          </TD>
                          <TD className="file-table__time-cell">
                            {entry.commit ? (
                              <FormattedTime
                                timestamp={entry.commit.time}
                                relativeWithinHours={RELATIVE_TIME_HOURS}
                              />
                            ) : null}
                          </TD>
                        </TR>
                      )
                    }

                    const isFolder = entry.type === 'tree'
                    const encodedSubPath = path
                      ? `${encodeSubPath(path.split('/'))}/${encodeURIComponent(entry.name)}`
                      : encodeURIComponent(entry.name)
                    const href = `${base}/files/${encodedSubPath}?rev=${encodeURIComponent(effectiveRev)}`
                    return (
                      <TR key={entry.object + entry.name}>
                        <TD className="file-table__name-cell">
                          <Link className="file-table__name" to={href} title={entry.name}>
                            <Icon
                              icon={isFolder ? psFolder : psFile}
                              size={16}
                              weight={isFolder ? 'fill' : 'regular'}
                              className={isFolder ? 'file-table__folder-icon' : 'file-table__file-icon'}
                            />
                            <span className="file-table__name-label">{entry.name}</span>
                          </Link>
                        </TD>
                        <TD className="file-table__commit-cell">
                          {entry.commit ? (
                            <Link
                              className="file-table__commit"
                              to={`${base}/commit/${entry.commit.sha.slice(0, 8)}`}
                              title={entry.commit.commit}
                            >
                              {entry.commit.commit}
                            </Link>
                          ) : null}
                        </TD>
                        <TD className="file-table__time-cell">
                          {entry.commit ? (
                            <FormattedTime
                              timestamp={entry.commit.time}
                              relativeWithinHours={RELATIVE_TIME_HOURS}
                            />
                          ) : null}
                        </TD>
                      </TR>
                    )
                  })}
                </TBody>
              </Table>
            </TableWrap>
          ) : null}
        </div>
      ) : null}

      {!loading && !error && !file && sortedEntries.length === 0 && !isEmptyRepo ? (
        <div className="list-sheet">
          <EmptyState imageName="commits-empty.png" title={t('message._S_listEmpty', { s: t('label.file') })} />
        </div>
      ) : null}

      {!loading && !error && file ? (
        <ObjectViewer
          file={file}
          path={path}
          base={base}
          rev={effectiveRev}
          repositoryId={summary?.id}
          blame={blame}
          blameMode={blameMode}
          onToggleBlame={toggleBlame}
        />
      ) : null}

      {!loading && !error && readme?.type === 'blob' ? (
        <ObjectViewer
          file={readme.object as FileObject}
          path={path ? `${path}/${readmeName}` : readmeName}
          base={base}
          rev={effectiveRev}
          repositoryId={summary?.id}
          readmeMode
        />
      ) : null}

      {!loading && isEmptyRepo ? (
        <RepositoryEmpty
          repositoryName={config?.repository.name ?? ''}
          groupName={config?.group.name ?? ''}
          user={user}
          defaultBranch={config?.repository.defaultBranch}
        />
      ) : null}
    </div>
  )

  return (
    <div className="page">
      {showAbout && config ? (
        <div className="repo-code-layout">
          {mainStage}
          <RepoAboutSidebar
            config={config}
            base={base}
            canManageRepo={canManageRepo}
            forkSource={forkSource}
            onSelectTag={(tagName) => handleSelectRevision(tagName)}
          />
        </div>
      ) : (
        mainStage
      )}
    </div>
  )
}
