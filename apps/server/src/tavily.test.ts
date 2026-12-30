import { expect, test } from "bun:test";
import { builtinFailed, parseSources, redactRunText } from "./coding/activity";
import { tavilySearch, webSearch } from "./default-tools";

test("Tavily uses server authentication and preserves source cards", async () => {
  const result = await tavilySearch("panduan", "fixture", async (url, init) => {
    expect(url).toBe("https://api.tavily.com/search");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer fixture");
    expect(JSON.parse(String(init.body))).toEqual({
      query: "panduan",
      max_results: 5,
      search_depth: "basic",
    });
    return Response.json({
      results: [
        { title: "Panduan\nresmi", url: "https://example.org/docs", content: "Ringkas." },
        { url: "https://example.org/docs" },
        { url: "https://user:pass@example.com/" },
        { url: "javascript:void(0)" },
      ],
    });
  });
  expect(result).toContain("Ringkas.");
  expect(parseSources("web_search", result)).toEqual([
    { title: "Panduan resmi", url: "https://example.org/docs" },
  ]);
});

test("Tavily errors never expose response bodies or credentials", async () => {
  for (const status of [401, 429, 432, 433, 500]) {
    const result = await tavilySearch(
      "test",
      "fixture",
      async () => new Response("private body", { status }),
    );
    expect(builtinFailed("web_search", result)).toBe(true);
    expect(result).toContain(String(status));
    expect(result).not.toContain("private body");
  }
  expect(redactRunText("tvly-fake0123456789012345")).not.toContain("tvly-");
});

test("empty search and network errors trigger research recovery", async () => {
  for (const result of [
    await webSearch({ query: " " }),
    await tavilySearch("test", "fixture", async () => Response.json({ results: [] })),
    await tavilySearch("test", "fixture", async () => Response.json({})),
    await tavilySearch("test", "fixture", async () => {
      throw new DOMException("timeout", "TimeoutError");
    }),
  ])
    expect(builtinFailed("web_search", result)).toBe(true);
});
