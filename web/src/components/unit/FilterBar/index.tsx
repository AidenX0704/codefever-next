import { useEffect, useRef, type ReactNode } from 'react'

import { closeIcon, plSearch, sortAscIcon, sortDescIcon } from '@/config/icons'
import { cn } from '@/helpers/cn'

import { Button } from '@/components/unit/Button'
import { Icon } from '@/components/unit/Icon'
import { SelectField, type SelectOption } from '@/components/unit/SelectField'
import { Tabs } from '@/components/unit/Tabs'
import { TextField } from '@/components/unit/TextField'


export interface FilterBarTab {
  key: string
  label: ReactNode
  count?: number
}

export interface FilterBarSelect {
  key: string
  value: string
  options: ReadonlyArray<SelectOption>
  onChange: (value: string) => void
  ariaLabel?: string
  className?: string
}

export interface FilterBarProps {
  /** 页签（可选）：给了才渲染页签区。 */
  tabs?: ReadonlyArray<FilterBarTab>
  activeTab?: string
  onTabChange?: (key: string) => void
  /** 搜索框当前值。 */
  searchValue: string
  onSearchChange: (value: string) => void
  searchPlaceholder?: string
  /** 聚焦搜索框的单键快捷键（如 `'/'`），未输入时在搜索框尾展示键帽提示。 */
  searchShortcut?: string
  /** 回车提交（服务端搜索的场景用；纯前端过滤不需要）。 */
  onSearchSubmit?: () => void
  /** 下拉筛选项（例如仓库范围、仓库组筛选、排序字段选择）。 */
  selects?: ReadonlyArray<FilterBarSelect>
  /** 排序切换：true = 倒序（最新在前）。不传 `onSortToggle` 则不渲染排序按钮。 */
  sortDesc?: boolean
  onSortToggle?: () => void
  sortLabel?: ReactNode
  /** 仅图标模式的排序方向按钮（更省横向空间，提示文案通过 sortTitle 展示）。 */
  sortIconOnly?: boolean
  sortTitle?: string
  /** 工具区左起铺满：无页签时搜索框靠左弹性伸展、筛选控件靠右排列。 */
  alignStart?: boolean
  /** 视图切换或额外右侧工具件（Segmented 按钮组等）。 */
  extraTools?: ReactNode
  /** 右侧操作区（新建按钮等）。 */
  actions?: ReactNode
  className?: string
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

/**
 * 筛选工具条：页签 + 关键字搜索 + 下拉筛选 + 排序 + 视图切换 + 右侧操作。
 *
 * 仓库列表 / 仓库组列表 / 分支列表 / 标签列表 / 活动流共用（AGENTS §4）。
 */
export function FilterBar({
  tabs,
  activeTab,
  onTabChange,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchShortcut,
  onSearchSubmit,
  selects,
  sortDesc = true,
  onSortToggle,
  sortLabel,
  sortIconOnly = false,
  sortTitle,
  alignStart = false,
  extraTools,
  actions,
  className,
}: FilterBarProps) {
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!searchShortcut) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (event.key !== searchShortcut || isEditableElement(event.target)) {
        return
      }
      event.preventDefault()
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [searchShortcut])

  const endAdornment = searchValue ? (
    <button
      type="button"
      className="cf-filter-bar__clear"
      aria-label="清空"
      onClick={() => {
        onSearchChange('')
        onSearchSubmit?.()
      }}
    >
      <Icon icon={closeIcon} size={14} />
    </button>
  ) : searchShortcut ? (
    <kbd className="cf-filter-bar__kbd" aria-hidden="true">
      {searchShortcut}
    </kbd>
  ) : undefined

  return (
    <div className={cn('cf-filter-bar', alignStart && 'cf-filter-bar--start', className)}>
      {tabs && tabs.length > 0 ? (
        <Tabs
          items={tabs.map((tab) => ({ key: tab.key, label: tab.label, count: tab.count }))}
          value={activeTab ?? tabs[0].key}
          onChange={(key) => onTabChange?.(key)}
        />
      ) : null}

      <div className="cf-filter-bar__tools">
        <TextField
          inputRef={searchInputRef}
          containerClassName="cf-filter-bar__search"
          placeholder={searchPlaceholder}
          value={searchValue}
          startAdornment={<Icon icon={plSearch} size={16} />}
          endAdornment={endAdornment}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              onSearchSubmit?.()
            } else if (event.key === 'Escape') {
              if (searchValue) {
                onSearchChange('')
                onSearchSubmit?.()
              } else {
                event.currentTarget.blur()
              }
            }
          }}
        />
        <div className="cf-filter-bar__controls">
          {selects?.map((sel) => (
            <SelectField
              key={sel.key}
              containerClassName={cn('cf-filter-bar__select', sel.className)}
              options={sel.options}
              value={sel.value}
              aria-label={sel.ariaLabel}
              onChange={(event) => sel.onChange(event.target.value)}
            />
          ))}
          {onSortToggle ? (
            sortIconOnly ? (
              <button
                type="button"
                className="cf-filter-bar__sort-btn"
                aria-label={sortTitle ?? (typeof sortLabel === 'string' ? sortLabel : undefined)}
                title={sortTitle ?? (typeof sortLabel === 'string' ? sortLabel : undefined)}
                onClick={onSortToggle}
              >
                <Icon icon={sortDesc ? sortDescIcon : sortAscIcon} size={16} />
              </button>
            ) : (
              <Button variant="outlined" size="sm" onClick={onSortToggle}>
                {sortLabel}
                {sortDesc ? ' ↓' : ' ↑'}
              </Button>
            )
          ) : null}
          {extraTools}
        </div>
      </div>

      {actions ? <div className="cf-filter-bar__actions">{actions}</div> : null}
    </div>
  )
}
