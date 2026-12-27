/**
 * A small, safe Markdown renderer for model answers: paragraphs, headings, lists, code blocks, **bold**, *italic*,
 * `code`, and [K1] / [C1] citation chips. It builds React elements (never raw HTML), so model output cannot inject
 * markup or scripts.
 */
import type { ReactNode } from "react";

type Cite = (marker: string) => void;

function inline(text: string, onCite: Cite, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\[(?:[KC]\d+)(?:\s*,\s*[KC]\d+)*\])|(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)/g;
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const [token] = m;
    const k = `${key}-${n++}`;
    if (m[1]) {
      for (const marker of token.slice(1, -1).split(/\s*,\s*/)) {
        out.push(<button key={`${k}-${marker}`} className={`cite ${marker.startsWith("K") ? "k" : "c"}`} onClick={() => onCite(marker)} title={marker.startsWith("K") ? "Knowledge source" : "Prior context"}>{marker}</button>);
      }
    } else if (m[2]) out.push(<code key={k}>{token.slice(1, -1)}</code>);
    else if (m[3]) out.push(<strong key={k}>{inline(token.slice(2, -2), onCite, k)}</strong>);
    else out.push(<em key={k}>{inline(token.slice(1, -1), onCite, k)}</em>);
    last = m.index! + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, onCite = () => undefined }: { text: string; onCite?: Cite }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  let b = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const key = `b${b++}`;
    if (line.startsWith("```")) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i++]!);
      i++;
      blocks.push(<pre key={key} className="md-code">{code.join("\n")}</pre>);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(<div key={key} className={`md-h md-h${heading[1]!.length}`}>{inline(heading[2]!, onCite, key)}</div>);
      i++;
      continue;
    }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i]!)) {
        let item = lines[i]!.replace(/^\s*([-*]|\d+[.)])\s+/, "");
        i++;
        while (i < lines.length && lines[i]!.trim() && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i]!) && /^\s{2,}/.test(lines[i]!)) item += ` ${lines[i++]!.trim()}`;
        items.push(item);
      }
      const children = items.map((it, j) => <li key={j}>{inline(it, onCite, `${key}-${j}`)}</li>);
      blocks.push(ordered ? <ol key={key}>{children}</ol> : <ul key={key}>{children}</ul>);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,4}\s|```|\s*([-*]|\d+[.)])\s+)/.test(lines[i]!)) para.push(lines[i++]!);
    blocks.push(<p key={key}>{inline(para.join(" "), onCite, key)}</p>);
  }
  return <div className="md">{blocks}</div>;
}
