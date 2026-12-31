import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

interface SyntaxBlockProps {
  code: string;
  language?: string;
  compact?: boolean;
}

type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'type' | 'number' | 'fn' | 'op';

const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  golang: 'go',
  rs: 'rust',
  cpp: 'cpp',
  'c++': 'cpp',
  cc: 'cpp',
  c: 'cpp',
  cs: 'java',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  sql: 'sql',
  json: 'json',
  java: 'java',
};

const KEYWORDS_BY_FAMILY: Record<string, Set<string>> = {
  cLike: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
    'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from',
    'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new',
    'null', 'of', 'package', 'private', 'protected', 'public', 'readonly', 'return', 'static',
    'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var',
    'void', 'while', 'yield', 'as', 'final', 'abstract', 'synchronized', 'throws', 'volatile',
    'namespace', 'template', 'typename', 'auto', 'constexpr', 'struct', 'union', 'virtual',
    'override', 'nullptr', 'using', 'bool', 'char', 'double', 'float', 'int', 'long', 'short',
    'signed', 'unsigned', 'size_t',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'True',
    'try', 'while', 'with', 'yield', 'match', 'case', 'self', 'cls',
  ]),
  go: new Set([
    'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
    'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range',
    'return', 'select', 'struct', 'switch', 'type', 'var', 'true', 'false', 'nil', 'iota',
  ]),
  rust: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
    'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait',
    'true', 'type', 'unsafe', 'use', 'where', 'while', 'Some', 'None', 'Ok', 'Err',
  ]),
  sql: new Set([
    'select', 'from', 'where', 'join', 'inner', 'left', 'right', 'full', 'outer', 'cross',
    'on', 'group', 'by', 'order', 'asc', 'desc', 'having', 'limit', 'offset', 'union', 'all',
    'distinct', 'as', 'and', 'or', 'not', 'in', 'is', 'null', 'like', 'ilike', 'between',
    'exists', 'case', 'when', 'then', 'else', 'end', 'insert', 'into', 'values', 'update',
    'set', 'delete', 'create', 'table', 'index', 'view', 'alter', 'drop', 'with', 'returning',
    'primary', 'key', 'foreign', 'references', 'constraint', 'count', 'sum', 'avg', 'min', 'max',
    'true', 'false', 'over', 'partition',
  ]),
  bash: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'while', 'until', 'case', 'esac',
    'in', 'function', 'return', 'export', 'local', 'readonly', 'exit', 'echo', 'cd', 'grep',
    'sed', 'awk', 'cat', 'curl', 'npm', 'npx', 'node', 'git', 'python', 'python3', 'docker',
    'true', 'false',
  ]),
  json: new Set(['true', 'false', 'null']),
};

function getKeywords(lang: string): { set: Set<string>; caseInsensitive: boolean; hashComment: boolean; sqlComment: boolean } {
  const norm = LANG_ALIASES[lang.toLowerCase()] ?? lang.toLowerCase();
  if (norm === 'python') return { set: KEYWORDS_BY_FAMILY.python, caseInsensitive: false, hashComment: true, sqlComment: false };
  if (norm === 'go') return { set: KEYWORDS_BY_FAMILY.go, caseInsensitive: false, hashComment: false, sqlComment: false };
  if (norm === 'rust') return { set: KEYWORDS_BY_FAMILY.rust, caseInsensitive: false, hashComment: false, sqlComment: false };
  if (norm === 'sql') return { set: KEYWORDS_BY_FAMILY.sql, caseInsensitive: true, hashComment: false, sqlComment: true };
  if (norm === 'bash') return { set: KEYWORDS_BY_FAMILY.bash, caseInsensitive: false, hashComment: true, sqlComment: false };
  if (norm === 'json') return { set: KEYWORDS_BY_FAMILY.json, caseInsensitive: false, hashComment: false, sqlComment: false };
  return { set: KEYWORDS_BY_FAMILY.cLike, caseInsensitive: false, hashComment: false, sqlComment: false };
}

function tokenizeLine(line: string, lang: string): Array<{ kind: TokenKind; text: string }> {
  const { set: keywords, caseInsensitive, hashComment, sqlComment } = getKeywords(lang);
  const tokens: Array<{ kind: TokenKind; text: string }> = [];
  let i = 0;

  while (i < line.length) {
    const rest = line.slice(i);

    // Line comments
    if (
      (!sqlComment && !hashComment && rest.startsWith('//')) ||
      (hashComment && rest.startsWith('#')) ||
      (sqlComment && rest.startsWith('--')) ||
      (rest.startsWith('/*'))
    ) {
      if (rest.startsWith('/*')) {
        const end = rest.indexOf('*/', 2);
        const text = end >= 0 ? rest.slice(0, end + 2) : rest;
        tokens.push({ kind: 'comment', text });
        i += text.length;
        continue;
      }
      tokens.push({ kind: 'comment', text: rest });
      break;
    }

    // Strings
    const ch = line[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\' && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j++;
          break;
        }
        j++;
      }
      tokens.push({ kind: 'string', text: line.slice(i, j) });
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(line[i - 1]))) {
      const m = rest.match(/^(?:0x[0-9a-fA-F]+|[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/);
      if (m) {
        tokens.push({ kind: 'number', text: m[0] });
        i += m[0].length;
        continue;
      }
    }

    // Identifiers & keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const m = rest.match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
      if (m) {
        const word = m[0];
        const lookup = caseInsensitive ? word.toLowerCase() : word;
        let kind: TokenKind = 'plain';
        if (keywords.has(lookup)) {
          kind = 'keyword';
        } else if (line[i + word.length] === '(') {
          kind = 'fn';
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
          kind = 'type';
        }
        tokens.push({ kind, text: word });
        i += word.length;
        continue;
      }
    }

    // Operators / punctuation
    if (/[=+\-*/%<>!&|^~?:;,.(){}[\]]/.test(ch)) {
      tokens.push({ kind: 'op', text: ch });
      i++;
      continue;
    }

    // Whitespace / other
    let j = i + 1;
    while (j < line.length && /\s/.test(line[j])) j++;
    tokens.push({ kind: 'plain', text: line.slice(i, j) });
    i = j;
  }

  return tokens;
}

const TOKEN_COLOR: Record<TokenKind, string> = {
  plain: 'var(--ink)',
  comment: 'var(--tok-comment)',
  string: 'var(--tok-string)',
  keyword: 'var(--tok-keyword)',
  type: 'var(--tok-type)',
  number: 'var(--tok-number)',
  fn: 'var(--tok-fn)',
  op: 'var(--tok-op)',
};

export function SyntaxBlock({ code, language = 'text', compact = false }: SyntaxBlockProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const displayLang = language.trim() || 'code';
  const renderedLines = useMemo<ReactNode[]>(() => {
    const clean = code.replace(/\n$/, '');
    const lines = clean.split('\n');
    const isPlain = !displayLang || displayLang === 'text' || displayLang === 'code' || displayLang === 'plain';
    return lines.map((line, lineIdx) => {
      if (isPlain) {
        return (
          <div key={lineIdx} className="min-h-[1.5em]">
            {line || ' '}
          </div>
        );
      }
      const tokens = tokenizeLine(line, displayLang);
      return (
        <div key={lineIdx} className="min-h-[1.5em]">
          {tokens.length === 0 ? ' ' : tokens.map((tok, idx) => (
            <span key={idx} style={{ color: TOKEN_COLOR[tok.kind] }}>
              {tok.text}
            </span>
          ))}
        </div>
      );
    });
  }, [code, displayLang]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code.replace(/\n$/, ''));
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  return (
    <div
      className={`overflow-hidden rounded-[8px] border border-[var(--code-border)] bg-[var(--code-bg)] ${
        compact ? 'my-2' : 'my-3'
      }`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--code-border)] bg-[var(--code-header)] px-3 py-1.5">
        <span className="min-w-0 truncate font-mono text-[0.85em] font-medium text-[var(--ink-muted)]">
          {displayLang}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label="Copy code"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] px-2 py-0.5 text-[0.85em] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-[var(--ok)]" strokeWidth={1.7} />
              <span className="text-[var(--ok)]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre
        className={`overflow-x-auto font-mono leading-[1.55] text-[var(--ink)] ${
          compact ? 'px-3 py-2 text-[0.89em]' : 'px-3.5 py-2.5 text-[0.92em]'
        }`}
      >
        <code>{renderedLines}</code>
      </pre>
    </div>
  );
}
