import assert from "node:assert/strict";
import { loadBrowserConfig } from "./config";
import { sanitizeBrowserUrl } from "./types";
assert.deepEqual(loadBrowserConfig({}), { enabled: false });
assert.deepEqual(loadBrowserConfig({ BROWSER_ENABLED: "false", BROWSER_ENGINE: "invalid" }), {
  enabled: false,
});
const active = loadBrowserConfig({ BROWSER_ENABLED: "true" });
assert.equal(active.enabled, true);
if (active.enabled) {
  assert.equal(active.fallbackEnabled, false);
  assert.equal(active.navigationTimeoutMs, 30000);
  assert.equal(active.screenshotMaxPerRun, 10);
}
assert.throws(() => loadBrowserConfig({ BROWSER_ENABLED: "yes" }));
assert.throws(() => loadBrowserConfig({ BROWSER_ENABLED: "true", BROWSER_MAX_TABS: "4" }));
assert.throws(() => loadBrowserConfig({ BROWSER_ENABLED: "true", BROWSER_ENGINE: "chromium" }));
assert.equal(
  sanitizeBrowserUrl("https://example.com/path?token=secret#fragment"),
  "https://example.com/path",
);
assert.equal(
  sanitizeBrowserUrl("https://example.com/path?page=2&token=secret#fragment"),
  "https://example.com/path?page=2",
);
assert.throws(() => sanitizeBrowserUrl("https://user:secret@example.com"));
console.log("Browser config smoke PASS (local assertions, no providers/network)");
