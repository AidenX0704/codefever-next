import { useMemo } from 'react'

import { highlightLines } from '@/helpers/prism'


export interface CodeViewerProps {
  /** 文件原文（接口返回的 `object.raw`）。 */
  raw: string
  /** 文件路径，用于判定高亮语言（`null` 时按 markdown）。 */
  path?: string | null
  /** 指定语言（覆盖按扩展名推断，diff 片段会用）。 */
  language?: string
  /** 跳转锚点行号（`#L12` 场景）；为 1 基。 */
  focusLine?: number
  /** 点击行号回调（写入 `#L12` 永久锚点并高亮当前行）。 */
  onSelectLine?: (lineNumber: number) => void
}

/**
 * 代码查看器（DESIGN.md §6 G5：实色底、等宽字、点击行号整行高亮 `#L12`，无左侧竖条）。
 */
export function CodeViewer({ raw, path, language, focusLine, onSelectLine }: CodeViewerProps) {
  const lines = useMemo(() => highlightLines(raw, path, language), [raw, path, language])
  const plainLines = useMemo(() => raw.split('\n'), [raw])

  return (
    <table className="cf-code">
      <tbody>
        {plainLines.map((line, index) => {
          const lineNumber = index + 1
          const isFocus = focusLine !== undefined && lineNumber === focusLine
          return (
            <tr
              key={index}
              id={onSelectLine ? `L${lineNumber}` : undefined}
              className={isFocus ? 'cf-code__row cf-code__row--focus' : 'cf-code__row'}
            >
              <td className="cf-code__lineno">
                {onSelectLine ? (
                  <button
                    type="button"
                    className="cf-code__lineno-btn"
                    onClick={() => onSelectLine(lineNumber)}
                  >
                    {lineNumber}
                  </button>
                ) : (
                  <code>{lineNumber}</code>
                )}
              </td>
              <td className="cf-code__cell">
                <code className="cf-code__code" dangerouslySetInnerHTML={{ __html: lines[index] ?? escapeHtml(line) }} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
