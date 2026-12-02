import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'

import { fetchBlameInfo, fetchObject, fetchPathStack } from '@/api/repository'
import { isDirectoryView } from '@/api/types'
import type { BlameBlock, FileObject, ObjectEntry, ObjectView, PathStackEntry } from '@/api/types'
import { Button } from '@/components/unit/Button'
import { EmptyState } from '@/components/unit/EmptyState'
import { FormattedTime } from '@/components/unit/FormattedTime'
import { Icon } from '@/components/unit/Icon'
import { ListSkeleton } from '@/components/unit/Skeleton'
import { Table, TableWrap, TBody, TD, TR } from '@/components/unit/Table'
import { TextField } from '@/components/unit/TextField'
import { ObjectViewer } from '@/components/view/unit/ObjectViewer'
import { RepositoryEmpty } from '@/components/view/unit/RepositoryEmpty'
import { RevisionSelect } from '@/components/view/unit/RevisionSelect'
import { plSearch, psCommit, psFile, psFolder, psRepository } from '@/config/icons'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { resolveMember } from '@/helpers/members'
import { useT } from '@/i18n'


/**
 * 文件浏览页（`/{组}/{仓库}/files[/{path}]`）。
 */
export default function FileTree() {
  const t = useT()
  const { groupName, repositoryName } = useParams()
  const { summary, config } = useRepository()
  const { user } = useAppData()
  const navigate = useNavigate()
  const location = useLocation().pathname
  const [searchParams, setSearchParams] = useSearchParams()

  const rev = searchParams.get('rev') ?? ''
  const blameMode = searchParams.get('blame') === '1'
  const defaultBranch = config?.repository.defaultBranch || 'master'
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
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadSeq = useRef(0)
  const isEmptyRepo = (config?.branches?.length ?? 0) === 0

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
      const readmeEntry = view.object.find(
        (entry) => entry.name.toLowerCase() === 'readme.md',
      )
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

  const handleSelectRevision = useCallback(
    (nextRef: string) => {
      const encodedPath = path
        ? `/${path.split('/').map(encodeURIComponent).join('/')}`
        : ''
      navigate(`${base}/files${encodedPath}?rev=${encodeURIComponent(nextRef)}`)
    },
    [base, navigate, path],
  )

  const file = object?.type === 'blob' ? (object.object as FileObject) : null

  const sortedEntries = useMemo(() => {
    const list = isDirectoryView(object) ? object.object : []
    const rank = (entry: ObjectEntry) => (entry.type === 'tree' ? 0 : entry.type === 'commit' ? 1 : 2)
    return [...list].sort((left, right) => rank(left) - rank(right))
  }, [object])

  const visibleEntries = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (!needle) {
      return sortedEntries
    }
    return sortedEntries.filter((entry) => entry.name.toLowerCase().includes(needle))
  }, [sortedEntries, filter])

  const crumbs = stack.map((entry) => entry.name)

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
    ? `${base}/commits/${encodeURIComponent(effectiveRev)}/${path.split('/').map(encodeURIComponent).join('/')}`
    : `${base}/commits/${encodeURIComponent(effectiveRev)}`

  return (
    <div className="page">
      {!isEmptyRepo ? (
        <div className="file-toolbar">
          <div className="file-toolbar__left">
            <RevisionSelect
              value={effectiveRev}
              branches={config?.branches ?? []}
              tags={config?.tags ?? []}
              defaultBranch={config?.repository.defaultBranch}
              repositoryBase={base}
              onSelect={handleSelectRevision}
            />
            <nav className="breadcrumb breadcrumb--mono" aria-label={t('menu.file_pl')}>
              <Link className="breadcrumb__link" to={`${base}/files?rev=${encodeURIComponent(effectiveRev)}`}>
                {repositoryName}
              </Link>
              {crumbs.map((name, index) => {
                const sub = `${base}/files/${crumbs
                  .slice(0, index + 1)
                  .map(encodeURIComponent)
                  .join('/')}?rev=${encodeURIComponent(effectiveRev)}`
                const isLast = index === crumbs.length - 1
                return (
                  <span key={sub} className="breadcrumb__item">
                    <span className="breadcrumb__sep">/</span>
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
          </div>

          {!file ? (
            <div className="file-toolbar__right">
              <TextField
                containerClassName="file-toolbar__search"
                placeholder={t('repo.filterFilesPlaceholder')}
                value={filter}
                startAdornment={<Icon icon={plSearch} size={16} />}
                onChange={(event) => setFilter(event.target.value)}
              />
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
        <div className="list-sheet">
          {object?.commit ? (
            (() => {
              const commitAuthor = resolveMember(config?.members, object.commit.email)
              return (
                <div className="file-sheet-head">
                  <span className="file-sheet-head__avatar" aria-hidden="true">
                    {(commitAuthor?.name ?? object.commit.email).slice(0, 1).toUpperCase()}
                  </span>
                  <span className="file-sheet-head__author">{commitAuthor?.name ?? object.commit.email}</span>
                  <Link className="file-sheet-head__message text-overflow" to={`${base}/commit/${object.commit.sha.slice(0, 8)}`}>
                    {object.commit.commit}
                  </Link>
                  <Link className="file-sheet-head__hash" to={`${base}/commit/${object.commit.sha.slice(0, 8)}`}>
                    {object.commit.sha.slice(0, 7)}
                  </Link>
                  <span className="file-sheet-head__time">
                    <FormattedTime timestamp={object.commit.time} />
                  </span>
                  <span className="file-sheet-head__spacer" aria-hidden="true" />
                  <Link
                    className="file-sheet-head__history"
                    to={historyHref}
                    aria-label={t('label.history')}
                    title={t('label.history')}
                  >
                    <Icon icon={psCommit} size={16} />
                  </Link>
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
                  {visibleEntries.map((entry) => {
                    if (entry.type === 'commit') {
                      return (
                        <TR key={entry.object + entry.name}>
                          <TD className="file-table__name-cell">
                            <span className="file-table__name file-table__name--static" title={entry.url}>
                              <Icon icon={psRepository} size={16} />
                              <span className="file-table__name-label">{entry.name}</span>
                              <span className="file-table__submodule">@{entry.object.slice(0, 8)}</span>
                            </span>
                          </TD>
                          <TD className="file-table__commit-cell" />
                          <TD className="file-table__time-cell" />
                        </TR>
                      )
                    }
                    const encodedSubPath = path
                      ? `${path.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(entry.name)}`
                      : encodeURIComponent(entry.name)
                    const href = `${base}/files/${encodedSubPath}?rev=${encodeURIComponent(effectiveRev)}`
                    return (
                      <TR key={entry.object + entry.name}>
                        <TD className="file-table__name-cell">
                          <Link className="file-table__name" to={href}>
                            <Icon
                              icon={entry.type === 'tree' ? psFolder : psFile}
                              size={16}
                              className={entry.type === 'tree' ? 'file-table__folder-icon' : 'file-table__file-icon'}
                            />
                            <span className="file-table__name-label">{entry.name}</span>
                          </Link>
                        </TD>
                        <TD className="file-table__commit-cell">
                          {entry.commit ? (
                            <Link className="file-table__commit" to={`${base}/commit/${entry.commit.sha.slice(0, 8)}`}>
                              {entry.commit.commit}
                            </Link>
                          ) : null}
                        </TD>
                        <TD className="file-table__time-cell">
                          {entry.commit ? <FormattedTime timestamp={entry.commit.time} /> : null}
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
}
