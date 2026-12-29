import { expect, test } from "bun:test";
import {
  builtinFailed,
  errorStack,
  parseGitShow,
  parseSources,
  planFromArgs,
  redact,
  redactArgs,
  todosFromArgs,
} from "./activity";

test("tool arguments never keep secrets or file bodies", () => {
  const args = redactArgs("computer_use", {
    url: "https://user:hunter2@example.com/x",
    apiKey: "plain-value",
    nested: { authorization: "Bearer abcdefghijklmnop" },
  });
  expect(JSON.stringify(args)).not.toContain("hunter2");
  expect(JSON.stringify(args)).not.toContain("plain-value");
  expect(JSON.stringify(args)).not.toContain("abcdefghijklmnop");
  expect(redactArgs("save_document", { name: "a.md", content: "rahasia" })).toEqual({
    name: "a.md",
    content: "[7 karakter]",
  });
  expect(
    redactArgs("apply_patch", { ops: [{ type: "write", path: ".env", content: "TOKEN=1" }] }),
  ).toEqual({ ops: [{ type: "write", path: ".env" }] });
  expect(redact("sk-abcdefghijklmnopqrstuvwxyz")).not.toContain("abcdefghijklmnop");
});

test("sources come only from real results with web addresses", () => {
  const search =
    'Hasil pencarian web untuk "x":\n\n1. Judul satu\nhttps://a.example/doc\nringkas\n\n2. Lain\njavascript:alert(1)\nx';
  expect(parseSources("web_search", search)).toEqual([
    { url: "https://a.example/doc", title: "Judul satu" },
  ]);
  expect(parseSources("computer_use", "Halaman: Beranda\nURL: https://b.example/\n\nisi")).toEqual([
    { url: "https://b.example/", title: "Beranda" },
  ]);
  expect(parseSources("remember", "1. x\nhttps://c.example")).toEqual([]);
});

test("prose failures from built-in tools are reported as failed", () => {
  expect(builtinFailed("web_search", "Pencarian web gagal: HTTP 500.")).toBe(true);
  expect(builtinFailed("web_search", "Hasil pencarian web")).toBe(false);
  expect(builtinFailed("delegate_to_agent", "[Hasil dari Riset]\nok")).toBe(false);
  expect(builtinFailed("delegate_to_agent", "Delegasi dibatasi satu agent.")).toBe(true);
});

test("plan and to-do input is validated", () => {
  expect(planFromArgs({ steps: [] })).toBeUndefined();
  expect(planFromArgs({ title: "T", steps: [{ title: "a", status: "aneh" }] })).toEqual({
    title: "T",
    steps: [{ title: "a", status: "pending" }],
  });
  expect(todosFromArgs({ todos: [{ content: "b", status: "completed" }, { content: "" }] })).toEqual([
    { content: "b", status: "completed" },
  ]);
  expect(todosFromArgs({})).toBeUndefined();
});

test("git show output becomes a commit card with line counts", () => {
  const output =
    "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678\x1fa1b2c3d\x1fkataku-agent\x1f2026-01-02T03:04:05Z\x1fPerbaiki login\n\n3\t1\tsrc/a.ts\n-\t-\tlogo.png\n----\nM\tsrc/a.ts\nA\tlogo.png\n";
  expect(parseGitShow(output)).toEqual({
    hash: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    shortHash: "a1b2c3d",
    author: "kataku-agent",
    date: "2026-01-02T03:04:05Z",
    message: "Perbaiki login",
    files: [
      { path: "src/a.ts", status: "modified", added: 3, removed: 1 },
      { path: "logo.png", status: "added" },
    ],
  });
  expect(parseGitShow("fatal: not a git repository")).toBeUndefined();
});

test("error stacks drop the server's absolute path", () => {
  const stack = errorStack(new Error("gagal token=abcdef123456"));
  expect(stack).toContain("apps/server/src/coding/activity.test.ts");
  expect(stack).not.toContain(process.cwd().replace(/apps\/server$/, "apps"));
  expect(stack).not.toContain("abcdef123456");
});
