import { createHash } from "node:crypto";
import { assertReadOnlyBrowserNavigation } from "./security";
import { sanitizeBrowserUrl } from "./types";

export function browserText(html: string) {
  return html
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code: string) => {
      const n = code[0]?.toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
export function extractHttpBrowserPage(html: string, rawUrl: string, plain = false) {
  const title = plain
    ? new URL(rawUrl).hostname
    : browserText(
        html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? new URL(rawUrl).hostname,
      ).slice(0, 200);
  const main = plain
    ? html
    : (html.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/i)?.[2] ?? html);
  const fullText = plain ? html.trim() : browserText(main);
  const headings = plain
    ? []
    : [...main.matchAll(/<h[123]\b[^>]*>([\s\S]*?)<\/h[123]\s*>/gi)]
        .slice(0, 20)
        .map((match) => browserText(match[1]!).slice(0, 200));
  const links: Array<{ url: string; text: string }> = [];
  if (!plain)
    for (const match of main.matchAll(
      /<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi,
    )) {
      if (links.length >= 50) break;
      try {
        const url = assertReadOnlyBrowserNavigation(new URL(match[2]!, rawUrl).href).href;
        const text = browserText(match[3]!).slice(0, 160);
        if (text) links.push({ url: sanitizeBrowserUrl(url), text });
      } catch {}
    }
  return {
    url: sanitizeBrowserUrl(rawUrl),
    title,
    text: fullText.slice(0, 8000),
    headings,
    links,
    elements: [],
    truncated: fullText.length > 8000,
    contentHash: createHash("sha256").update(fullText).digest("hex"),
  };
}
export function needsBrowserRendering(html: string, text: string) {
  return (
    text.length < 200 ||
    /enable javascript|javascript (?:is required|disabled)|please turn on javascript/i.test(text) ||
    (/<script\b/i.test(html) &&
      (text.length < 600 ||
        /<(?:div|main)\b[^>]*id=["'](?:root|app|__next)["'][^>]*>\s*<\//i.test(html)))
  );
}
