import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import type { BlameBlock, FileObject } from '@/api/types'
import { Button } from '@/components/unit/Button'
import { CodeViewer } from '@/components/unit/CodeViewer'
import { CopyButton } from '@/components/unit/CopyButton'
import { FormattedTime } from '@/components/unit/FormattedTime'
import { Icon } from '@/components/unit/Icon'
import { psFile, readmeIcon } from '@/config/icons'
import { formatBytes } from '@/helpers/format'
import { isMarkdownFilePath, type MarkdownContext } from '@/helpers/markdown'
import { useT } from '@/i18n'


/** Markdown 渲染器按需加载。 */
const MarkdownView = lazy(() => import('@/components/view/unit/MarkdownView'))

type DisplayMode = 'oversize' | 'empty' | 'markdown' | 'text' | 'image' | 'video' | 'unknown'

function displayModeOf(file: FileObject, path: string): DisplayMode {
  if (file.oversize) {
    return 'oversize'
  }
  if ((file.size ?? 0) <= 0) {
    return 'empty'
  }
  const mime = file.mime ?? ''
  if (mime.startsWith('text/') || mime === 'application/xml' || mime === 'text/xml') {
    return isMarkdownFilePath(path) ? 'markdown' : 'text'
  }
  if (mime.startsWith('image/')) {
    return 'image'
  }
  if (mime === 'video/mp4') {
    return 'video'
  }
  return 'unknown'
}

function parseLineHash(hash: string): number | undefined {
  const match = /^#L(\d+)$/i.exec(hash)
  if (!match) {
    return undefined
  }
  const num = Number(match[1])
  return Number.isInteger(num) && num > 0 ? num : undefined
}

export interface ObjectViewerProps {
  /** 文件内容（`repository/object` 返回的 blob）。 */
  file: FileObject
  /** 完整路径（展示 + 复制用）。 */
  path: string
  /** 跳转前缀（`/{组}/{仓库}`）。 */
  base: string
  /** 当前 ref（历史 / blame 跳转用）。 */
  rev: string
  /** 仓库主键（可选；用于 Markdown 相对图片走 `/api/repository/raw`）。 */
  repositoryId?: string
  /** blame 归属区间（可选）。 */
  blame?: BlameBlock[]
  /** 是否处于 blame 模式。 */
  blameMode?: boolean
  /** 切换 blame 模式。 */
  onToggleBlame?: () => void
  /** 目录页底部内嵌 README 模式：收敛头部，不堆叠单文件专属按钮。 */
  readmeMode?: boolean
}

/**
 * 文件内容查看器（DESIGN.md §6 G4/G5：粘性实色文件头 + 行数/体积元信息 + 行锚点高亮）。
 */
export function ObjectViewer({
  file,
  path,
  base,
  rev,
  repositoryId,
  blame,
  blameMode = false,
  onToggleBlame,
  readmeMode = false,
}: ObjectViewerProps) {
  const t = useT()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const [showSource, setShowSource] = useState(false)
  const [selectedLine, setSelectedLine] = useState<number | undefined>(() => parseLineHash(hash))

  useEffect(() => {
    const parsed = parseLineHash(hash)
    setSelectedLine(parsed)
    if (parsed && !readmeMode) {
      const timer = window.setTimeout(() => {
        document.getElementById(`L${parsed}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }, 60)
      return () => window.clearTimeout(timer)
    }
  }, [hash, path, readmeMode])

  const mode = displayModeOf(file, path)
  const isText = mode === 'text' || mode === 'markdown'
  const raw = file.raw ?? ''

  const lineCount = useMemo(() => {
    if (!isText || !raw) {
      return 0
    }
    return raw.split('\n').length
  }, [isText, raw])

  const markdownContext = useMemo<MarkdownContext | undefined>(() => {
    if (mode !== 'markdown') {
      return undefined
    }
    return {
      kind: 'repo',
      repositoryId: repositoryId ?? '',
      base,
      rev,
      filePath: path,
    }
  }, [base, mode, path, repositoryId, rev])

  const handleSelectLine = (lineNo: number) => {
    setSelectedLine(lineNo)
    window.history.replaceState(null, '', `#L${lineNo}`)
  }

  return (
    <div className={readmeMode ? 'file-view file-view--readme' : 'file-view'}>
      <div className={readmeMode ? 'file-view__head file-view__head--static' : 'file-view__head'}>
        <div className="file-view__meta">
          <Icon icon={readmeMode ? readmeIcon : psFile} size={16} className="file-view__icon" />
          <span className="file-view__path">{path}</span>
          {!readmeMode ? (
            <span className="file-view__size">
              {isText && lineCount > 0 ? `${t('repo.lineCount', { n: lineCount })} · ` : ''}
              {formatBytes(file.size ?? 0)}
            </span>
          ) : null}
          {!readmeMode ? (
            <CopyButton text={path} label={t('label.copyPath')} message={t('label.copyPath')} />
          ) : null}
          {isText && (!readmeMode || showSource) ? (
            <CopyButton text={raw} label={t('label.copyCode')} message={t('label.copyCode')} />
          ) : null}
        </div>

        <div className="file-view__actions">
          {mode === 'markdown' ? (
            <Button variant="text" size="sm" onClick={() => setShowSource((value) => !value)}>
              {showSource ? t('message.displayRendereFile') : t('message.displaySource')}
            </Button>
          ) : null}
          {!readmeMode ? (
            <>
              <Button
                variant="outlined"
                size="sm"
                onClick={() =>
                  navigate(
                    `${base}/commits/${encodeURIComponent(rev)}/${path
                      .split('/')
                      .map(encodeURIComponent)
                      .join('/')}`,
                  )
                }
              >
                {t('label.history')}
              </Button>
              {isText && onToggleBlame ? (
                <Button variant="outlined" size="sm" onClick={onToggleBlame}>
                  {blameMode ? t('label.normal') : t('label.blame')}
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {!readmeMode && blameMode && blame && blame.length > 0 ? (
        <div className="blame-list">
          {blame.map((block) => (
            <div className="blame-row" key={`${block.start}-${block.commit.sha}`}>
              <span className="blame-row__lines">
                L{block.start}–{block.start + block.length - 1}
              </span>
              <Link className="blame-row__commit" to={`${base}/commit/${block.commit.sha.slice(0, 8)}`}>
                {block.commit.commit}
              </Link>
              <Link className="blame-row__sha" to={`${base}/commit/${block.commit.sha.slice(0, 8)}`}>
                {block.commit.sha.slice(0, 7)}
              </Link>
              <FormattedTime timestamp={Number(block.commit.time)} />
            </div>
          ))}
        </div>
      ) : null}

      <div className="file-view__body">
        {mode === 'oversize' ? (
          <div className="file-view__placeholder">{t('message.fileContentOversize')}</div>
        ) : null}
        {mode === 'empty' ? (
          <div className="file-view__placeholder">{t('message.fileContentEmpty')}</div>
        ) : null}
        {mode === 'unknown' || file.unsupport ? (
          <div className="file-view__placeholder">{t('message.fileTypeNotSupport')}</div>
        ) : null}
        {mode === 'image' && file.base64Encoded ? (
          <img
            className="file-view__media"
            src={`data:${file.mime};base64,${file.base64Encoded}`}
            alt={path}
          />
        ) : null}
        {mode === 'video' && file.base64Encoded ? (
          <video className="file-view__media" controls>
            <source src={`data:${file.mime};base64,${file.base64Encoded}`} type={file.mime} />
          </video>
        ) : null}
        {mode === 'text' ? (
          <CodeViewer
            raw={raw}
            path={path}
            focusLine={readmeMode ? undefined : selectedLine}
            onSelectLine={readmeMode ? undefined : handleSelectLine}
          />
        ) : null}
        {mode === 'markdown' ? (
          <>
            <div hidden={!showSource}>
              <CodeViewer
                raw={raw}
                path={path}
                focusLine={readmeMode ? undefined : selectedLine}
                onSelectLine={readmeMode ? undefined : handleSelectLine}
              />
            </div>
            <div hidden={showSource} className="file-view__markdown">
              <Suspense fallback={<div className="file-view__placeholder">{t('label.loading')}</div>}>
                <MarkdownView raw={raw} context={markdownContext} />
              </Suspense>
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}
