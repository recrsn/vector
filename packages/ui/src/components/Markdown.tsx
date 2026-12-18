import { Lexer, type Token, type Tokens } from "marked";
import { Fragment, type ReactNode } from "react";

/**
 * Limited markdown for agent-written context.
 * Renders a fixed set of block and inline elements as React nodes. There is
 * no HTML pass-through: raw HTML and images render as plain text, and links
 * keep only http(s) and mailto targets.
 */

const SAFE_HREF = /^(https?:|mailto:)/i;

function inline(tokens: Token[] | undefined, key = ""): ReactNode[] {
  return (tokens ?? []).map((token, i) => inlineToken(token, `${key}${i}`));
}

function inlineToken(token: Token, key: string): ReactNode {
  const t = token as Tokens.Generic;
  switch (token.type) {
    case "strong":
      return (
        <strong key={key} className="font-semibold text-foreground">
          {inline(t.tokens, key)}
        </strong>
      );
    case "em":
      return <em key={key}>{inline(t.tokens, key)}</em>;
    case "del":
      return <del key={key}>{inline(t.tokens, key)}</del>;
    case "codespan":
      return (
        <code key={key} className="rounded bg-background px-1 py-px font-mono text-[0.85em] text-foreground">
          {(token as Tokens.Codespan).text}
        </code>
      );
    case "br":
      return <br key={key} />;
    case "link": {
      const link = token as Tokens.Link;
      if (!SAFE_HREF.test(link.href)) return <Fragment key={key}>{inline(link.tokens, key)}</Fragment>;
      return (
        <a key={key} href={link.href} target="_blank" rel="noreferrer" className="md-link">
          {inline(link.tokens, key)}
        </a>
      );
    }
    case "image":
      return <Fragment key={key}>{(token as Tokens.Image).text}</Fragment>;
    case "text":
      return t.tokens ? (
        <Fragment key={key}>{inline(t.tokens, key)}</Fragment>
      ) : (
        <Fragment key={key}>{t.text}</Fragment>
      );
    case "escape":
    case "html":
      return <Fragment key={key}>{t.text}</Fragment>;
    default:
      return <Fragment key={key}>{t.raw}</Fragment>;
  }
}

const HEADING = [
  "text-base font-semibold text-foreground",
  "text-[0.9375rem] font-semibold text-foreground",
  "text-sm font-semibold text-foreground",
];

function block(tokens: Token[], key = ""): ReactNode[] {
  return tokens.map((token, i) => blockToken(token, `${key}${i}.`));
}

function blockToken(token: Token, key: string): ReactNode {
  switch (token.type) {
    case "space":
      return null;
    case "heading": {
      const h = token as Tokens.Heading;
      const Tag = (`h${Math.min(h.depth + 2, 6)}`) as "h3";
      return (
        <Tag key={key} className={HEADING[Math.min(h.depth, 3) - 1]}>
          {inline(h.tokens, key)}
        </Tag>
      );
    }
    case "paragraph":
      return <p key={key}>{inline((token as Tokens.Paragraph).tokens, key)}</p>;
    case "text": {
      // Tight list items hold bare text blocks.
      const t = token as Tokens.Text;
      return <p key={key}>{t.tokens ? inline(t.tokens, key) : t.text}</p>;
    }
    case "code":
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded-md bg-background px-3 py-2 font-mono text-xs leading-5 text-ink-soft"
        >
          <code>{(token as Tokens.Code).text}</code>
        </pre>
      );
    case "blockquote":
      return (
        <blockquote key={key} className="border-l-2 border-border pl-3 text-muted-foreground">
          {block((token as Tokens.Blockquote).tokens, key)}
        </blockquote>
      );
    case "hr":
      return <hr key={key} className="border-border" />;
    case "list": {
      const list = token as Tokens.List;
      const Tag = list.ordered ? "ol" : "ul";
      const task = list.items.some((item) => item.task);
      return (
        <Tag
          key={key}
          start={list.ordered && list.start !== 1 && list.start !== "" ? Number(list.start) : undefined}
          className={`space-y-1 pl-5 ${task ? "list-none pl-0" : list.ordered ? "list-decimal" : "list-disc"} marker:text-muted-foreground`}
        >
          {list.items.map((item, i) => (
            <li key={`${key}${i}`} className={item.task ? "flex gap-2" : undefined}>
              {item.task && (
                <span aria-hidden className="shrink-0 text-muted-foreground">
                  {item.checked ? "☑" : "☐"}
                </span>
              )}
              <div className="min-w-0 space-y-1">
                {block(
                  item.tokens.filter((t) => t.type !== "checkbox"),
                  `${key}${i}.`,
                )}
              </div>
            </li>
          ))}
        </Tag>
      );
    }
    case "table": {
      const table = token as Tokens.Table;
      const align = (a: Tokens.TableCell["align"]) =>
        a === "right" ? "text-right" : a === "center" ? "text-center" : "text-left";
      return (
        <div key={key} className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {table.header.map((cell, i) => (
                  <th
                    key={i}
                    className={`border-b border-border px-2 py-1 font-medium text-muted-foreground ${align(cell.align)}`}
                  >
                    {inline(cell.tokens, `${key}h${i}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} className={`border-b border-border/60 px-2 py-1 align-top ${align(cell.align)}`}>
                      {inline(cell.tokens, `${key}${r}.${c}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "html":
      return (
        <p key={key} className="whitespace-pre-wrap">
          {(token as Tokens.HTML).text}
        </p>
      );
    default:
      return (
        <p key={key} className="whitespace-pre-wrap">
          {(token as Tokens.Generic).raw}
        </p>
      );
  }
}

/** Renders a top-level fenced block by its language, such as ```chart. */
export type CodeBlockRenderers = Record<string, (text: string) => ReactNode>;
/** Lays out a run of consecutive blocks of one language, such as a grid of charts. */
export type CodeBlockGroups = Record<string, (items: ReactNode[]) => ReactNode>;

export function Markdown({
  source,
  className = "",
  blocks,
  groups,
}: {
  source: string;
  className?: string;
  blocks?: CodeBlockRenderers;
  groups?: CodeBlockGroups;
}) {
  const tokens = Lexer.lex(source, { gfm: true, breaks: false });
  const lang = (token: Token) => (token.type === "code" && blocks?.[(token as Tokens.Code).lang ?? ""] ? (token as Tokens.Code).lang! : null);
  const out: ReactNode[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const kind = lang(token);
    if (!kind) {
      out.push(blockToken(token, `${i}.`));
      continue;
    }
    // Gather the run of blocks of this language, skipping blank lines between them.
    const items: ReactNode[] = [];
    let j = i;
    for (; j < tokens.length; j++) {
      const t = tokens[j]!;
      if (t.type === "space") continue;
      if (lang(t) !== kind) break;
      items.push(<Fragment key={j}>{blocks![kind]!((t as Tokens.Code).text)}</Fragment>);
    }
    out.push(<Fragment key={`b${i}`}>{groups?.[kind] ? groups[kind](items) : items}</Fragment>);
    i = j - 1;
  }
  return <div className={`md space-y-2.5 text-ink-soft ${className}`}>{out}</div>;
}
