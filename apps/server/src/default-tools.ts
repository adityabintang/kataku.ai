import { lookup } from "node:dns/promises";

const MAX_RESULTS = 5;
const MAX_PAGE_CHARS = 4000;
const FETCH_TIMEOUT_MS = 8000;

function decodeHtml(input: string) {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/\s+/g, " ")
    .trim();
}

function resolveResultUrl(href: string) {
  try {
    const url = new URL(href, "https://duckduckgo.com");
    const target = url.searchParams.get("uddg");
    return target ? decodeURIComponent(target) : url.toString();
  } catch {
    return href;
  }
}

export async function tavilySearch(
  query: string,
  apiKey: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const failure = "Pencarian web gagal: ";
  try {
    const res = await request("https://api.tavily.com/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, search_depth: "basic", max_results: MAX_RESULTS }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = [401, 403].includes(res.status)
        ? "Periksa konfigurasi akses Tavily."
        : [432, 433].includes(res.status)
          ? "Periksa kuota Tavily."
          : res.status === 429 ? "Batas permintaan tercapai. Coba lagi nanti." : "";
      return `${failure}Tavily HTTP ${res.status}. ${detail}`.trim();
    }
    const data = await res.json() as { results?: { url?: string; title?: string; content?: string }[] };
    if (!Array.isArray(data?.results)) return failure + "Format respons Tavily tidak valid.";
    const results: string[] = [];
    const seen = new Set<string>();
    for (const item of data.results) {
      if (typeof item?.url !== "string" || !URL.canParse(item.url)) continue;
      const url = new URL(item.url);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || seen.has(url.href)) continue;
      seen.add(url.href);
      const title = typeof item.title === "string" ? item.title.replace(/\s+/g, " ").trim() : "";
      const snippet = typeof item.content === "string" ? item.content.replace(/\s+/g, " ").trim() : "";
      // Keep the numbered title/URL format consumed by parseSources and the chat UI.
      results.push(`${results.length + 1}. ${title.slice(0, 200) || url.hostname}\n${url.href}\n${snippet.slice(0, 1200)}`);
      if (results.length >= MAX_RESULTS) break;
    }
    if (!results.length) return "Pencarian web tidak mengembalikan hasil yang bisa dibaca. Coba kueri lain.";
    return `Hasil pencarian web untuk "${query}":\n\n${results.join("\n\n")}`;
  } catch (error) {
    if (error instanceof SyntaxError) return failure + "Respons Tavily bukan JSON yang valid.";
    if (error instanceof Error && error.name === "TimeoutError") return failure + "Tavily melewati batas waktu.";
    return failure + "Tidak dapat terhubung ke Tavily.";
  }
}

export async function webSearch(args: any) {
  const query = String(args?.query ?? "").trim();
  if (!query) return "Pencarian web gagal: query kosong.";
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (apiKey) return tavilySearch(query, apiKey);
  const url = `https://duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; kataku.ai agent)",
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return "Pencarian web gagal: layanan pencarian tidak terjangkau. Coba lagi nanti.";
  }
  if (!res.ok) return `Pencarian web gagal: HTTP ${res.status}. Coba query lain.`;
  const html = await res.text();
  const results: string[] = [];
  const pattern =
    /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  for (const match of html.matchAll(pattern)) {
    const title = decodeHtml(match[2] ?? "");
    const snippet = decodeHtml(match[3] ?? "");
    if (!title) continue;
    results.push(
      `${results.length + 1}. ${title}\n${resolveResultUrl(match[1] ?? "")}\n${snippet}`,
    );
    if (results.length >= MAX_RESULTS) break;
  }
  if (!results.length)
    return "Pencarian web tidak mengembalikan hasil yang bisa dibaca. Coba query yang lebih spesifik.";
  return `Hasil pencarian web untuk "${query}":\n\n${results.join("\n\n")}`;
}

function ipv4Parts(ip: string) {
  const parts = ip.split(".").map((p) => Number(p));
  return parts.length === 4 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 255)
    ? parts
    : null;
}

export function isPrivateAddress(ip: string) {
  const v4 = ipv4Parts(ip);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const lower = ip.toLowerCase();
  return (
    lower === "::1" ||
    lower === "::" ||
    lower.startsWith("fe80:") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("::ffff:127.") ||
    lower.startsWith("::ffff:10.") ||
    lower.startsWith("::ffff:192.168.")
  );
}

async function assertPublicUrl(raw: string): Promise<{ error: string } | { url: URL }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { error: "computer_use gagal: URL tidak valid." } as const;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { error: "computer_use hanya membuka URL http atau https publik." } as const;
  if (url.username || url.password)
    return { error: "computer_use tidak membuka URL dengan kredensial." } as const;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local"))
    return { error: "computer_use tidak membuka alamat lokal." } as const;
  if (isPrivateAddress(host))
    return { error: "computer_use tidak membuka alamat IP privat." } as const;
  try {
    const addresses = await lookup(host, { all: true, verbatim: true });
    if (addresses.some((a) => isPrivateAddress(a.address)))
      return { error: "computer_use tidak membuka host yang mengarah ke alamat privat." } as const;
  } catch {
    // DNS resolution is attempted again by fetch; a failure surfaces there.
  }
  return { url } as const;
}

function htmlToText(html: string) {
  const title = decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  return { title, text: decodeHtml(body).slice(0, MAX_PAGE_CHARS) };
}

export async function computerUse(args: any): Promise<string> {
  const action = String(args?.action ?? "open_url").trim();
  if (action !== "open_url")
    return "computer_use saat ini hanya bisa membuka dan membaca halaman web publik (action: open_url). Klik, isi formulir, dan login belum tersedia.";
  const checked = await assertPublicUrl(String(args?.url ?? "").trim());
  if ("error" in checked) return checked.error;
  let current = checked.url;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const res = await fetch(current, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; kataku.ai agent)",
          Accept: "text/html, text/plain",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location || hop === 3) return "computer_use gagal: terlalu banyak pengalihan.";
        const next = await assertPublicUrl(new URL(location, current).toString());
        if ("error" in next) return next.error;
        current = next.url;
        continue;
      }
      if (!res.ok) return `computer_use gagal membuka halaman: HTTP ${res.status}.`;
      const type = res.headers.get("content-type") ?? "";
      if (!/text\/html|text\/plain|application\/xhtml/.test(type))
        return "computer_use hanya membaca halaman HTML atau teks biasa.";
      const raw = (await res.text()).slice(0, 500_000);
      const { title, text } = type.includes("text/plain")
        ? { title: "", text: raw.replace(/\s+/g, " ").trim().slice(0, MAX_PAGE_CHARS) }
        : htmlToText(raw);
      if (!text)
        return "computer_use membuka halaman, tetapi tidak menemukan teks yang bisa dibaca.";
      return `Halaman: ${title || current.toString()}\nURL: ${current.toString()}\n\n${text}`;
    }
  } catch {
    return "computer_use gagal: halaman tidak terjangkau atau melewati batas waktu.";
  }
  return "computer_use gagal membuka halaman.";
}

export function programmaticToolCalling() {
  return "programmatic_tool_calling belum bisa menjalankan kode di server karena sandbox kode belum tersedia. Jangan mengarang hasil eksekusi. Gunakan web_search, computer_use, remember, atau schedule_task bila relevan, atau minta pengguna menjalankan kode di lingkungannya.";
}
