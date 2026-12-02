import { useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router'

import { AppDataProvider } from '@/features/app-data/AppDataProvider'
import { Header } from './Header'
import { PlatformSidebar } from './PlatformSidebar'


/**
 * 应用外壳（v5 DESIGN.md §4.1：悬浮玻璃侧栏 + 通栏雾面顶栏 + ≤819px 移动端抽屉适配）。
 *
 * - 平台侧栏是 fixed 悬浮面板，内容区偏移走 `--rail-current` 令牌；
 * - 820–1199px 自动收起为 72px 紧凑图标栏，≤819px 转为侧滑抽屉，主画布满幅展示；
 * - 顶栏通栏雾面，左侧多级可点击面包屑、右侧上下文快捷新建与全局动作；
 * - 内容区底色是雾白画布（`--bg-canvas`），卡片 / 表格 / 长文本用纸页（`--bg-sheet`）。
 */
export function AppShell() {
  const { pathname } = useLocation()
  const [mobileNavOpen, setMobileNavOpen] = useState(false)

  useEffect(() => {
    setMobileNavOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!mobileNavOpen) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileNavOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [mobileNavOpen])

  return (
    <AppDataProvider>
      <div className="app-root">
        <Header onOpenMobileNav={() => setMobileNavOpen(true)} />
        <PlatformSidebar
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
        />
        <div className="app-content">
          <main className="app-main">
            <Outlet />
          </main>
        </div>
      </div>
    </AppDataProvider>
  )
}
