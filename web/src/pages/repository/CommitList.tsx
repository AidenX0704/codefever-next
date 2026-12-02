import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { fetchCommitList } from '@/api/repository'
import type { Commit } from '@/api/types'
import { Button } from '@/components/unit/Button'
import { EmptyState } from '@/components/unit/EmptyState'
import { Icon } from '@/components/unit/Icon'
import { ListSkeleton } from '@/components/unit/Skeleton'
import { TextField } from '@/components/unit/TextField'
import { CommitRow } from '@/components/view/unit/CommitRow'
import { RevisionSelect } from '@/components/view/unit/RevisionSelect'
import { plSearch } from '@/config/icons'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { dayKey } from '@/helpers/format'
import { resolveMember } from '@/helpers/members'
import { useDebouncedValue } from '@/helpers/useDebouncedValue'
import { useT } from '@/i18n'


const PAGE_SIZE = 20

/**
 * 提交列表（`/{组}/{仓库}/commits[/{rev}[/*]]`）。
 */
export default function CommitList() {
  const t = useT()
  const navigate = useNavigate()
  const { groupName, repositoryName, rev: routeRev, '*': routePath } = useParams()
  const [params] = useSearchParams()
  const { summary, config } = useRepository()

  const defaultBranch = config?.repository.defaultBranch || 'master'
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, 250)
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [commits, setCommits] = useState<Commit[]>([])
  const [hasNext, setHasNext] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const effectiveRef = routeRev || params.get('rev') || defaultBranch
  const subPath = routePath ? routePath.replace(/^\/+/, '') : ''
  const base = `/${groupName}/${repositoryName}`

  const loadSeq = useRef(0)

  useEffect(() => {
    setPage(1)
    setKeyword('')
    setSearchInput('')
  }, [effectiveRef, subPath])

  useEffect(() => {
    const next = debouncedSearch.trim()
    if (next !== keyword) {
      setKeyword(next)
      setPage(1)
    }
  }, [debouncedSearch, keyword])

  useEffect(() => {
    if (!summary) {
      return
    }
    const seq = loadSeq.current + 1
    loadSeq.current = seq
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchCommitList({
      repositoryKey: summary.id,
      revision: effectiveRef,
      keyword,
      path: subPath,
      page,
      pagesize: PAGE_SIZE,
    })
      .then((list) => {
        if (cancelled || seq !== loadSeq.current) {
          return
        }
        setHasNext(list.length >= PAGE_SIZE)
        setCommits((prev) => (page === 1 ? list : [...prev, ...list]))
      })
      .catch((err: unknown) => {
        if (!cancelled && seq === loadSeq.current) {
          setError(err instanceof Error ? err.message : t('base_error_message'))
        }
      })
      .finally(() => {
        if (!cancelled && seq === loadSeq.current) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [summary, effectiveRef, keyword, page, subPath, t])

  const handleSelectRevision = useCallback(
    (nextRef: string) => {
      const encodedSub = subPath
        ? `/${subPath.split('/').map(encodeURIComponent).join('/')}`
        : ''
      navigate(`${base}/commits/${encodeURIComponent(nextRef)}${encodedSub}`)
    },
    [base, navigate, subPath],
  )

  const groups = useMemo(() => {
    const buckets = new Map<string, Commit[]>()
    commits.forEach((commit) => {
      const key = dayKey(Number(commit.time))
      const bucket = buckets.get(key)
      if (bucket) {
        bucket.push(commit)
      } else {
        buckets.set(key, [commit])
      }
    })
    return [...buckets.entries()].map(([date, list]) => ({ date, list }))
  }, [commits])

  return (
    <div className="page">
      {(config?.branches?.length ?? 0) > 0 ? (
        <div className="file-toolbar">
          <div className="file-toolbar__left">
            <RevisionSelect
              value={effectiveRef}
              branches={config?.branches ?? []}
              tags={config?.tags ?? []}
              defaultBranch={config?.repository.defaultBranch}
              repositoryBase={base}
              onSelect={handleSelectRevision}
            />
            {subPath ? (
              <div className="breadcrumb breadcrumb--mono">
                <Link className="breadcrumb__link" to={`${base}/commits/${encodeURIComponent(effectiveRef)}`}>
                  {repositoryName}
                </Link>
                <span className="breadcrumb__sep">/</span>
                <span className="breadcrumb__current">{subPath}</span>
              </div>
            ) : null}
          </div>
          <div className="file-toolbar__right">
            <TextField
              containerClassName="file-toolbar__search"
              placeholder={t('repo.searchCommitsPlaceholder')}
              value={searchInput}
              startAdornment={<Icon icon={plSearch} size={16} />}
              onChange={(event) => setSearchInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  setKeyword(searchInput.trim())
                  setPage(1)
                }
              }}
            />
          </div>
        </div>
      ) : null}

      {error ? <div className="auth-message">{error}</div> : null}

      {loading && page === 1 ? (
        <div className="list-sheet">
          <ListSkeleton rows={5} />
        </div>
      ) : !loading && commits.length === 0 ? (
        <div className="list-sheet">
          <EmptyState
            imageName="commits-empty.png"
            title={t('message.noCommitRecord')}
            action={
              keyword ? (
                <Button
                  variant="outlined"
                  onClick={() => {
                    setSearchInput('')
                    setKeyword('')
                  }}
                >
                  {t('repo.clearFilters')}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : commits.length > 0 ? (
        <div className="list-sheet">
          {groups.map((group) => (
            <div className="commit-group" key={group.date}>
              <div className="commit-group__title">
                {group.date} · {t('label._N_commit', { n: group.list.length })}
              </div>
              {group.list.map((commit) => (
                <CommitRow
                  key={commit.sha}
                  commit={commit}
                  linkBase={`${base}/commit`}
                  author={resolveMember(config?.members, commit.email)}
                  makeHref={
                    subPath
                      ? (sha8) => `${base}/files/${subPath}?rev=${encodeURIComponent(sha8)}`
                      : undefined
                  }
                />
              ))}
            </div>
          ))}
        </div>
      ) : null}

      {commits.length > 0 && hasNext ? (
        <div className="list-more">
          <Button
            variant="outlined"
            disabled={loading}
            onClick={() => setPage((value) => value + 1)}
          >
            {loading ? t('label.processing') : t('label.more')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
