import { useState } from 'react'

import { repositoryArchiveUrl } from '@/api/repository'
import type { CurrentUser } from '@/api/types'
import { CopyButton } from '@/components/unit/CopyButton'
import { Icon } from '@/components/unit/Icon'
import { downloadIcon } from '@/config/icons'
import {
  cloneUrls,
  getPreferredCloneProtocol,
  setPreferredCloneProtocol,
  type CloneProtocol,
} from '@/helpers/cloneUrl'
import { cn } from '@/helpers/cn'
import { useT } from '@/i18n'


export interface CloneBoxProps {
  user: Pick<CurrentUser, 'host' | 'ssh'> | null | undefined
  groupName: string
  repositoryName: string
  /** 传入仓库主键与有效引用时（非空仓库），底部额外提供 ZIP / TAR.GZ 源码包一键下载。 */
  repositoryId?: string
  defaultRef?: string | null
  className?: string
}

/**
 * 克隆与源码下载组件（DESIGN.md §6.12 / §7.4）。
 *
 * Segmented 切换 `HTTPS | SSH`（自动读写用户协议偏好），下方等宽只读输入 + 复制按钮；
 * 非空仓库同时提供 ZIP / TAR.GZ 归档下载入口。
 */
export function CloneBox({
  user,
  groupName,
  repositoryName,
  repositoryId,
  defaultRef,
  className,
}: CloneBoxProps) {
  const t = useT()
  const urls = cloneUrls(user, groupName, repositoryName)
  const [protocol, setProtocol] = useState<CloneProtocol>(() => {
    const preferred = getPreferredCloneProtocol()
    return preferred === 'ssh' && urls.ssh ? 'ssh' : 'https'
  })
  const activeProtocol: CloneProtocol = protocol === 'ssh' && urls.ssh ? 'ssh' : 'https'
  const value = activeProtocol === 'ssh' ? urls.ssh : urls.https

  const handleSelectProtocol = (next: CloneProtocol) => {
    setProtocol(next)
    setPreferredCloneProtocol(next)
  }

  return (
    <div className={cn('cf-clone-box', className)}>
      <div className="cf-clone-box__top">
        <div className="cf-clone-box__segment" role="tablist" aria-label={t('label.clone')}>
          {(['https', 'ssh'] as const)
            .filter((item) => (item === 'ssh' ? Boolean(urls.ssh) : true))
            .map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={activeProtocol === item}
                className={cn('cf-clone-box__option', activeProtocol === item && 'cf-clone-box__option--active')}
                onClick={() => handleSelectProtocol(item)}
              >
                {item.toUpperCase()}
              </button>
            ))}
        </div>

        {repositoryId && defaultRef ? (
          <div className="cf-clone-box__downloads">
            <a
              className="cf-clone-box__dl"
              href={repositoryArchiveUrl(repositoryId, defaultRef, 'zip')}
              download
            >
              <Icon icon={downloadIcon} size={14} />
              <span>{t('repo.downloadZip')}</span>
            </a>
            <a
              className="cf-clone-box__dl"
              href={repositoryArchiveUrl(repositoryId, defaultRef, 'tar.gz')}
              download
            >
              <Icon icon={downloadIcon} size={14} />
              <span>{t('repo.downloadTarGz')}</span>
            </a>
          </div>
        ) : null}
      </div>

      <div className="cf-clone-box__row">
        <input
          className="cf-clone-box__input"
          readOnly
          value={value}
          aria-label={t('label.clone')}
          onFocus={(e) => e.target.select()}
        />
        <CopyButton text={value} className="cf-clone-box__copy" />
      </div>
    </div>
  )
}
