import { expect, test } from "bun:test";
import { SdkToolProgress } from "./progress";
test("page-two screenshot breaks a dry streak once, even on replay", () => {
  const progress = new SdkToolProgress([]);
  const record = (action: string, output: string) =>
    progress.record([{ id: "a", name: "computer_use", arguments: { action } }], new Map([["a", output]]));
  const page = "Halaman: Quotes\nURL: https://quotes.toscrape.com/js/page/2/";
  record("click", page);
  record("scroll", page);
  record("screenshot", "computer_use gagal [invalid_input]");
  const shot = (id: string) => "Screenshot tersimpan: " + JSON.stringify({ id, pageUrl: page.split("URL: ")[1] });
  record("screenshot", shot("first"));
  expect(progress.researchStalled(1)).toBe(false);
  record("screenshot", shot("again"));
  expect(progress.researchStalled(1)).toBe(true);
});
test("new browser content on the same URL counts as research progress while changing refs alone does not", () => {
  const progress = new SdkToolProgress([]),
    calls = [{ id: "browser", name: "computer_use", arguments: { action: "scroll" } }];
  const result = (hash: string, ref: string) =>
    `Halaman: Example\nURL: https://example.com/\nContent-Hash: ${hash.repeat(64)}\nNavigasi: ${ref}`;
  progress.record(calls, new Map([["browser", result("a", "first")]]));
  progress.record(calls, new Map([["browser", result("b", "second")]]));
  expect(progress.researchStalled(1)).toBe(false);
  progress.record(calls, new Map([["browser", result("b", "fresh-ref")]]));
  expect(progress.researchStalled(1)).toBe(true);
});
