import 'katex/dist/katex.min.css'
import rehypeKatex from 'rehype-katex'

/**
 * KaTeX 渲染插件独立模块，仅在 Markdown 实际包含数学公式时由 `MarkdownView` 动态加载，
 * 避免普通 README 下载约 270 KB 的 KaTeX 脚本与样式。
 */
export default rehypeKatex
