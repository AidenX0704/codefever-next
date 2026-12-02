import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { Icon } from '@/components/unit/Icon'
import { Tag } from '@/components/unit/Tag'
import {
  arrowRightIcon,
  caretDownIcon,
  checkIcon,
  lockIcon,
  plSearch,
  psBranch,
  psTag,
} from '@/config/icons'
import { cn } from '@/helpers/cn'
import { useT } from '@/i18n'

export interface RevisionOption {
  id?: string
  name: string
  protected?: boolean
}

export interface RevisionSelectProps {
  value: string
  branches: ReadonlyArray<RevisionOption>
  tags: ReadonlyArray<RevisionOption>
  defaultBranch?: string | null
  /** 仓库根路径（如 `/group/repo`），用于面板底部的「管理全部分支/标签」直达入口。 */
  repositoryBase: string
  /** 开启仓库内 `b` 键快捷唤起分支选择器（DESIGN.md §4.5）。 */
  enableShortcut?: boolean
  onSelect: (ref: string, kind: 'branch' | 'tag') => void
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

/**
 * 仓库分支 / 标签选择器（DESIGN.md §7.6 BranchSelect；`FileTree` 与 `CommitList` 共用）。
 *
 * 相比旧版把分支与标签混铺在一个长菜单里：
 *   1. 顶部实时关键字过滤（打开自动聚焦，↑/↓ 选择、Enter 确认、Esc 关闭并归还焦点）；
 *   2. 「分支 (N)｜标签 (M)」分段切换（若当前值命中标签，打开时自动定位到标签页）；
 *   3. 默认分支置顶并展示「默认」徽标，受保护分支展示锁图标，当前选中项带勾选；
 *   4. 面板底部提供「查看全部分支 / 标签」快捷管理入口。
 */
export function RevisionSelect({
  value,
  branches,
  tags,
  defaultBranch,
  repositoryBase,
  enableShortcut = false,
  onSelect,
}: RevisionSelectProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const isCurrentTag = useMemo(
    () => !branches.some((b) => b.name === value) && tags.some((item) => item.name === value),
    [branches, tags, value],
  )
  const [tab, setTab] = useState<'branch' | 'tag'>(isCurrentTag ? 'tag' : 'branch')
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setTab(isCurrentTag ? 'tag' : 'branch')
  }, [isCurrentTag])

  useEffect(() => {
    if (!enableShortcut) {
      return
    }
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'b' || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (isEditableElement(event.target)) {
        return
      }
      event.preventDefault()
      setOpen(true)
    }
    document.addEventListener('keydown', onGlobalKeyDown)
    return () => document.removeEventListener('keydown', onGlobalKeyDown)
  }, [enableShortcut])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setActiveIndex(0)
      return
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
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
      window.clearTimeout(timer)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const filteredBranches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = needle
      ? branches.filter((item) => item.name.toLowerCase().includes(needle))
      : [...branches]
    return [...list].sort((a, b) => {
      const aDef = a.name === defaultBranch ? 0 : 1
      const bDef = b.name === defaultBranch ? 0 : 1
      return aDef - bDef || a.name.localeCompare(b.name)
    })
  }, [branches, defaultBranch, query])

  const filteredTags = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? tags.filter((item) => item.name.toLowerCase().includes(needle)) : tags
  }, [tags, query])

  const activeItems = tab === 'branch' ? filteredBranches : filteredTags

  useEffect(() => {
    setActiveIndex(0)
  }, [tab, query, open])

  const pick = (refName: string, kind: 'branch' | 'tag') => {
    setOpen(false)
    onSelect(refName, kind)
  }

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (activeItems.length === 0) {
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((prev) => (prev + 1) % activeItems.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((prev) => (prev - 1 + activeItems.length) % activeItems.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const target = activeItems[activeIndex]
      if (target) {
        pick(target.name, tab)
      }
    }
  }

  return (
    <div className="rev-select" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={cn('file-toolbar__rev', open && 'file-toolbar__rev--open')}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={enableShortcut ? `${t('repo.switchRef')} (b)` : t('repo.switchRef')}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Icon icon={isCurrentTag ? psTag : psBranch} size={15} />
        <span className="file-toolbar__rev-name">{value}</span>
        <Icon
          icon={caretDownIcon}
          size={12}
          className={cn('file-toolbar__rev-caret', open && 'file-toolbar__rev-caret--open')}
        />
      </button>

      {open ? (
        <div className="rev-popover" role="dialog" aria-label={t('repo.switchRef')}>
          <div className="rev-popover__search">
            <Icon icon={plSearch} size={15} />
            <input
              ref={inputRef}
              type="text"
              className="rev-popover__input"
              placeholder={t('repo.filterRefPlaceholder')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
            />
          </div>

          <div className="rev-popover__tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'branch'}
              className={cn('rev-popover__tab', tab === 'branch' && 'rev-popover__tab--active')}
              onClick={() => setTab('branch')}
            >
              <span>{t('menu.branch_pl')}</span>
              <span className="rev-popover__count">{branches.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tag'}
              className={cn('rev-popover__tab', tab === 'tag' && 'rev-popover__tab--active')}
              onClick={() => setTab('tag')}
            >
              <span>{t('menu.tag_pl')}</span>
              <span className="rev-popover__count">{tags.length}</span>
            </button>
          </div>

          <div className="rev-popover__list">
            {tab === 'branch' ? (
              filteredBranches.length === 0 ? (
                <div className="rev-popover__empty">{t('repo.noMatchingRef')}</div>
              ) : (
                filteredBranches.map((branch, index) => {
                  const selected = branch.name === value
                  const highlighted = index === activeIndex
                  const isDefault = Boolean(defaultBranch) && branch.name === defaultBranch
                  return (
                    <button
                      key={branch.id || branch.name}
                      type="button"
                      className={cn(
                        'rev-popover__item',
                        selected && 'rev-popover__item--selected',
                        highlighted && !selected && 'rev-popover__item--active',
                      )}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => pick(branch.name, 'branch')}
                    >
                      <span className="rev-popover__check" aria-hidden="true">
                        {selected ? <Icon icon={checkIcon} size={14} /> : null}
                      </span>
                      <span className="rev-popover__name">{branch.name}</span>
                      {branch.protected ? (
                        <Icon icon={lockIcon} size={12} className="rev-popover__lock" />
                      ) : null}
                      {isDefault ? <Tag tone="info">{t('label.default')}</Tag> : null}
                    </button>
                  )
                })
              )
            ) : filteredTags.length === 0 ? (
              <div className="rev-popover__empty">{t('repo.noMatchingRef')}</div>
            ) : (
              filteredTags.map((tag, index) => {
                const selected = tag.name === value
                const highlighted = index === activeIndex
                return (
                  <button
                    key={tag.id || tag.name}
                    type="button"
                    className={cn(
                      'rev-popover__item',
                      selected && 'rev-popover__item--selected',
                      highlighted && !selected && 'rev-popover__item--active',
                    )}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => pick(tag.name, 'tag')}
                  >
                    <span className="rev-popover__check" aria-hidden="true">
                      {selected ? <Icon icon={checkIcon} size={14} /> : null}
                    </span>
                    <span className="rev-popover__name">{tag.name}</span>
                  </button>
                )
              })
            )}
          </div>

          <div className="rev-popover__foot">
            <Link
              className="rev-popover__manage"
              to={tab === 'branch' ? `${repositoryBase}/branches` : `${repositoryBase}/tags`}
              onClick={() => setOpen(false)}
            >
              <span>{tab === 'branch' ? t('repo.manageAllBranches') : t('repo.manageAllTags')}</span>
              <Icon icon={arrowRightIcon} size={13} />
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  )
}
