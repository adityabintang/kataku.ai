import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

type DevTools = (method: string, params?: Record<string, unknown>) => Promise<any>;

async function waitFor<T>(check: () => Promise<T>, description: string): Promise<NonNullable<T>> {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await check().catch(() => undefined);
    if (value) return value as NonNullable<T>;
    await Bun.sleep(150);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function connectDevTools(path: string): Promise<{ call: DevTools; close: () => void }> {
  const socket = new WebSocket(path);
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Browser DevTools connection timed out")), 5000);
    socket.addEventListener("open", () => { clearTimeout(timeout); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("Browser DevTools connection failed")); }, { once: true });
  });
  let id = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  socket.addEventListener("message", (event) => {
    const body = JSON.parse(String(event.data));
    const request = pending.get(body.id);
    if (!request) return;
    pending.delete(body.id);
    if (body.error) request.reject(new Error(body.error.message));
    else request.resolve(body.result);
  });
  return {
    call: (method, params) => new Promise((resolve, reject) => {
      const requestId = ++id;
      const timeout = setTimeout(() => { pending.delete(requestId); reject(new Error(`Browser command timed out: ${method}`)); }, 5000);
      pending.set(requestId, { resolve: (value) => { clearTimeout(timeout); resolve(value); }, reject: (error) => { clearTimeout(timeout); reject(error); } });
      socket.send(JSON.stringify({ id, method, params }));
    }),
    close: () => socket.close(),
  };
}

export async function smokeArtifactBrowser(
  executable: string,
  route: (request: Request) => Response | Promise<Response>,
  orgId: string,
  onPrd: (revisionId: string) => void,
  liveModel: boolean,
  previewEnabled: boolean,
) {
  const dist = resolve(import.meta.dir, "../../web/dist");
  assert.ok(await Bun.file(join(dist, "index.html")).exists(), "Build apps/web before the browser smoke");
  const profile = await mkdtemp(join(tmpdir(), "kataku-artifact-browser-"));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 255,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.startsWith("/api/")) return route(request);
      if (/^\/assets\/[\w.-]+$/.test(path)) return new Response(Bun.file(join(dist, path.slice(1))));
      return new Response(Bun.file(join(dist, "index.html")));
    },
  });
  const browser = Bun.spawn([executable, "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--disable-background-networking",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  let session: Awaited<ReturnType<typeof connectDevTools>> | undefined;
  let debug: (() => Promise<unknown>) | undefined;
  try {
    const port = await waitFor(async () => Number((await Bun.file(join(profile, "DevToolsActivePort")).text()).split("\n")[0]), "browser debugging port");
    const page = await waitFor(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
      const list = await response.json() as { type: string; webSocketDebuggerUrl: string }[];
      return list.find((item) => item.type === "page");
    }, "browser page");
    session = await connectDevTools(page.webSocketDebuggerUrl);
    const { call } = session;
    const url = `http://127.0.0.1:${server.port}`;
    const evaluate = async (expression: string) => {
      const out = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
      return out.result.value;
    };
    debug = () => evaluate("({page: location.href, text: document.body.innerText.slice(-1100)})");
    const expect = (expression: string, description: string) => waitFor(() => evaluate(expression), description);
    const click = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const press = async (key: string, code: number) => {
      await call("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code });
      await call("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
    };
    const type = (text: string) => call("Input.insertText", { text });
    const send = async (text: string) => {
      await evaluate("document.querySelector('textarea[aria-label=\"Pesan untuk agent\"]').focus()");
      await type(text);
      await press("Enter", 13);
    };
    const select = (label: string, value: string) => evaluate(`(() => {
      const input = [...document.querySelectorAll('.composer-choice')].find(label => label.textContent.startsWith(${JSON.stringify(label)})).querySelector('select');
      input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await call("Network.setCookie", { name: "kataku_session", value: "primary-smoke", url });
    await call("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem('kataku_org', ${JSON.stringify(orgId)});` });
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await call("Page.navigate", { url });
    await expect("document.querySelector('.new-chat:not(:disabled)') && !document.querySelector('.loading-data')", "dashboard");
    await click(".new-chat");
    await expect("document.body.innerText.includes('Percakapan baru dimulai') && document.querySelector('.composer-choice select').value === 'plan'", "new Plan conversation");
    await send("PRD create");
    await expect("[...document.querySelectorAll('.artifact-cards button')].some(button => button.innerText.includes('prd.md') && button.innerText.includes('Versi 1'))", "PRD first revision card");
    const revisionId = await evaluate(`(async () => {
      const response = await fetch('/api/artifacts?query=prd.md', { headers: { 'X-Organization-Id': ${JSON.stringify(orgId)} } });
      return (await response.json()).artifacts.find(item => item.name === 'prd.md' && item.version === 1).revisionId;
    })()`);
    onPrd(revisionId);
    await click(".artifact-cards button");
    await expect("document.querySelector('dialog[open] pre')?.innerText === '# First PRD'", "open and read immutable PRD version");
    await call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: profile });
    await click(".artifact-dialog-actions button:first-of-type");
    await waitFor(async () => (await Bun.file(join(profile, "prd.md")).text()) === "# First PRD", "download the pinned PRD version");
    await click(".artifact-dialog-actions button:last-of-type");
    await expect("document.querySelector('.attach-list')?.innerText.includes('Versi 1')", "attach first revision");
    await send("PRD revise");
    await expect("[...document.querySelectorAll('.artifact-cards button')].some(button => button.innerText.includes('Versi 2'))", "PRD second revision card");
    await select("Mode chat", "agent");
    await select("Reasoning", "high");
    await click(".artifact-cards button");
    await expect("document.querySelector('dialog[open] pre')?.innerText === '# First PRD'", "old version after revision");
    await click(".artifact-dialog-actions button:last-of-type");
    await send("Build PRD");
    await expect("[...document.querySelectorAll('.artifact-cards button')].some(button => button.innerText.includes('index.html'))", "Agent output artifact");
    await expect("document.querySelector('.composer-choice select').value === 'agent'", "conversation remembers Agent mode");
    if (previewEnabled) {
      const previewUrl = await expect("document.querySelector('iframe[title=\"Preview proyek\"]')?.src", "Daytona preview in the project panel") as string;
      const preview = await fetch(previewUrl, { headers: { "X-Daytona-Skip-Preview-Warning": "true" } });
      assert.ok(preview.ok);
      assert.match(await preview.text(), /First PRD/);
      await click("#coding-project-panel .coding-project-toolbar button:first-of-type");
    }
    await send("Streaming answer");
    await expect("document.querySelector('.msg-row[aria-busy=true] .msg')?.innerText === 'Bagian pertama.'", "Agent text appears before provider finishes");
    await expect("!document.querySelector('.msg-row[aria-busy=true]') && [...document.querySelectorAll('.msg.assistant')].filter(message => message.innerText === 'Bagian pertama. Bagian akhir.').length === 1", "one saved final response replaces the stream");
    await call("Emulation.setDeviceMetricsOverride", { width: 360, height: 700, deviceScaleFactor: 1, mobile: true });
    await evaluate("document.querySelector('.composer textarea').focus()");
    await type("@");
    await expect("document.activeElement?.matches('.artifact-search input')", "mention opens and focuses search");
    const size = await evaluate(`(() => {
      const rect = document.querySelector('dialog[open]').getBoundingClientRect();
      return { left: rect.left, right: rect.right, viewport: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth };
    })()`);
    assert.ok(size.left >= 0 && size.right <= size.viewport && size.overflow <= size.viewport, JSON.stringify(size));
    await click('.artifact-filters button:last-child');
    await expect("document.querySelector('.artifact-results')?.innerText.includes('index.html') && !document.querySelector('.artifact-results')?.innerText.includes('prd.md')", "artifact code filter");
    await evaluate("document.querySelector('.artifact-search input').focus()");
    await type("sample.py");
    await expect("document.querySelectorAll('.artifact-results button').length === 1 && document.querySelector('.artifact-results button strong').textContent === 'sample.py'", "artifact search on mobile across conversations");
    await press("ArrowDown", 40);
    await expect("document.activeElement?.matches('.artifact-results button')", "arrow keys move to search result");
    await press("Enter", 13);
    await expect("!document.querySelector('dialog[open]') && document.querySelector('.attach-list')?.innerText.includes('sample.py')", "keyboard selection adds a chip");
    await click('.attach-remove');
    await expect("!document.querySelector('.attach-list')", "remove selected artifact");
    await click('.composer-plus');
    await click('.tools-menu button:first-child');
    await expect("!!document.querySelector('dialog[open]')", "open picker from attachment menu");
    await press("Escape", 27);
    await expect("!document.querySelector('dialog[open]') && document.activeElement?.matches('.composer-plus')", "Escape restores attachment focus");
    await click('.composer-plus');
    await click('.tools-menu button:first-child');
    await expect("!!document.querySelector('dialog[open] input[type=file]')", "artifact upload input");
    const uploadFile = join(profile, "browser-smoke.md");
    await Bun.write(uploadFile, "# Browser upload\n");
    const doc = await call("DOM.getDocument");
    const file = await call("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "dialog[open] input[type=file]" });
    await call("DOM.setFileInputFiles", { nodeId: file.nodeId, files: [uploadFile] });
    await expect("!document.querySelector('dialog[open]') && document.querySelector('.attach-list')?.innerText.includes('browser-smoke.md')", "upload creates a versioned attachment");
    await click('.attach-remove');
    if (liveModel) {
      await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await click('[aria-label="Pilih agent Live model smoke"]');
      await expect("document.querySelector('.composer textarea')?.placeholder.includes('Live model smoke')", "configured model is selected");
      await send("Simpan dokumen Markdown bernama live-smoke.md. Gunakan tool save_document. Isi dokumen persis # Smoke test dashboard. Setelah tersimpan, jawab bahwa dokumen siap.");
      await expect("[...document.querySelectorAll('.artifact-cards button')].some(button => button.innerText.includes('live-smoke.md'))", "document generated by the configured provider");
      await expect("!document.querySelector('.composer-choice select').disabled", "previous live Plan request is complete");
      await select("Mode chat", "agent");
      await expect("document.querySelector('.composer-choice select').value === 'agent'", "Agent selected for live provider");
      await send("Buat satu file teks bernama live-agent-smoke.txt dengan isi Agent smoke test. Gunakan tool save_output_file lalu jawab singkat bahwa file siap.");
      await expect("[...document.querySelectorAll('.artifact-cards button')].some(button => button.innerText.includes('live-agent-smoke.txt'))", "configured provider can call a tool while streaming in Agent mode");
      console.log("Configured provider dashboard smoke passed");
    }
    console.log("Artifact dashboard smoke passed at desktop and 360 px");
  } catch (error) {
    if (debug) console.error(await debug().catch(() => undefined));
    throw error;
  } finally {
    session?.close();
    browser.kill();
    server.stop(true);
    await Promise.race([browser.exited, Bun.sleep(3000)]);
    if (dirname(resolve(profile)) === resolve(tmpdir()) && basename(profile).startsWith("kataku-artifact-browser-")) {
      await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }).catch(() => undefined);
    }
  }
}
