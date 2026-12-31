import assert from "node:assert/strict";
import {
  isPublicBrowserAddress,
  validateBrowserUrl,
  assertReadOnlyBrowserNavigation,
  resolveBrowserTarget,
  assertBrowserPeer,
} from "./security";
for (const address of [
  "127.0.0.1",
  "10.1.2.3",
  "172.31.1.1",
  "192.168.1.1",
  "100.100.100.200",
  "169.254.169.254",
  "168.63.129.16",
  "192.0.2.1",
  "198.18.0.1",
  "224.0.0.1",
  "240.0.0.1",
  "::1",
  "::ffff:8.8.8.8",
  "fc00::1",
  "fe80::1",
  "2001:db8::1",
  "2002:7f00:1::",
])
  assert.equal(isPublicBrowserAddress(address), false, address);
for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"])
  assert.equal(isPublicBrowserAddress(address), true, address);
for (const url of [
  "http://127.1/",
  "http://2130706433/",
  "http://0x7f000001/",
  "http://[::ffff:127.0.0.1]/",
  "https://user:pass@example.com/",
  "http://host.internal/",
  "file:///etc/passwd",
  "https://example.com:8443/",
])
  assert.throws(() => validateBrowserUrl(url));
for (const url of [
  "https://example.com/logout",
  "https://example.com/%2563heckout",
  "https://example.com/a.zip",
  "https://example.com/?action=delete",
])
  assert.throws(() => assertReadOnlyBrowserNavigation(url));
assert.equal(
  assertReadOnlyBrowserNavigation("https://example.com/docs?page=2").href,
  "https://example.com/docs?page=2",
);
const target = await resolveBrowserTarget("https://example.com/", async () => [
  { address: "1.1.1.1", family: 4 },
]);
assert.equal(
  (
    await resolveBrowserTarget("https://example.com/", async () =>
      Array.from({ length: 24 }, (_, index) => ({ address: `104.16.${index}.34`, family: 4 })),
    )
  ).addresses.length,
  24,
);
assertBrowserPeer("1.1.1.1", target);
assert.throws(() => assertBrowserPeer("127.0.0.1", target));
assert.throws(() => assertBrowserPeer("8.8.8.8", target));
await assert.rejects(
  resolveBrowserTarget("https://example.com/", async () => [
    { address: "1.1.1.1", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ]),
);
await assert.rejects(
  resolveBrowserTarget("https://example.com/", async () => {
    throw new Error("fixture DNS failure");
  }),
);
console.log(
  "Browser URL/DNS smoke PASS with synthetic resolver/peer inputs. No network request, redirects, engine egress or TLS enforcement certified.",
);
