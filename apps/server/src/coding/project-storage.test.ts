import { expect, spyOn, test } from "bun:test";
import { S3Client } from "bun";
import { cleanupSourcePage, projectEndpoint, readManifest } from "./project-storage";

function storage(...initial: string[]) {
  const keys = new Set(initial);
  const client = {
    file: (key: string) => ({
      async json() {
        if (keys.has(key)) return key;
        throw Object.assign(new Error("missing"), { code: "NoSuchKey" });
      },
    }),
    async list({ prefix, maxKeys }: { prefix: string; maxKeys: number }) {
      const matches = [...keys].filter((key) => key.startsWith(prefix));
      return {
        contents: matches.slice(0, maxKeys).map((key) => ({ key })),
        isTruncated: matches.length > maxKeys,
      };
    },
    async delete(key: string) {
      keys.delete(key);
    },
  };
  return { keys, client, legacyPrefix: "bucket/" };
}

test("strip only a trailing bucket segment", () => {
  const host = "https://example.com";
  expect(projectEndpoint(host, "bucket")).toBe(host);
  expect(projectEndpoint(host + "/bucket", "bucket")).toBe(host + "/");
  expect(projectEndpoint(host + "/proxy/bucket/", "bucket")).toBe(host + "/proxy");
  expect(projectEndpoint(host + "/mybucket", "bucket")).toBe(host + "/mybucket");
});

test("Bun signs new writes with a single bucket segment", () => {
  const client = new S3Client({
    endpoint: projectEndpoint("https://example.com/bucket", "bucket"),
    bucket: "bucket",
    accessKeyId: "test",
    secretAccessKey: "test",
    region: "auto",
  });
  const url = client.presign("coding-projects/abc/new.json", { method: "PUT" });
  expect(new URL(url).pathname).toBe("/bucket/coding-projects/abc/new.json");
});

test("prefer canonical source and fall back only for NoSuchKey", async () => {
  const store = storage("bucket/key");
  expect(await readManifest(store, "key")).toBe("bucket/key");
  store.keys.add("key");
  expect(await readManifest(store, "key")).toBe("key");
  const file = spyOn(store.client, "file").mockImplementationOnce(() => ({
    async json() {
      throw new Error("AccessDenied");
    },
  }));
  await expect(readManifest(store, "key")).rejects.toThrow("AccessDenied");
  expect(file).toHaveBeenCalledTimes(1);
});

test("cleanup drains both prefixes in batches and preserves other projects", async () => {
  const other = "bucket/coding-projects/abc2/file";
  const store = storage(
    other,
    "coding-projects/abc/new",
    ...Array.from({ length: 30 }, (_, i) => `bucket/coding-projects/abc/${i}`),
  );
  expect(await cleanupSourcePage(store, "abc")).toBe(false);
  expect(store.keys.size).toBe(7);
  expect(await cleanupSourcePage(store, "abc")).toBe(true);
  expect([...store.keys]).toEqual([other]);
});

test("reject list results outside the requested project", async () => {
  const key = "coding-projects/other/source.json";
  const store = storage(key);
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    spyOn(store.client, "list").mockResolvedValueOnce({
      contents: [{ key }],
      isTruncated: false,
    });
    await expect(cleanupSourcePage(store, "abc")).rejects.toThrow(
      "Unexpected project object prefix",
    );
    expect(store.keys.has(key)).toBe(true);
  } finally {
    log.mockRestore();
  }
});

test("legacy delete failures log context without raw errors and can retry", async () => {
  const store = storage("bucket/coding-projects/abc/old");
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const error = Object.assign(new Error("secret"), { code: "AccessDenied" });
    spyOn(store.client, "delete").mockRejectedValueOnce(error);
    await expect(cleanupSourcePage(store, "abc")).rejects.toBe(error);
    expect(log.mock.calls[0]?.[1]).toMatchObject({
      operation: "delete",
      code: "AccessDenied",
      prefix: "bucket/coding-projects/abc/",
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    expect(await cleanupSourcePage(store, "abc")).toBe(true);
  } finally {
    log.mockRestore();
  }
});
