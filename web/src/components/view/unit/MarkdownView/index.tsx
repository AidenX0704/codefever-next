import {
  isValidElement,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Link, useLocation } from 'react-router'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import rehypeSlug from 'rehype-slug'
import remarkGemoji from 'remark-gemoji'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

import { CopyButton } from '@/components/unit/CopyButton'
import { Icon } from '@/components/unit/Icon'
import {
  anchorLinkIcon,
  cautionIcon,
  infoIcon,
  tipIcon,
  warningCircleIcon,
  warningIcon,
  type IconComponent,
} from '@/config/icons'
import {
  MARKDOWN_SANITIZE_SCHEMA,
  preprocessMarkdown,
  rehypeGithubAlerts,
  resolveMarkdownAssetSrc,
  resolveMarkdownHref,
  resolveMarkdownSrcSet,
  scrollToMarkdownAnchor,
  type MarkdownAlertKind,
  type MarkdownContext,
} from '@/helpers/markdown'
import { highlightCodeBlock } from '@/helpers/prism'
import { useT } from '@/i18n'

export type { MarkdownContext }

/**
 * remark / rehype 插件管线放在模块级，避免每次渲染重建数组。
 *
 * 顺序说明（安全与功能强依赖此顺序）：
 *   1. `rehypeRaw`：解析 Markdown 中合法内嵌的 HTML 标签（`<div align="center">`、`<img>`、`<details>` 等）；
 *   2. `rehypeSanitize`：按 GitHub 扩展白名单做 XSS 净化（剥离 `<script>`/`<iframe>`/`on*`/`javascript:`）；
 *   3. `rehypeSlug`：在净化后为标题生成与 GitHub 兼容的锚点 id（保留中文，避免被加上 `user-content-`）；
 *   4. `rehypeGithubAlerts`：将 `> [!NOTE]` 等引用块转为带 `data-alert` 的结构化节点；
 *   5. `rehypeKatex`：在净化之后渲染 `$$...$$` / ` ```math ` 公式，输出受信任的 KaTeX DOM。
 */
type RehypePlugins = NonNullable<ComponentProps<typeof ReactMarkdown>['rehypePlugins']>
type KatexPlugin = typeof import('./katexPlugin').default

const REMARK_PLUGINS: ComponentProps<typeof ReactMarkdown>['remarkPlugins'] = [
  remarkGfm,
  remarkGemoji,
  [remarkMath, { singleDollarTextMath: false }],
]

const BASE_REHYPE_PLUGINS: RehypePlugins = [
  rehypeRaw,
  [rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA],
  rehypeSlug,
  rehypeGithubAlerts,
]

const MATH_HINT_RE = /\$\$|```[ \t]*math\b|~~~[ \t]*math\b/i

let cachedKatexPlugin: KatexPlugin | null = null
let katexPluginPromise: Promise<KatexPlugin> | null = null

function loadKatexPlugin(): Promise<KatexPlugin> {
  if (cachedKatexPlugin) {
    return Promise.resolve(cachedKatexPlugin)
  }
  if (!katexPluginPromise) {
    katexPluginPromise = import('./katexPlugin').then((mod) => {
      cachedKatexPlugin = mod.default
      return mod.default
    })
  }
  return katexPluginPromise
}

const ALERT_META: Record<
  MarkdownAlertKind,
  { icon: IconComponent; labelKey: string }
> = {
  note: { icon: infoIcon, labelKey: 'markdown.alertNote' },
  tip: { icon: tipIcon, labelKey: 'markdown.alertTip' },
  important: { icon: warningCircleIcon, labelKey: 'markdown.alertImportant' },
  warning: { icon: warningIcon, labelKey: 'markdown.alertWarning' },
  caution: { icon: cautionIcon, labelKey: 'markdown.alertCaution' },
}

function isAlertKind(value: unknown): value is MarkdownAlertKind {
  return typeof value === 'string' && value in ALERT_META
}

/** 递归提取 React 子节点的纯文本（用于代码块复制与语法高亮）。 */
function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('')
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children)
  }
  return ''
}

function parseCodeLanguage(className?: string): string | undefined {
  if (!className) {
    return undefined
  }
  const match = /\blanguage-([^\s]+)/i.exec(className)
  return match?.[1]
}

function themeVisibilityClass(src?: string): string | undefined {
  if (!src) {
    return undefined
  }
  if (/#gh-dark-mode-only(?:$|[?#])/i.test(src)) {
    return 'cf-md-only-dark'
  }
  if (/#gh-light-mode-only(?:$|[?#])/i.test(src)) {
    return 'cf-md-only-light'
  }
  return undefined
}

function joinClassNames(...parts: Array<string | undefined>): string | undefined {
  const merged = parts.filter(Boolean).join(' ')
  return merged || undefined
}

interface MarkdownCodeBlockProps {
  code: string
  lang?: string
  copyLabel: string
}

function MarkdownCodeBlock({ code, lang, copyLabel }: MarkdownCodeBlockProps) {
  const highlighted = useMemo(() => highlightCodeBlock(code, lang), [code, lang])
  const displayLang = lang ? lang.toLowerCase() : undefined

  return (
    <div className="cf-md-code">
      <div className="cf-md-code__actions">
        {displayLang ? <span className="cf-md-code__lang">{displayLang}</span> : null}
        <CopyButton text={code} label={copyLabel} className="cf-md-code__copy" />
      </div>
      <pre className="cf-md-code__pre">
        {highlighted !== null ? (
          <code
            className="cf-md-code__content"
            data-lang={displayLang}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        ) : (
          <code className="cf-md-code__content" data-lang={displayLang}>
            {code}
          </code>
        )}
      </pre>
    </div>
  )
}

type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'

function makeHeadingComponent(Tag: HeadingTag, anchorAriaLabel: string) {
  return function MarkdownHeading({
    id,
    className,
    children,
    ...rest
  }: HTMLAttributes<HTMLHeadingElement>) {
    if (!id) {
      return (
        <Tag className={className} {...rest}>
          {children}
        </Tag>
      )
    }

    const handleAnchorClick = (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault()
      const hash = `#${id}`
      window.history.replaceState(null, '', hash)
      scrollToMarkdownAnchor(hash)
    }

    return (
      <Tag id={id} className={joinClassNames('cf-md-heading', className)} {...rest}>
        <a
          className="cf-md-anchor"
          href={`#${id}`}
          aria-label={anchorAriaLabel}
          onClick={handleAnchorClick}
        >
          <Icon icon={anchorLinkIcon} size={15} />
        </a>
        {children}
      </Tag>
    )
  }
}

export interface MarkdownViewProps {
  /** Markdown 原文。 */
  raw: string
  /** 可选路径上下文：用于将相对路径链接与图片解析到仓库文件或文档中心。 */
  context?: MarkdownContext
}

/**
 * Markdown 渲染器（README / `.md` 文件 / 文档中心共用）。
 *
 * 单独成文件以便调用方按需 `React.lazy` 懒加载，不影响首屏包体；
 * 支持 GFM、安全 HTML 标签（`rehype-raw` + `rehype-sanitize`）、GitHub Alerts、
 * 标题锚点、Emoji 短码、KaTeX 数学公式、Prism 代码高亮与复制、以及仓库内相对链接/图片解析。
 */
export default function MarkdownView({ raw, context }: MarkdownViewProps) {
  const t = useT()
  const { hash } = useLocation()
  const normalizedRaw = useMemo(() => preprocessMarkdown(raw), [raw])
  const needsMath = MATH_HINT_RE.test(normalizedRaw)
  const [katexPlugin, setKatexPlugin] = useState<KatexPlugin | null>(() => cachedKatexPlugin)

  useEffect(() => {
    if (!needsMath || katexPlugin) {
      return
    }
    let cancelled = false
    loadKatexPlugin()
      .then((plugin) => {
        if (!cancelled) {
          setKatexPlugin(() => plugin)
        }
      })
      .catch(() => {
        // KaTeX 加载失败时静默降级为公式源码，不影响正文阅读。
      })
    return () => {
      cancelled = true
    }
  }, [needsMath, katexPlugin])

  const rehypePlugins = useMemo<RehypePlugins>(() => {
    if (needsMath && katexPlugin) {
      return [...BASE_REHYPE_PLUGINS, [katexPlugin, { throwOnError: false }]]
    }
    return BASE_REHYPE_PLUGINS
  }, [needsMath, katexPlugin])

  // 支持从外部或目录点击带 `#锚点` URL 直达对应标题（跳过 `#L12` 代码行号锚点）。
  useEffect(() => {
    if (!hash || /^#L\d+$/i.test(hash)) {
      return
    }
    const timer = window.setTimeout(() => {
      scrollToMarkdownAnchor(hash)
    }, 60)
    return () => window.clearTimeout(timer)
  }, [hash, raw])

  const copyCodeLabel = t('label.copyCode')
  const anchorLabel = t('markdown.anchorLink')

  const components = useMemo<Components>(() => {
    const alertLabels: Record<MarkdownAlertKind, string> = {
      note: t('markdown.alertNote'),
      tip: t('markdown.alertTip'),
      important: t('markdown.alertImportant'),
      warning: t('markdown.alertWarning'),
      caution: t('markdown.alertCaution'),
    }

    return {
      h1: makeHeadingComponent('h1', anchorLabel),
      h2: makeHeadingComponent('h2', anchorLabel),
      h3: makeHeadingComponent('h3', anchorLabel),
      h4: makeHeadingComponent('h4', anchorLabel),
      h5: makeHeadingComponent('h5', anchorLabel),
      h6: makeHeadingComponent('h6', anchorLabel),

      a({ href, children, onClick, target, rel, ...rest }) {
        const resolved = resolveMarkdownHref(href, context)
        if (resolved.kind === 'hash') {
          const handleHashClick = (event: MouseEvent<HTMLAnchorElement>) => {
            onClick?.(event)
            if (event.defaultPrevented) {
              return
            }
            if (scrollToMarkdownAnchor(resolved.hash)) {
              event.preventDefault()
              window.history.replaceState(null, '', resolved.hash)
            }
          }
          return (
            <a href={resolved.hash} onClick={handleHashClick} {...rest}>
              {children}
            </a>
          )
        }
        if (resolved.kind === 'internal') {
          return (
            <Link to={resolved.to} {...rest}>
              {children}
            </Link>
          )
        }
        if (resolved.kind === 'external') {
          return (
            <a
              href={resolved.href}
              target={target ?? '_blank'}
              rel={rel ?? 'noopener noreferrer'}
              onClick={onClick}
              {...rest}
            >
              {children}
            </a>
          )
        }
        return (
          <a href={resolved.href || undefined} target={target} rel={rel} onClick={onClick} {...rest}>
            {children}
          </a>
        )
      },

      img({ src, srcSet, className, loading, decoding, alt, ...rest }) {
        const themeClass = themeVisibilityClass(src)
        const resolvedSrc = resolveMarkdownAssetSrc(src, context)
        const resolvedSrcSet = resolveMarkdownSrcSet(srcSet, context)
        return (
          <img
            src={resolvedSrc}
            srcSet={resolvedSrcSet}
            alt={alt ?? ''}
            loading={loading ?? 'lazy'}
            decoding={decoding ?? 'async'}
            className={joinClassNames(className, themeClass)}
            {...rest}
          />
        )
      },

      source({ src, srcSet, ...rest }) {
        return (
          <source
            src={resolveMarkdownAssetSrc(src, context)}
            srcSet={resolveMarkdownSrcSet(srcSet, context)}
            {...rest}
          />
        )
      },

      video({ src, poster, controls, ...rest }) {
        return (
          <video
            src={resolveMarkdownAssetSrc(src, context)}
            poster={resolveMarkdownAssetSrc(poster, context)}
            controls={controls ?? true}
            {...rest}
          />
        )
      },

      audio({ src, controls, ...rest }) {
        return (
          <audio
            src={resolveMarkdownAssetSrc(src, context)}
            controls={controls ?? true}
            {...rest}
          />
        )
      },

      table({ children, ...rest }) {
        return (
          <div className="cf-md-table-wrap">
            <table {...rest}>{children}</table>
          </div>
        )
      },

      pre({ children, ...rest }) {
        if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
          const codeClass = children.props.className
          const rawCode = extractText(children.props.children).replace(/\n$/, '')
          const lang = parseCodeLanguage(codeClass)
          return <MarkdownCodeBlock code={rawCode} lang={lang} copyLabel={copyCodeLabel} />
        }
        const plain = extractText(children).replace(/\n$/, '')
        if (plain) {
          return <MarkdownCodeBlock code={plain} copyLabel={copyCodeLabel} />
        }
        return <pre {...rest}>{children}</pre>
      },

      div({ children, className, ...rest }) {
        const alertAttr = (rest as Record<string, unknown>)['data-alert']
        if (isAlertKind(alertAttr)) {
          const meta = ALERT_META[alertAttr]
          return (
            <div className={className} {...rest}>
              <div className="cf-md-alert__title">
                <Icon icon={meta.icon} size={16} />
                <span>{alertLabels[alertAttr]}</span>
              </div>
              <div className="cf-md-alert__body">{children}</div>
            </div>
          )
        }
        return (
          <div className={className} {...rest}>
            {children}
          </div>
        )
      },
    }
  }, [anchorLabel, context, copyCodeLabel, t])

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {normalizedRaw}
      </ReactMarkdown>
    </div>
  )
}
