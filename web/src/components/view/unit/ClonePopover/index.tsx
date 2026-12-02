import { useEffect, useRef, useState } from 'react'

import { repositoryArchiveUrl } from '@/api/repository'
import type { CurrentUser } from '@/api/types'
import { Button } from '@/components/unit/Button'
import { CopyButton } from '@/components/unit/CopyButton'
import { Icon } from '@/components/unit/Icon'
import { caretDownIcon, codeIcon, downloadIcon } from '@/config/icons'
import {
  cloneUrls,
  getPreferredCloneProtocol,
  setPreferredCloneProtocol,
  type CloneProtocol,
} from '@/helpers/cloneUrl'
import { cn } from '@/helpers/cn'
import { useT } from '@/i18n'

export interface ClonePopoverProps {
  user: Pick<CurrentUser, 'host' | 'ssh'> | null | undefined
  groupName: string
  repositoryName: string
  repositoryId: string
  /** 当前浏览的分支或标签，归档下载按该引用打包。 */
  activeRef: string
}

/**
 * GitHub 风格克隆 / 源码下载弹出面板（DESIGN.md §7.7 CloneDropdown）。
 *
 * 位于文件列表工具栏右侧，点击向下弹出实色纸页，不撑开页面布局：
 *   - 顶部 HTTPS / SSH 协议切换（自动记忆用户偏好）；
 *   - 只读等宽克隆地址 + 一键复制 + 认证方式说明；
 *   - 底部按当前浏览的分支 / 标签下载 ZIP 或 TAR.GZ 源码归档。
 */
export function ClonePopover({
  user,
  groupName,
  repositoryName,
  repositoryId,
  activeRef,
}: ClonePopoverProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const urls = cloneUrls(user, groupName, repositoryName)
  const [protocol, setProtocol] = useState<CloneProtocol>(() => {
    const preferred = getPreferredCloneProtocol()
    return preferred === 'ssh' && urls.ssh ? 'ssh' : 'https'
  })
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const activeProtocol: CloneProtocol = protocol === 'ssh' && urls.ssh ? 'ssh' : 'https'
  const currentUrl = activeProtocol === 'ssh' ? urls.ssh : urls.https

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const handleSelectProtocol = (next: CloneProtocol) => {
    setProtocol(next)
    setPreferredCloneProtocol(next)
  }

  return (
    <div className="clone-popover-wrap" ref={wrapRef}>
      <Button
        ref={triggerRef}
        variant="contained"
        className="clone-popover__trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        startIcon={<Icon icon={codeIcon} size={15} />}
        endIcon={
          <Icon
            icon={caretDownIcon}
            size={12}
            className={cn('clone-popover__caret', open && 'clone-popover__caret--open')}
          />
        }
        onClick={() => setOpen((prev) => !prev)}
      >
        {t('repo.cloneCode')}
      </Button>

      {open ? (
        <div className="clone-popover" role="dialog" aria-label={t('repo.cloneTitle')}>
          <div className="clone-popover__section">
            <div className="clone-popover__head">
              <span className="clone-popover__title">{t('repo.cloneTitle')}</span>
              <div className="clone-popover__tabs" role="tablist" aria-label={t('label.clone')}>
                {(['https', 'ssh'] as const)
                  .filter((item) => (item === 'ssh' ? Boolean(urls.ssh) : true))
                  .map((item) => (
                    <button
                      key={item}
                      type="button"
                      role="tab"
                      aria-selected={activeProtocol === item}
                      className={cn(
                        'clone-popover__tab',
                        activeProtocol === item && 'clone-popover__tab--active',
                      )}
                      onClick={() => handleSelectProtocol(item)}
                    >
                      {item.toUpperCase()}
                    </button>
                  ))}
              </div>
            </div>

            <div className="clone-popover__input-row">
              <input
                className="clone-popover__input"
                readOnly
                value={currentUrl}
                aria-label={t('label.clone')}
                onFocus={(event) => event.target.select()}
              />
              <CopyButton
                text={currentUrl}
                label={t('repo.quickClone')}
                message={t('repo.copiedUrl')}
                className="clone-popover__copy"
              />
            </div>

            <p className="clone-popover__hint">
              {activeProtocol === 'ssh' ? t('repo.cloneSshTip') : t('repo.cloneHttpsTip')}
            </p>
          </div>

          {repositoryId && activeRef ? (
            <div className="clone-popover__downloads">
              <div className="clone-popover__dl-label">
                <span>{t('repo.downloadCurrentArchive')}</span>
                <span className="clone-popover__ref-chip">{activeRef}</span>
              </div>
              <a
                className="clone-popover__dl-item"
                href={repositoryArchiveUrl(repositoryId, activeRef, 'zip')}
                download
                onClick={() => setOpen(false)}
              >
                <Icon icon={downloadIcon} size={15} />
                <span>{t('repo.downloadZip')}</span>
              </a>
              <a
                className="clone-popover__dl-item"
                href={repositoryArchiveUrl(repositoryId, activeRef, 'tar.gz')}
                download
                onClick={() => setOpen(false)}
              >
                <Icon icon={downloadIcon} size={15} />
                <span>{t('repo.downloadTarGz')}</span>
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
