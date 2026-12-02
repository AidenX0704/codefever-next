import { useNavigate } from 'react-router'

import { Button } from '@/components/unit/Button'
import { EmptyState } from '@/components/unit/EmptyState'
import { warningCircleIcon } from '@/config/icons'
import { useT } from '@/i18n'

/**
 * 404 / 无权限兜底页（DESIGN.md §1.2 G8 & §12.3：不暴露资源是否存在，双语统一文案）。
 */
export default function NotFound() {
  const t = useT()
  const navigate = useNavigate()

  return (
    <div className="page">
      <EmptyState
        icon={warningCircleIcon}
        title={t('notFound.title')}
        notice={t('notFound.notice')}
        action={
          <Button variant="contained" onClick={() => navigate('/repositories')}>
            {t('notFound.backHome')}
          </Button>
        }
      />
    </div>
  )
}
