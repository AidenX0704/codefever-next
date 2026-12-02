import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'

import { ApiError } from '@/api/client'
import { deleteBranch, fetchBranchList } from '@/api/repository'
import type { Branch } from '@/api/types'
import { useConfirm } from '@/components/unit/Confirm'
import { useToast } from '@/components/unit/Toast'
import { RefListView, type RefListItem } from '@/components/view/unit/RefListView'
import { Role } from '@/config/uac'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { useT } from '@/i18n'

/**
 * 分支列表（`/{组}/{仓库}/branches`）。
 */
export default function BranchList() {
  const t = useT()
  const toast = useToast()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const { groupName, repositoryName } = useParams()
  const { summary, config, refresh } = useRepository()

  const [branches, setBranches] = useState<Branch[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    if (!summary) {
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchBranchList(summary.id)
      .then((list) => {
        if (!cancelled) {
          setBranches(list)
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
  }, [summary, t])

  useEffect(() => load(), [load])

  const base = `/${groupName}/${repositoryName}`
  const defaultBranch = config?.repository.defaultBranch ?? ''
  const canWrite = (summary?.role ?? Role.NO_PERMISSION) >= Role.DEVELOPER

  const items: RefListItem[] = branches.map((branch) => ({
    key: branch.id || branch.name,
    name: branch.name,
    commit: branch.commit,
    protected: branch.protected,
    isDefault: Boolean(defaultBranch) && branch.name === defaultBranch,
    isMerge: branch.isMerge,
  }))

  const remove = async (name: string) => {
    if (!summary) {
      return
    }
    const ok = await confirm({
      title: t('label.delete'),
      message: t('message.confirmDelete', { s: `${t('label.branch')} '${name}'` }),
      tone: 'danger',
      confirmText: t('base_confirm'),
    })
    if (!ok) {
      return
    }
    try {
      await deleteBranch(summary.id, name)
      toast.success(t('message.deleted'))
      load()
      refresh()
    } catch (err) {
      if (err instanceof ApiError && err.code === 0x040f) {
        toast.error(t('message.error.branchProtected'))
      } else {
        toast.error(err instanceof Error ? err.message : t('base_error_message'))
      }
    }
  }

  return (
    <RefListView
      kind="branch"
      items={items}
      loading={loading}
      error={error}
      members={config?.members}
      base={base}
      showActiveTabs
      canDelete={(item) => !item.isDefault}
      onDelete={canWrite ? remove : undefined}
      onCreate={canWrite ? () => navigate(`${base}/branches/new`) : undefined}
      onCreateMergeRequest={
        canWrite
          ? (branchName) =>
              navigate(`${base}/mergerequests/new?sourceBranch=${encodeURIComponent(branchName)}`)
          : undefined
      }
    />
  )
}
