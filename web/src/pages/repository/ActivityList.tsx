import { useCallback, useEffect, useState } from 'react'

import { ACTIVITY_CATEGORY, fetchRepositoryActivities } from '@/api/repository'
import type { ActivityItem } from '@/api/types'
import { EmptyState } from '@/components/unit/EmptyState'
import { FilterBar } from '@/components/unit/FilterBar'
import { ListSkeleton } from '@/components/unit/Skeleton'
import { Pagination } from '@/components/unit/Table'
import { useToast } from '@/components/unit/Toast'
import { ActivityFeed } from '@/components/view/unit/ActivityFeed'
import { useAppData } from '@/features/app-data/AppDataProvider'
import { useRepository } from '@/features/repository/RepositoryProvider'
import { useDebouncedValue } from '@/helpers/useDebouncedValue'
import { useT } from '@/i18n'

const PAGE_SIZE = 20

/**
 * 仓库动态（`/{组}/{仓库}/activities`）。
 *
 * 与仓库组动态对齐：纸页容器包裹、骨架屏加载、200ms 搜索防抖与分页。
 */
export default function RepositoryActivityList() {
  const t = useT()
  const toast = useToast()
  const { summary, config } = useRepository()
  const { groups, repositories } = useAppData()

  const [category, setCategory] = useState<number>(ACTIVITY_CATEGORY.all)
  const [keywordInput, setKeywordInput] = useState('')
  const debouncedInput = useDebouncedValue(keywordInput, 200)
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<ActivityItem[]>([])
  const [hasNext, setHasNext] = useState(false)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const trimmed = debouncedInput.trim()
    if (trimmed !== keyword) {
      setKeyword(trimmed)
      setPage(1)
    }
  }, [debouncedInput, keyword])

  const load = useCallback(() => {
    if (!summary) {
      return
    }
    setLoading(true)
    fetchRepositoryActivities({
      repositoryKey: summary.id,
      category,
      keyword,
      page,
      pagesize: PAGE_SIZE + 1,
    })
      .then((list) => {
        setHasNext(list.length > PAGE_SIZE)
        setItems(list.slice(0, PAGE_SIZE))
      })
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : t('base_error_message')))
      .finally(() => setLoading(false))
  }, [summary, category, keyword, page, t, toast])

  useEffect(() => {
    load()
  }, [load])

  const memberNameOf = (id: string) => config?.members.find((member) => member.id === id)?.name ?? id

  return (
    <div className="page">
      <FilterBar
        tabs={[
          { key: String(ACTIVITY_CATEGORY.all), label: t('label.all') },
          { key: String(ACTIVITY_CATEGORY.commit), label: t('label.commitActivity') },
          { key: String(ACTIVITY_CATEGORY.mergeRequest), label: t('label.mergeRequestActivity') },
          { key: String(ACTIVITY_CATEGORY.member), label: t('label.memberActivity') },
        ]}
        activeTab={String(category)}
        onTabChange={(key) => {
          setCategory(Number(key))
          setPage(1)
        }}
        searchValue={keywordInput}
        onSearchChange={setKeywordInput}
        onSearchSubmit={() => {
          setKeyword(keywordInput.trim())
          setPage(1)
        }}
        searchPlaceholder={t('label.search')}
      />

      <div className="list-sheet">
        {loading ? (
          <ListSkeleton rows={5} />
        ) : items.length === 0 ? (
          <EmptyState title={t('message._S_listEmpty', { s: t('label.activity_pl') })} />
        ) : (
          <div className="activity-sheet">
            <ActivityFeed
              items={items}
              memberNameOf={memberNameOf}
              memberIconOf={(id) => config?.members.find((member) => member.id === id)?.icon ?? null}
              groupNameOf={(id) => groups.find((group) => group.id === id)?.displayName ?? id ?? ''}
              repositoryNameOf={(id) => repositories.find((repository) => repository.id === id)?.displayName ?? id ?? ''}
            />
          </div>
        )}
      </div>

      {items.length > 0 ? (
        <Pagination page={page} pageCount={page + (hasNext ? 1 : 0)} onChange={setPage} />
      ) : null}
    </div>
  )
}
