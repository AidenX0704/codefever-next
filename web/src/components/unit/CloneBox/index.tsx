import { useState } from 'react'

import { repositoryArchiveUrl } from '@/api/repository'
import type { CurrentUser } from '@/api/types'
import { CopyButton } from '@/components/unit/CopyButton'
import { Icon } from '@/components/unit/Icon'
import { downloadIcon } from '@/config/icons'
import { cloneUrls } from '@/helpers/cloneUrl'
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
 * Segmented 切换 `SSH | HTTPS`，下方等宽只读输入 + 复制按钮；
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
  const [protocol, setProtocol] = useState<'ssh' | 'https'>('ssh')
  const urls = cloneUrls(user, groupName, repositoryName)
  const value = protocol === 'ssh' ? urls.ssh : urls.https

  return (
    <div className={cn('cf-clone-box', className)}>
      <div className="cf-clone-box__top">
        <div className="cf-clone-box__segment" role="tablist" aria-label={t('label.clone')}>
          {(['ssh', 'https'] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={protocol === item}
              className={cn('cf-clone-box__option', protocol === item && 'cf-clone-box__option--active')}
              onClick={() => setProtocol(item)}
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
