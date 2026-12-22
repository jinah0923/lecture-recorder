// Fixes the diagram-source mistakes the AI keeps making, before mermaid sees
// them (screen and PDF via lib/mermaidRender.ts, Notion export as text). Each
// one either broke the whole diagram ("다이어그램 문법에 오류") or, worse,
// drew it with part of a label silently missing:
//  - a stray Markdown backtick, e.g. `root((시산표 계정))\``;
//  - a mindmap line whose text has parentheses, e.g.
//    `성취기준 (무엇을 배워야)` — mermaid reads "성취기준" as the node id and
//    "(무엇을 배워야)" as a rounded shape, so "성취기준" vanished;
//  - a flowchart label with parentheses but no quotes, e.g.
//    `A[성취기준 (무엇)]` — a syntax error.
// The fix is the quoting the prompt asks for (MERMAID_DIAGRAM_RULE); a
// source that is already right comes back unchanged.

// A mindmap node that is already a proper shape: optional id (no spaces or
// brackets), then one complete shape, e.g. root((주제)), a["텍스트"], b{{x}}.
const MINDMAP_SHAPE = /^[^\s()[\]{}"]*(?:\(\(.*\)\)|\(.*\)|\[.*\]|\{\{.*\}\}|\)\).*\(\(|\).*\()$/;
// Lines mindmap gives another meaning: ::icon(...) and :::class.
const MINDMAP_DECORATION = /^:::?/;

function quoteLabel(text: string): string {
  // A double quote can't appear inside a quoted label; #quot; is mermaid's
  // escape for it.
  return `"${text.replace(/"/g, "#quot;")}"`;
}

// Backticks outside double-quoted labels. (Inside quotes they are mermaid's
// "markdown string" syntax, so those are kept.)
function stripStrayBackticks(line: string): string {
  if (!line.includes("`")) return line;
  let inQuotes = false;
  let out = "";
  for (const char of line) {
    if (char === '"') inQuotes = !inQuotes;
    if (char === "`" && !inQuotes) continue;
    out += char;
  }
  return out;
}

function repairMindmap(lines: string[]): string[] {
  let counter = 0;
  return lines.map((line, index) => {
    if (index === 0) return line; // the "mindmap" header
    const content = line.trim();
    if (!content || MINDMAP_DECORATION.test(content) || !/[()[\]{}]/.test(content)) return line;
    if (MINDMAP_SHAPE.test(content)) return line;
    const indent = line.slice(0, line.length - line.trimStart().length);
    counter += 1;
    return `${indent}n${counter}[${quoteLabel(content)}]`;
  });
}

// flowchart / graph: A[text (x)] → A["text (x)"], and the same for an edge
// label |text (x)|. Only labels with parentheses and no quotes are touched.
const UNQUOTED_SQUARE_LABEL = /(\b[A-Za-z0-9_]+)\[(?!["(\[/\\])([^\]"]*[()][^\]"]*)\]/g;
const UNQUOTED_EDGE_LABEL = /\|(?!")([^|"]*[()][^|"]*)\|/g;

function repairFlowchartLine(line: string): string {
  if (!/[()]/.test(line)) return line;
  return line
    .replace(UNQUOTED_SQUARE_LABEL, (_match, id: string, text: string) => `${id}[${quoteLabel(text.trim())}]`)
    .replace(UNQUOTED_EDGE_LABEL, (_match, text: string) => `|${quoteLabel(text.trim())}|`);
}

export function repairMermaidSource(code: string): string {
  const lines = code.split("\n").map(stripStrayBackticks);
  const firstLine = lines.findIndex((line) => line.trim() && !line.trim().startsWith("%%"));
  if (firstLine === -1) return lines.join("\n");
  const kind = lines[firstLine].trim().split(/\s+/)[0];
  if (kind === "mindmap") {
    return [...lines.slice(0, firstLine), ...repairMindmap(lines.slice(firstLine))].join("\n");
  }
  if (kind === "flowchart" || kind === "graph") {
    return lines.map((line, index) => (index <= firstLine ? line : repairFlowchartLine(line))).join("\n");
  }
  return lines.join("\n");
}
