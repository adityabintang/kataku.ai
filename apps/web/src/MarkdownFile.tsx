import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./markdown-file.css";

export type MarkdownMode = "text" | "preview";

export function isMarkdownFile(path: string) {
  return /\.(md|markdown)$/i.test(path);
}

export function MarkdownModeSwitch({ mode, onChange }: {
  mode: MarkdownMode;
  onChange: (mode: MarkdownMode) => void;
}) {
  return (
    <div className="markdown-mode-switch" role="group" aria-label="Tampilan file Markdown">
      <button type="button" aria-pressed={mode === "text"} onClick={() => onChange("text")}>Teks</button>
      <button type="button" aria-pressed={mode === "preview"} onClick={() => onChange("preview")}>Preview Markdown</button>
    </div>
  );
}

export function MarkdownFilePreview({ content }: { content: string }) {
  return (
    <article className="markdown-file-preview" aria-label="Preview Markdown" tabIndex={0}>
      {content.length ? (
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
          a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
          table: ({ children }) => <div className="markdown-file-table"><table>{children}</table></div>,
        }}>{content}</ReactMarkdown>
      ) : <p>File ini kosong.</p>}
    </article>
  );
}
