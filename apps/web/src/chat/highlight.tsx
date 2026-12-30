import { common, createLowlight } from "lowlight";
import type { ReactNode } from "react";

const languages: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  html: "xml",
  vue: "xml",
  svelte: "xml",
  svg: "xml",
  css: "css",
  json: "json",
  md: "markdown",
  py: "python",
  php: "php",
  rs: "rust",
  go: "go",
  java: "java",
  yml: "yaml",
  yaml: "yaml",
  sh: "bash",
};
const highlighter = createLowlight(common);
type HighlightNode = ReturnType<typeof highlighter.highlight>["children"][number];

function renderCode(node: HighlightNode, index: number): ReactNode {
  if (node.type === "text") return node.value;
  if (node.type === "element") {
    const classes = node.properties.className;
    return (
      <span key={index} className={Array.isArray(classes) ? classes.join(" ") : undefined}>
        {node.children.map(renderCode)}
      </span>
    );
  }
  return null;
}

export function highlightCode(code: string, hint: string): ReactNode {
  const language = Object.hasOwn(languages, hint) ? languages[hint] : hint;
  if (!language || !highlighter.registered(language) || code.length >= 100_000) return code;
  return highlighter.highlight(language, code).children.map(renderCode);
}
