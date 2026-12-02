import type { CurrentUser } from '@/api/types'
import { CloneBox } from '@/components/unit/CloneBox'
import { CopyButton } from '@/components/unit/CopyButton'
import { Icon } from '@/components/unit/Icon'
import { repositoryIcon } from '@/config/icons'
import { cloneUrls } from '@/helpers/cloneUrl'
import { useT } from '@/i18n'


export interface RepositoryEmptyProps {
  /** 仓库名（生成 README 首行）。 */
  repositoryName: string
  /** 组名（拼 remote 地址）。 */
  groupName: string
  /** 当前用户信息（拼 SSH / HTTPS 克隆地址）。 */
  user?: Pick<CurrentUser, 'host' | 'ssh'> | null
  /** 默认分支名（缺省回退 main）。 */
  defaultBranch?: string | null
}

/**
 * 空仓库引导（DESIGN.md §6 G4：快速克隆地址切换 + 两段初始化推送指引）。
 */
export function RepositoryEmpty({
  repositoryName,
  groupName,
  user,
  defaultBranch,
}: RepositoryEmptyProps) {
  const t = useT()
  const branch = defaultBranch || 'main'
  const urls = cloneUrls(user, groupName, repositoryName)
  const remoteUrl = urls.https || `${groupName}/${repositoryName}.git`

  const remoteCode = `git remote add origin ${remoteUrl}`
  const createCode = [
    `echo "# ${repositoryName}" >> README.md`,
    'git init',
    'git add README.md',
    'git commit -m "first commit"',
    `git branch -M ${branch}`,
    remoteCode,
    `git push -u origin ${branch}`,
  ]
  const pushCode = [remoteCode, `git branch -M ${branch}`, `git push -u origin ${branch}`]

  return (
    <div className="repo-empty-card">
      <div className="repo-empty-card__hero">
        <span className="repo-empty-card__tile" aria-hidden="true">
          <Icon icon={repositoryIcon} size={22} />
        </span>
        <div className="repo-empty-card__intro">
          <h2 className="repo-empty-card__heading">{t('repo.emptyGuideTitle')}</h2>
          <p className="repo-empty-card__sub">{t('repo.emptyGuideSubtitle')}</p>
        </div>
      </div>

      <CloneBox user={user} groupName={groupName} repositoryName={repositoryName} />

      <div className="repo-empty-card__blocks">
        <div className="repo-empty">
          <div className="repo-empty__title">{t('message.createNewRepository')}</div>
          <div className="repo-empty__code">
            <span className="repo-empty__copy">
              <CopyButton text={createCode.join('\n')} label={t('label.copy')} />
            </span>
            {createCode.map((line) => (
              <div className="repo-empty__line" key={line}>
                <code>{line}</code>
              </div>
            ))}
          </div>
        </div>

        <div className="repo-empty">
          <div className="repo-empty__title">{t('message.pushRepository')}</div>
          <div className="repo-empty__code">
            <span className="repo-empty__copy">
              <CopyButton text={pushCode.join('\n')} label={t('label.copy')} />
            </span>
            {pushCode.map((line) => (
              <div className="repo-empty__line" key={line}>
                <code>{line}</code>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
