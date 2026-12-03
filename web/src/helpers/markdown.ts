import { defaultSchema } from 'rehype-sanitize'

/**
 * Markdown 渲染上下文（用于解析相对路径链接与图片/媒体资源）。
 *
 * - `repo`：仓库文件浏览与 README 视图；相对链接落到 `/{group}/{repo}/files/{path}?rev={rev}`，
 *   相对图片/媒体资源落到 `/api/repository/raw?repository=&rev=&path=`。
 * - `doc`：站内文档中心；相对链接与资源落到 `/doc/{lang}/{path}`。
 */
export type MarkdownContext =
  | {
      kind: 'repo'
      repositoryId: string
      base: string
      rev: string
      filePath: string
    }
  | {
      kind: 'doc'
      lang: 'cn' | 'en'
      filePath: string
    }

export type MarkdownAlertKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export type ResolvedHref =
  | { kind: 'external'; href: string }
  | { kind: 'hash'; hash: string }
  | { kind: 'internal'; to: string }
  | { kind: 'passthrough'; href: string }

/** 判断文件路径是否为 Markdown 文档（覆盖常见后缀）。 */
export function isMarkdownFilePath(filePath: string): boolean {
  return /\.(md|markdown|mdown|mkd|mkdn)$/i.test(filePath)
}

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/
const BLOCK_CLOSE_TAGS =
  'div|p|center|section|details|summary|table|thead|tbody|tfoot|tr|td|th|h[1-6]|header|footer|article|aside|nav|figure|figcaption|blockquote'
const UNCLOSED_BLOCK_END_RE = new RegExp(`^[ \\t]*<\\/(${BLOCK_CLOSE_TAGS})\\s*$`, 'i')
const INDENTED_BLOCK_END_RE = new RegExp(`^(?:[ ]{4,}|\\t+)<\\/(${BLOCK_CLOSE_TAGS})\\s*>\\s*$`, 'i')
const BLOCK_OPEN_TAG_RE = new RegExp(`<(${BLOCK_CLOSE_TAGS})(?=[\\s>])[^>]*>`, 'gi')
const BLOCK_CLOSE_TAG_RE = new RegExp(`<\\/(${BLOCK_CLOSE_TAGS})\\s*>`, 'gi')
const UNQUOTED_URL_ATTR_RE = /(<(?:img|a|source|video|audio)\b[^>]*?\b(?:src|href|poster)\s*=\s*)(https?:\/\/[^\s"'<>`]+?)(\s*\/?>|\s)/gi

/**
 * 在跳过行内反引号代码片段的前提下，对普通文本片段应用替换函数。
 */
function replaceOutsideInlineCode(line: string, fn: (segment: string) => string): string {
  if (!line.includes('`')) {
    return fn(line)
  }
  let out = ''
  let i = 0
  let plainStart = 0
  while (i < line.length) {
    if (line[i] === '`') {
      let tickEnd = i
      while (tickEnd < line.length && line[tickEnd] === '`') {
        tickEnd++
      }
      const ticks = line.slice(i, tickEnd)
      const closeIdx = line.indexOf(ticks, tickEnd)
      if (closeIdx >= 0) {
        out += fn(line.slice(plainStart, i))
        out += line.slice(i, closeIdx + ticks.length)
        i = closeIdx + ticks.length
        plainStart = i
        continue
      }
      i = tickEnd
      continue
    }
    i++
  }
  out += fn(line.slice(plainStart))
  return out
}

function fixUnquotedHtmlUrls(segment: string): string {
  // 单标签中可能有多个属性（如 href 与 src），循环直至收敛。
  let prev = segment
  for (let pass = 0; pass < 3; pass++) {
    const next = prev.replace(UNQUOTED_URL_ATTR_RE, '$1"$2"$3')
    if (next === prev) {
      break
    }
    prev = next
  }
  return prev
}

/**
 * Markdown 容错预处理（严格跳过 fenced code block 与行内代码）：
 *
 * 1. 修复手滑漏写 `>` 的独立块级闭合标签（如上游 README 中的 `</div`），
 *    避免 `<div align="center">` 永不闭合导致整篇后续文档全部居中；
 * 2. 修复过度缩进（≥4 空格 / Tab）的独立块级闭合标签（如 `    </div>`），
 *    避免被 CommonMark 误判为缩进代码块导致外层容器无法闭合；
 * 3. 为 HTML 标签中未加引号的 URL 属性补双引号（如 `<img width=400 src=https://... />`），
 *    防止被 GFM autolink 撕裂成裸露标签文本。
 */
export function preprocessMarkdown(raw: string): string {
  const lines = raw.split(/\r?\n/)
  const openStack: string[] = []
  let fenceChar = ''
  let fenceLen = 0

  const result = lines.map((line) => {
    const fenceMatch = FENCE_OPEN_RE.exec(line)
    if (fenceChar) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fenceChar &&
        fenceMatch[1].length >= fenceLen &&
        line.slice(fenceMatch[0].length).trim() === ''
      ) {
        fenceChar = ''
        fenceLen = 0
      }
      return line
    }
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const rest = line.slice(fenceMatch[0].length)
      // 反引号围栏的 info string 不能包含反引号（CommonMark 规范）。
      if (marker[0] !== '`' || !rest.includes('`')) {
        fenceChar = marker[0]
        fenceLen = marker.length
        return line
      }
    }

    // 1) 修复漏写 `>` 的独立块级闭合标签，如 `</div`
    const missingGt = UNCLOSED_BLOCK_END_RE.exec(line)
    if (missingGt) {
      const tag = missingGt[1].toLowerCase()
      const idx = openStack.lastIndexOf(tag)
      if (idx >= 0) {
        openStack.splice(idx, 1)
      }
      return `</${tag}>`
    }

    // 2) 修复缩进 ≥4 空格/Tab 的独立闭合标签（仅当存在对应未闭合开标签时）
    const indentedEnd = INDENTED_BLOCK_END_RE.exec(line)
    if (indentedEnd) {
      const tag = indentedEnd[1].toLowerCase()
      const idx = openStack.lastIndexOf(tag)
      if (idx >= 0) {
        openStack.splice(idx, 1)
        return `</${tag}>`
      }
    }

    // 3) 补齐 HTML 标签中未加引号的 URL 属性，同时追踪块级开/闭标签栈
    const fixed = replaceOutsideInlineCode(line, fixUnquotedHtmlUrls)

    const scanLine = replaceOutsideInlineCode(fixed, (segment) => {
      BLOCK_OPEN_TAG_RE.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = BLOCK_OPEN_TAG_RE.exec(segment)) !== null) {
        if (!m[0].endsWith('/>')) {
          openStack.push(m[1].toLowerCase())
        }
      }
      BLOCK_CLOSE_TAG_RE.lastIndex = 0
      while ((m = BLOCK_CLOSE_TAG_RE.exec(segment)) !== null) {
        const idx = openStack.lastIndexOf(m[1].toLowerCase())
        if (idx >= 0) {
          openStack.splice(idx, 1)
        }
      }
      return segment
    })
    void scanLine

    return fixed
  })

  return result.join('\n')
}

/**
 * 扩展 GitHub 官方 `rehype-sanitize` 白名单：
 *
 * 1. 补齐 README 中常见但 defaultSchema 漏掉的安全展示/语义标签
 *    （`<center>`, `<u>`, `<mark>`, `<abbr>`, `<figure>`, `<figcaption>`, `<video>`, `<audio>`,
 *     `<small>`, `<caption>`, `<colgroup>`, `<col>`, `<cite>`, `<dfn>`, `<time>`, `<wbr>` 等）；
 * 2. 放行安全的媒体/排版/脚注/任务列表/数学公式属性（`srcSet`, `sizes`, `media`, `type`,
 *    `controls`, `poster`, `muted`, `loop`, `playsInline`, `loading`, `decoding`,
 *    `math-inline`, `math-display` 等）；
 * 3. 严格拒绝 `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<style>`, `on*` 与
 *    `javascript:` 等 XSS 载体。
 */
export const MARKDOWN_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    'abbr',
    'audio',
    'bdi',
    'bdo',
    'big',
    'caption',
    'center',
    'cite',
    'col',
    'colgroup',
    'dfn',
    'figcaption',
    'figure',
    'mark',
    'small',
    'time',
    'u',
    'video',
    'wbr',
  ],
  attributes: {
    ...defaultSchema.attributes,
    a: [
      ...(defaultSchema.attributes?.a ?? []),
      'target',
      'rel',
      'dataFootnoteRef',
      'dataFootnoteBackref',
      'ariaDescribedBy',
      'ariaLabel',
    ],
    img: [
      ...(defaultSchema.attributes?.img ?? []),
      'srcSet',
      'sizes',
      'loading',
      'decoding',
    ],
    source: ['src', 'srcSet', 'sizes', 'media', 'type'],
    video: ['src', 'poster', 'controls', 'muted', 'loop', 'playsInline', 'preload', 'width', 'height'],
    audio: ['src', 'controls', 'muted', 'loop', 'preload'],
    code: [['className', /^language-./, 'math-inline', 'math-display']],
    section: [...(defaultSchema.attributes?.section ?? []), 'dataFootnotes', ['className', 'footnotes']],
    h2: [...(defaultSchema.attributes?.h2 ?? []), ['className', 'sr-only']],
  },
}

const EXTERNAL_RE = /^(https?:)?\/\//i
const SPECIAL_SCHEME_RE = /^(mailto:|tel:|data:|blob:|about:)/i
const ALERT_RE = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\r?\n|[ \t]*$)/i

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/**
 * 轻量 rehype 插件：识别 GitHub Flavored Alerts
 * （`> [!NOTE]` / `> [!TIP]` / `> [!IMPORTANT]` / `> [!WARNING]` / `> [!CAUTION]`）。
 *
 * 将匹配的 `<blockquote>` 转换为带 `data-alert="<kind>"` 的 `<div>` 容器，
 * 由 `MarkdownView` 的自定义 `div` 组件注入语义图标与标题。
 */
export function rehypeGithubAlerts() {
  return (tree: HastNode) => {
    transformAlerts(tree)
  }
}

function transformAlerts(node: HastNode): void {
  if (!Array.isArray(node.children)) {
    return
  }
  for (const child of node.children) {
    if (child.type === 'element' && child.tagName === 'blockquote') {
      tryConvertBlockquoteToAlert(child)
    }
    transformAlerts(child)
  }
}

function tryConvertBlockquoteToAlert(node: HastNode): void {
  const children = node.children
  if (!children || children.length === 0) {
    return
  }
  const firstIndex = children.findIndex(
    (child) => !(child.type === 'text' && (child.value ?? '').trim() === ''),
  )
  if (firstIndex < 0) {
    return
  }
  const firstEl = children[firstIndex]
  if (firstEl.type !== 'element' || firstEl.tagName !== 'p' || !firstEl.children?.length) {
    return
  }

  const firstText = firstEl.children[0]
  if (firstText.type !== 'text' || typeof firstText.value !== 'string') {
    return
  }
  const match = ALERT_RE.exec(firstText.value)
  if (!match) {
    return
  }

  const kind = match[1].toLowerCase() as MarkdownAlertKind
  const remainder = firstText.value.slice(match[0].length)
  if (remainder) {
    firstText.value = remainder
  } else {
    firstEl.children.shift()
    if (firstEl.children[0]?.type === 'element' && firstEl.children[0].tagName === 'br') {
      firstEl.children.shift()
    }
  }

  // 若首段只包含 `[!KIND]` 标记，剥离后移出该空 `<p>`，避免 Alert 顶部多出空白行。
  const hasVisibleContent = firstEl.children.some(
    (item) => item.type !== 'text' || (item.value ?? '').trim() !== '',
  )
  if (!hasVisibleContent) {
    children.splice(firstIndex, 1)
  }

  node.tagName = 'div'
  node.properties = {
    ...(node.properties ?? {}),
    'data-alert': kind,
    className: ['cf-md-alert', `cf-md-alert--${kind}`],
  }
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * 基于当前文件路径解析相对路径（兼容 `.`、`..`、前导 `/` 与 URL 编码字符）。
 *
 * 例：
 *   currentFilePath = "docs/guide/intro.md", rawPath = "../images/logo.png" → "docs/images/logo.png"
 *   currentFilePath = "README.md", rawPath = "/web/logo.png" → "web/logo.png"
 */
export function resolveRelativePath(currentFilePath: string, rawPath: string): string {
  const trimmed = rawPath.trim()
  const isFromRoot = trimmed.startsWith('/')
  const baseDir = isFromRoot
    ? []
    : currentFilePath
        .replace(/^\/+/, '')
        .split('/')
        .slice(0, -1)
        .filter(Boolean)

  const segments = [...baseDir]
  for (const part of trimmed.replace(/^\/+/, '').split('/')) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      segments.pop()
      continue
    }
    segments.push(safeDecodeSegment(part))
  }
  return segments.join('/')
}

function encodePathSegments(filePath: string): string {
  return filePath
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/')
}

/**
 * 解析 Markdown 中的超链接 `href`。
 */
export function resolveMarkdownHref(rawHref: string | undefined, ctx?: MarkdownContext): ResolvedHref {
  const href = (rawHref ?? '').trim()
  if (!href) {
    return { kind: 'passthrough', href: '' }
  }
  if (href.startsWith('#')) {
    return { kind: 'hash', hash: href }
  }
  if (EXTERNAL_RE.test(href)) {
    return { kind: 'external', href }
  }
  if (SPECIAL_SCHEME_RE.test(href)) {
    return { kind: 'passthrough', href }
  }
  if (!ctx) {
    return { kind: 'passthrough', href }
  }

  const hashIdx = href.indexOf('#')
  const beforeHash = hashIdx >= 0 ? href.slice(0, hashIdx) : href
  const hashPart = hashIdx >= 0 ? href.slice(hashIdx) : ''
  const queryIdx = beforeHash.indexOf('?')
  const pathPart = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash

  if (!pathPart) {
    return hashPart ? { kind: 'hash', hash: hashPart } : { kind: 'passthrough', href }
  }

  const resolved = resolveRelativePath(ctx.filePath, pathPart)

  if (ctx.kind === 'repo') {
    const encoded = encodePathSegments(resolved)
    const targetPath = encoded ? `${ctx.base}/files/${encoded}` : `${ctx.base}/files`
    const revQuery = ctx.rev ? `?rev=${encodeURIComponent(ctx.rev)}` : ''
    return { kind: 'internal', to: `${targetPath}${revQuery}${hashPart}` }
  }

  // doc 上下文：站内文档链接
  const encoded = encodePathSegments(resolved)
  return { kind: 'internal', to: `/doc/${ctx.lang}/${encoded}${hashPart}` }
}

/**
 * 解析 Markdown 中图片/视频/音频等资源的 `src`。
 */
export function resolveMarkdownAssetSrc(rawSrc: string | undefined, ctx?: MarkdownContext): string | undefined {
  const src = (rawSrc ?? '').trim()
  if (!src) {
    return rawSrc
  }
  if (EXTERNAL_RE.test(src) || SPECIAL_SCHEME_RE.test(src)) {
    return src
  }
  if (!ctx) {
    return src
  }

  // 去掉可选的 query/hash（例如 GitHub 常用的 `?raw=true` / `#gh-dark-mode-only`）
  const cleanPath = src.split(/[?#]/, 1)[0]
  if (!cleanPath) {
    return src
  }
  const resolved = resolveRelativePath(ctx.filePath, cleanPath)
  if (!resolved) {
    return src
  }

  if (ctx.kind === 'repo') {
    if (!ctx.repositoryId || !ctx.rev) {
      return src
    }
    const qs = new URLSearchParams({
      repository: ctx.repositoryId,
      rev: ctx.rev,
      path: resolved,
    })
    return `/api/repository/raw?${qs.toString()}`
  }

  return `/doc/${ctx.lang}/${encodePathSegments(resolved)}`
}

/**
 * 解析 `<img srcSet>` / `<source srcSet>` 中的多候选资源地址。
 *
 * 例：`"./light.png 1x, ./dark.png 2x"` → 每一项单独经过 `resolveMarkdownAssetSrc`。
 */
export function resolveMarkdownSrcSet(rawSrcSet: string | undefined, ctx?: MarkdownContext): string | undefined {
  if (!rawSrcSet || !ctx) {
    return rawSrcSet
  }
  return rawSrcSet
    .split(',')
    .map((entry) => {
      const trimmed = entry.trim()
      if (!trimmed) {
        return trimmed
      }
      const spaceIdx = trimmed.search(/\s/)
      if (spaceIdx < 0) {
        return resolveMarkdownAssetSrc(trimmed, ctx) ?? trimmed
      }
      const url = trimmed.slice(0, spaceIdx)
      const descriptor = trimmed.slice(spaceIdx)
      return `${resolveMarkdownAssetSrc(url, ctx) ?? url}${descriptor}`
    })
    .join(', ')
}

/**
 * 将页面平滑滚动到指定锚点 id（依次匹配原始 id 与 rehype-sanitize 生成的 `user-content-` 前缀 id）。
 */
export function scrollToMarkdownAnchor(hash: string): boolean {
  const rawId = hash.replace(/^#/, '')
  if (!rawId) {
    return false
  }
  const decoded = safeDecodeSegment(rawId)
  const candidates = [decoded, rawId, `user-content-${decoded}`, `user-content-${rawId}`]
  for (const id of candidates) {
    const target = document.getElementById(id)
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return true
    }
  }
  return false
}
