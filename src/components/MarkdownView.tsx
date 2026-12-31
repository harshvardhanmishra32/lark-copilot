import { type ReactNode } from 'react';
import { SyntaxBlock } from './SyntaxBlock';

interface MarkdownViewProps {
  content: string;
  streaming?: boolean;
  compact?: boolean;
  className?: string;
}

type TableAlign = 'left' | 'center' | 'right';

function openSafeExternal(href: string) {
  const trimmed = href.trim();
  if (!/^https?:\/\//i.test(trimmed) && !/^mailto:/i.test(trimmed)) return;
  if (typeof window !== 'undefined' && window.larkDesktop?.openExternal) {
    void window.larkDesktop.openExternal(trimmed);
  } else {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
  }
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches: **bold**, *italic*, _italic_ (word-boundary safe), `code`, [label](url), bare https URL
  const pattern =
    /(\*\*[^*\n]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|(?<![A-Za-z0-9_])_[^_\n]+_(?![A-Za-z0-9_])|`[^`\n]+`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)|(?<!\()https?:\/\/[^\s<>)]+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--ink)]">
          {renderInline(token.slice(2, -2), `${key}-b`)}
        </strong>
      );
    } else if (
      (token.startsWith('*') && token.endsWith('*') && token.length > 2) ||
      (token.startsWith('_') && token.endsWith('_') && token.length > 2)
    ) {
      nodes.push(
        <em key={key} className="italic text-[var(--ink)]">
          {renderInline(token.slice(1, -1), `${key}-i`)}
        </em>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded-[4px] border border-[var(--border)] bg-[var(--surface-raised)] px-1 py-[1px] font-mono text-[0.92em] text-[var(--ink)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[') && match[2] && match[3]) {
      const label = match[2];
      const href = match[3];
      nodes.push(
        <a
          key={key}
          href={href}
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            openSafeExternal(href);
          }}
          className="text-[var(--accent)] underline decoration-[var(--accent-border)] underline-offset-2 transition-colors hover:decoration-[var(--accent)]"
        >
          {label}
        </a>
      );
    } else if (/^https?:\/\//i.test(token)) {
      nodes.push(
        <a
          key={key}
          href={token}
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            openSafeExternal(token);
          }}
          className="text-[var(--accent)] underline decoration-[var(--accent-border)] underline-offset-2 transition-colors hover:decoration-[var(--accent)]"
        >
          {token}
        </a>
      );
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseTableSeparator(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) aligns.push('center');
    else if (cell.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

export function MarkdownView({
  content,
  streaming = false,
  compact = false,
  className = '',
}: MarkdownViewProps) {
  if (!content && !streaming) return null;

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  const paraClass = compact
    ? 'my-1.5 text-[1em] leading-[1.52] text-[var(--ink)]'
    : 'my-2 text-[1em] leading-[1.6] text-[var(--ink)]';

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (stable even while streaming before closing fence arrives)
    const fenceMatch = line.match(/^```([\w.+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || 'text';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && /^```\s*$/.test(lines[i])) {
        i++;
      }
      blocks.push(
        <SyntaxBlock
          key={`code-${blocks.length}`}
          code={codeLines.join('\n')}
          language={lang}
          compact={compact}
        />
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr key={`hr-${blocks.length}`} className="my-3 border-[var(--border)]" />);
      i++;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      const cls =
        level === 1
          ? compact
            ? 'mt-2.5 mb-1 text-[1.1em] font-semibold text-[var(--ink)]'
            : 'mt-4 mb-2 text-[1.2em] font-semibold text-[var(--ink)]'
          : level === 2
            ? compact
              ? 'mt-2 mb-1 text-[1.04em] font-semibold text-[var(--ink)]'
              : 'mt-3.5 mb-1.5 text-[1.08em] font-semibold text-[var(--ink)]'
            : 'mt-2.5 mb-1 text-[1em] font-semibold text-[var(--ink)]';
      const hKey = `h-${blocks.length}`;
      const HeadingTag = level === 1 ? 'h3' : level === 2 ? 'h4' : level === 3 ? 'h5' : 'h6';
      blocks.push(
        <HeadingTag key={hKey} className={cls}>
          {renderInline(text, hKey)}
        </HeadingTag>
      );
      i++;
      continue;
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length) {
      const aligns = parseTableSeparator(lines[i + 1]);
      if (aligns) {
        const headers = splitTableRow(line);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const tableKey = `tbl-${blocks.length}`;
        blocks.push(
          <div
            key={tableKey}
            className={`overflow-x-auto rounded-[8px] border border-[var(--border)] ${
              compact ? 'my-2' : 'my-3'
            }`}
          >
            <table className="w-full border-collapse text-left text-[0.92em] tabular-nums">
              <thead className="bg-[var(--surface-raised)]">
                <tr>
                  {headers.map((header, colIdx) => (
                    <th
                      key={`${tableKey}-h-${colIdx}`}
                      scope="col"
                      style={{ textAlign: aligns[colIdx] ?? 'left' }}
                      className="border-b border-[var(--border)] px-3 py-1.5 font-medium text-[var(--ink)]"
                    >
                      {renderInline(header, `${tableKey}-h-${colIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIdx) => (
                  <tr
                    key={`${tableKey}-r-${rowIdx}`}
                    className="border-b border-[var(--border)] last:border-b-0"
                  >
                    {headers.map((_, colIdx) => (
                      <td
                        key={`${tableKey}-c-${rowIdx}-${colIdx}`}
                        style={{ textAlign: aligns[colIdx] ?? 'left' }}
                        className="px-3 py-1.5 text-[var(--ink-secondary)]"
                      >
                        {renderInline(row[colIdx] ?? '', `${tableKey}-c-${rowIdx}-${colIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      const bqKey = `bq-${blocks.length}`;
      blocks.push(
        <blockquote
          key={bqKey}
          className="my-2 border-l-2 border-[var(--border-strong)] pl-3 text-[var(--ink-secondary)]"
        >
          {quoteLines.map((ql, idx) => (
            <p key={`${bqKey}-${idx}`} className="my-0.5 leading-[1.55]">
              {renderInline(ql, `${bqKey}-${idx}`)}
            </p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      const ulKey = `ul-${blocks.length}`;
      blocks.push(
        <ul
          key={ulKey}
          className={`${compact ? 'my-1.5 space-y-1' : 'my-2 space-y-1.5'} list-disc pl-5 text-[var(--ink)]`}
        >
          {items.map((item, idx) => (
            <li key={`${ulKey}-${idx}`} className="leading-[1.55]">
              {renderInline(item, `${ulKey}-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      const olKey = `ol-${blocks.length}`;
      blocks.push(
        <ol
          key={olKey}
          className={`${compact ? 'my-1.5 space-y-1' : 'my-2 space-y-1.5'} list-decimal pl-5 text-[var(--ink)]`}
        >
          {items.map((item, idx) => (
            <li key={`${olKey}-${idx}`} className="leading-[1.55]">
              {renderInline(item, `${olKey}-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && parseTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    const pKey = `p-${blocks.length}`;
    blocks.push(
      <p key={pKey} className={paraClass}>
        {renderInline(paraLines.join(' '), pKey)}
      </p>
    );
  }

  return (
    <div className={`min-w-0 break-words first:[&>*]:mt-0 last:[&>*]:mb-0 ${className}`}>
      {blocks}
      {streaming && <span className="streaming-caret" aria-hidden="true" />}
    </div>
  );
}
