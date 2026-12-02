import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router'

import { fetchCommitDetail, fetchFileChanges } from '@/api/repository'
import type { CommitDetail as CommitDetailType, DiffFile, FileChanges, FileChangesLarge } from '@/api/types'
import { Avatar } from '@/components/unit/Avatar'
import { Button } from '@/components/unit/Button'
import { CopyButton } from '@/components/unit/CopyButton'
import { DiffViewer } from '@/components/unit/DiffViewer'
import { EmptyState } from '@/components/unit/EmptyState'
import { FormattedTime } from '@/components/unit/FormattedTime'
import { Icon } from '@/components/unit/Icon'
import { ListSkeleton } from '@/components/unit/Skeleton'
import { CommitRefs } from '@/components/view/unit/CommitRefs'
import { arrowLeftIcon, psFolder } from '@/config/icons'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { resolveMember } from '@/helpers/members'
import { useT } from '@/i18n'


/**
 * 提交详情（`/{组}/{仓库}/commit/{SHA}`，对齐 DESIGN.md §6 G6）。
 *
 * 移除此前在 RepositoryLayout 内重复渲染的第二个 `.repo-head`，
 * 重构为单张提交头部纸页（标题与多行提交正文分离、作者头像与时间、完整 SHA 芯片与复制、父提交展开与浏览文件）。
 */
export default function CommitDetail() {
  const t = useT()
  const navigate = useNavigate()
  const { groupName, repositoryName, hash } = useParams()
  const { summary, config } = useRepository()

  const [detail, setDetail] = useState<CommitDetailType | null>(null)
  const [files, setFiles] = useState<DiffFile[]>([])
  const [large, setLarge] = useState<FileChangesLarge | null>(null)
  const [showRefs, setShowRefs] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!summary || !hash) {
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)

    fetchCommitDetail(summary.id, hash)
      .then(async (info) => {
        if (cancelled) {
          return
        }
        setDetail(info)
        if (!info.sha) {
          return
        }
        const changes = await fetchFileChanges({
          repositoryKey: summary.id,
          modified: info.sha,
          original: info.parent ?? '',
        })
        if (cancelled) {
          return
        }
        if ('large' in changes) {
          setLarge(changes as FileChangesLarge)
          setFiles([])
        } else {
          setLarge(null)
          setFiles((changes as FileChanges).detail ?? [])
        }
      })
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
  }, [summary, hash, t])

  const author = resolveMember(config?.members, detail?.email ?? undefined)
  const base = `/${groupName}/${repositoryName}`
  const parentHashes = detail?.parent ? detail.parent.split(' ').filter(Boolean) : []

  const { subject, body } = useMemo(() => {
    const raw = (detail?.commit ?? '').trim()
    const newlineIdx = raw.indexOf('\n')
    if (newlineIdx === -1) {
      return { subject: raw, body: '' }
    }
    return {
      subject: raw.slice(0, newlineIdx).trim(),
      body: raw.slice(newlineIdx + 1).trim(),
    }
  }, [detail?.commit])

  return (
    <div className="page">
      {error ? <div className="auth-message">{error}</div> : null}

      {loading ? (
        <div className="list-sheet">
          <ListSkeleton rows={4} />
        </div>
      ) : null}

      {detail?.sha ? (
        <div className="commit-detail-card">
          <div className="commit-detail-card__top">
            <Button
              variant="text"
              size="sm"
              startIcon={<Icon icon={arrowLeftIcon} size={14} />}
              onClick={() => navigate(`${base}/commits`)}
            >
              {t('menu.commit_pl')}
            </Button>
            <div className="commit-detail-card__actions">
              <Button variant="outlined" size="sm" onClick={() => setShowRefs((value) => !value)}>
                {t('label.detail')}
              </Button>
              <Button
                variant="contained"
                size="sm"
                startIcon={<Icon icon={psFolder} size={14} />}
                onClick={() => navigate(`${base}/files?rev=${encodeURIComponent(detail.sha ?? '')}`)}
              >
                {t('label.browserFile')}
              </Button>
            </div>
          </div>

          <h2 className="commit-detail-card__subject">{subject}</h2>
          {body ? <pre className="commit-detail-card__body">{body}</pre> : null}

          <div className="commit-detail-card__meta">
            <div className="commit-detail-card__author">
              <Avatar size="sm" src={author.icon ?? undefined} name={author.name} />
              <span className="commit-detail-card__author-name">{author.name}</span>
              <span className="muted">
                <FormattedTime timestamp={Number(detail.time)} absolute />
              </span>
            </div>

            <div className="commit-detail-card__sha-wrap">
              <span className="commit-row__hash">{detail.sha}</span>
              <CopyButton text={detail.sha ?? ''} label={t('label.copy')} />
            </div>
          </div>

          {showRefs && summary ? (
            <CommitRefs
              repositoryKey={summary.id}
              parentHashes={parentHashes}
              currentHash={detail.sha}
              base={base}
            />
          ) : null}
        </div>
      ) : null}

      {large ? (
        <div className="list-sheet">
          <EmptyState title={t('message.diffFileToMany')} />
        </div>
      ) : null}

      {files.length > 0 ? <DiffViewer files={files} /> : null}

      {!loading && detail?.sha && files.length === 0 && !large ? (
        <div className="list-sheet">
          <EmptyState title={t('message.noFileChanged')} />
        </div>
      ) : null}
    </div>
  )
}
