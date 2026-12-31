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
  expirePendingReview?: () => Promise<void>,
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
  const browser = Bun.spawn([executable, "--headless=new", "--disable-gpu", "--no-first-run", "--disable-background-networking",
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
      await waitFor(() => evaluate(`document.querySelector('.composer textarea')?.value === ${JSON.stringify(text)} && document.querySelector('.composer button[type=submit]')?.disabled === false`), "composer accepts text and enables Send");
      await click('.composer button[type=submit]');
    };
    const select = (label: string, value: string) => evaluate(`(() => {
      const input = [...document.querySelectorAll('.ai-choice')].find(label => label.textContent.startsWith(${JSON.stringify(label)})).querySelector('select');
      input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await call("Network.setCookie", { name: "kataku_session", value: "primary-smoke", url });
    await call("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem('kataku_org', ${JSON.stringify(orgId)});` });
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await call("Page.navigate", { url });
    await expect("document.querySelector('.new-chat:not(:disabled)') && !document.querySelector('.loading-data')", "dashboard");
    await evaluate(`(() => {
      const original = window.fetch;
      window.chatPosts = [];
      window.fetch = (input, options) => {
        if (options?.method === 'POST' && /\\/(chat|chat-conversation)$/.test(String(input)))
          window.chatPosts.push({ url: String(input), body: JSON.parse(options.body) });
        return original(input, options);
      };
    })()`);
    await click(".new-chat");
    await click(".new-chat");
    await expect("document.querySelector('.empty') && !document.querySelector('.msg') && document.querySelector('.composer textarea')?.value === '' && window.chatPosts.length === 0", "repeated New Chat stays empty without sending requests");
    await send("PRD create");
    await expect("[...document.querySelectorAll('.ai-artifact')].some(card => card.innerText.includes('prd.md') && card.innerText.includes('Versi 1'))", "PRD first revision card");
    await expect("window.chatPosts.length === 2 && window.chatPosts[0].url.endsWith('/chat-conversation') && window.chatPosts[1].body.content === 'PRD create' && !!window.chatPosts[1].body.conversationId", "first prompt starts exactly one separate conversation");
    const revisionId = await evaluate(`(async () => {
      const response = await fetch('/api/artifacts?query=prd.md', { headers: { 'X-Organization-Id': ${JSON.stringify(orgId)} } });
      return (await response.json()).artifacts.find(item => item.name === 'prd.md' && item.version === 1).revisionId;
    })()`);
    onPrd(revisionId);
    await click(".ai-artifact-open");
    await expect("document.querySelector('dialog[open] pre')?.innerText === '# First PRD'", "open and read immutable PRD version");
    await call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: profile });
    await click(".artifact-dialog-actions button:first-of-type");
    await waitFor(async () => (await Bun.file(join(profile, "prd.md")).text()) === "# First PRD", "download the pinned PRD version");
    await click(".artifact-dialog-actions button:last-of-type");
    await expect("document.querySelector('.composer .ai-attachments')?.innerText.includes('Versi 1')", "attach first revision");
    await send("PRD revise");
    await expect("[...document.querySelectorAll('.ai-artifact')].some(card => card.innerText.includes('Versi 2'))", "PRD second revision card");
    await select("Mode chat", "agent");
    await select("Reasoning", "high");
    await click(".ai-artifact-open");
    await expect("document.querySelector('dialog[open] pre')?.innerText === '# First PRD'", "old version after revision");
    await click(".artifact-dialog-actions button:last-of-type");
    await send("Build PRD");
    await expect("[...document.querySelectorAll('.ai-artifact')].some(card => card.innerText.includes('index.html'))", "Agent output artifact");
    await expect("document.querySelector('.ai-choice select').value === 'agent'", "conversation remembers Agent mode");
    if (previewEnabled) {
      const previewUrl = await expect("document.querySelector('iframe[title=\"Preview proyek\"]')?.src", "Daytona preview in the project panel") as string;
      const preview = await fetch(previewUrl, { headers: { "X-Daytona-Skip-Preview-Warning": "true" } });
      assert.ok(preview.ok);
      assert.match(await preview.text(), /First PRD/);
      await click('[aria-controls="coding-project-panel"][aria-expanded="true"]');
      await expect("!document.querySelector('iframe[title=\"Preview proyek\"]')", "preview panel closes without leaving chat");
    }
    await send("Streaming answer");
    await expect("!!document.querySelector('[aria-label=\"Hentikan agent\"]') && [...document.querySelectorAll('.msg.assistant')].some(message => message.innerText.trim() === 'Bagian pertama.')", "Agent text appears before provider finishes");
    await expect("!document.querySelector('[aria-label=\"Hentikan agent\"]') && [...document.querySelectorAll('.msg.assistant')].filter(message => message.innerText.trim() === 'Bagian pertama. Bagian akhir.').length === 1", "one saved final response replaces the stream");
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
    await expect("!document.querySelector('dialog[open]') && document.querySelector('.composer .ai-attachments')?.innerText.includes('sample.py')", "keyboard selection adds a chip");
    await click('.composer .ai-attachments button[aria-label^="Lepas"]');
    await expect("!document.querySelector('.composer .ai-attachments')", "remove selected artifact");
    await click('[aria-label="Tambah lampiran"]');
    await click('.tools-menu button:first-child');
    await expect("!!document.querySelector('dialog[open]')", "open picker from attachment menu");
    await press("Escape", 27);
    await expect("!document.querySelector('dialog[open]') && document.activeElement?.matches('[aria-label=\"Tambah lampiran\"]')", "Escape restores attachment focus");
    await click('[aria-label="Tambah lampiran"]');
    await click('.tools-menu button:first-child');
    await expect("!!document.querySelector('dialog[open] input[type=file]')", "artifact upload input");
    const uploadFile = join(profile, "browser-smoke.md");
    await Bun.write(uploadFile, "# Browser upload\n");
    const doc = await call("DOM.getDocument");
    const file = await call("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "dialog[open] input[type=file]" });
    await call("DOM.setFileInputFiles", { nodeId: file.nodeId, files: [uploadFile] });
    await expect("!document.querySelector('dialog[open]') && document.querySelector('.composer .ai-attachments')?.innerText.includes('browser-smoke.md')", "upload creates a versioned attachment");
    await click('.composer .ai-attachments button[aria-label^="Lepas"]');
    if (process.env.AGENT_RUNTIME === "openai-agents") {
      await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await click(".new-chat");
      await expect("document.querySelector('.empty') && !document.querySelector('.msg') && !document.querySelector('[aria-label=\"Hentikan agent\"]') && document.querySelector('.ai-choice select')?.disabled === false && document.querySelector('.composer textarea')?.value === ''", "independent clarification conversation ready");
      await select("Mode chat", "agent");
      await expect("document.querySelector('.ai-choice select')?.value === 'agent' && document.querySelector('.composer textarea')?.placeholder.startsWith('Tulis pesan')", "Agent mode ready for clarification");
      await send("Unclear");
      await expect("document.querySelector('.agent-question')?.innerText.includes('File mana yang ingin diubah?')", "durable clarification form");
      // A reload must rebuild the form from the stored run, not transient state.
      await call("Page.reload");
      await expect("document.querySelector('.agent-question input[aria-label=\"Tulis jawaban\"]') && !document.querySelector('.agent-question fieldset').disabled", "clarification survives reload");
      const mutationBlocked = await evaluate(`(async () => {
        const r = await fetch('/api/artifacts', { headers: { 'X-Organization-Id': ${JSON.stringify(orgId)} } });
        const body = await r.json();
        if (body.artifacts.some(item => item.name === 'unexpected.py')) throw new Error('Mutation ran before clarification');
        return true;
      })()`);
      assert.equal(mutationBlocked, true);
      await evaluate("document.querySelector('.agent-question input[aria-label=\"Tulis jawaban\"]').focus()");
      await type("Browser clarification answer");
      await click(".agent-question button[type=submit]");
      await expect("!document.querySelector('.agent-question') && [...document.querySelectorAll('.msg.assistant')].some(message => message.innerText === 'Browser clarification resumed.')", "clarification resumes and finalizes");
      console.log("SDK clarification reload/resume browser scenario passed");
      await send("Browser stop");
      await expect("!!document.querySelector('[aria-label=\"Hentikan agent\"]') && document.body.innerText.includes('Stop fixture pending.')", "visible cancellable SDK run");
      await click('[aria-label="Hentikan agent"]');
      await expect("!document.querySelector('[aria-label=\"Hentikan agent\"]') && document.querySelector('.ai-choice select')?.disabled === false", "Stop returns composer to idle");
      // Wait beyond the provider completion boundary and reload to check that
      // a late response cannot overwrite the persisted stopped state.
      await Bun.sleep(5000);
      await call("Page.reload");
      await expect("!!document.querySelector('.composer textarea') && !document.querySelector('.loading-data') && document.querySelector('.ai-choice select')?.disabled === false", "stopped thread reloads");
      assert.equal(await evaluate("document.body.innerText.includes('STOP FIXTURE MUST NOT COMPLETE')"), false);
      await send("Browser reconnect");
      await expect("!!document.querySelector('[aria-label=\"Hentikan agent\"]') && document.body.innerText.includes('Reconnect fixture pending.')", "stream active before reconnect");
      await click(".new-chat");
      await expect("document.querySelector('.empty') && !document.querySelector('.msg') && !document.querySelector('[aria-label=\"Hentikan agent\"]')", "new draft detaches from active stream");
      const beforeReload = await evaluate("performance.timeOrigin");
      await call("Page.reload");
      const previous = "[...document.querySelectorAll('.conv-item')].find(item => item.innerText.includes('Unclear'))";
      await expect(`performance.timeOrigin !== ${beforeReload} && document.querySelector('.empty') && !document.querySelector('.msg') && !!${previous}`, "reload keeps draft and old thread separate");
      await evaluate(`${previous}.click()`);
      await expect("!document.querySelector('[aria-label=\"Hentikan agent\"]') && [...document.querySelectorAll('.msg.assistant')].filter(message => message.innerText.trim() === 'Reconnect fixture completed.').length === 1", "reconnect restores exactly one persisted final answer");
      console.log("SDK Stop and reconnect browser scenarios passed");
    }
    if (process.env.ARTIFACT_SMOKE_MEMORY_REPOSITORY === "1") {
      await click('[aria-label="Pilih agent Browser approval"]');
      await expect("document.querySelector('.composer textarea')?.placeholder.includes('Browser approval') && document.querySelector('.ai-choice select')?.disabled === false", "approval fixture agent");
      await expect("document.body.innerText.includes('Mau Browser approval kerjakan apa?') && [...document.querySelectorAll('.ai-choice option')].some(option => option.value === 'high')", "approval agent thread and model options loaded");
      await select("Mode chat", "agent");
      await select("Reasoning", "high");
      await expect("document.querySelector('.ai-choice select')?.value === 'agent' && [...document.querySelectorAll('.ai-choice')].find(label => label.textContent.startsWith('Reasoning'))?.querySelector('select')?.value === 'high'", "approval Agent mode and reasoning ready");
      await send("Repository first");
      await expect("[...document.querySelectorAll('button')].some(button => button.innerText.trim() === 'Setujui dan jalankan' && !button.disabled)", "pending approval controls");
      await expect("document.body.innerText.includes('fixture.ts') && document.body.innerText.includes('remove.txt')", "proposal file diff visible");
      assert.equal(await evaluate("!!document.querySelector('.ai-artifact')"), false, "No source artifact before approval");
      await evaluate("[...document.querySelectorAll('button')].find(button => button.innerText.trim() === 'Setujui dan jalankan' && !button.disabled).click()");
      await expect("[...document.querySelectorAll('.ai-artifact')].some(card => card.innerText.includes('fixture.ts')) && document.body.innerText.includes('Repository updated')", "approved patch published and run resumed");
      console.log("SDK repository approval buttons/diff browser scenario passed (memory workspace)");
      await expect("!document.querySelector('[aria-label=\"Hentikan agent\"]') && document.querySelector('.ai-choice select')?.disabled === false", "approved run has settled before rejection scenario");
      await send("Repository reject");
      await expect("[...document.querySelectorAll('.ai-confirmation')].some(card => card.innerText.includes('rejected.ts') && [...card.querySelectorAll('button')].some(button => button.innerText.trim() === 'Tolak' && !button.disabled))", "rejectable patch and controls visible");
      await evaluate("[...document.querySelectorAll('.ai-confirmation')].filter(card => card.innerText.includes('rejected.ts')).flatMap(card => [...card.querySelectorAll('button')]).find(button => button.innerText.trim() === 'Tolak' && !button.disabled).click()");
      await expect("[...document.querySelectorAll('.ai-confirmation.is-rejected')].some(card => card.innerText.includes('rejected.ts') && !card.querySelector('.ai-actions'))", "rejection removes decision controls");
      assert.equal(await evaluate("[...document.querySelectorAll('.ai-artifact')].some(card => card.innerText.includes('rejected.ts'))"), false, "Rejected patch must not publish an artifact");
      await call("Page.reload");
      await expect("!!document.querySelector('.composer textarea') && !document.querySelector('.loading-data')", "application ready after rejection reload");
      await click('[aria-label="Pilih agent Browser approval"]');
      await expect("[...document.querySelectorAll('.ai-confirmation.is-rejected')].some(card => card.innerText.includes('rejected.ts') && !card.querySelector('.ai-actions'))", "rejection survives reload without executable controls");
      assert.equal(await evaluate("[...document.querySelectorAll('.ai-artifact')].some(card => card.innerText.includes('rejected.ts'))"), false);
      console.log("Repository rejection browser scenario passed (memory workspace)");
      assert.ok(expirePendingReview, "Expiry fixture callback required");
      await expect("!document.querySelector('[aria-label=\"Hentikan agent\"]') && document.querySelector('.ai-choice select')?.disabled === false", "rejected run settled");
      await select("Reasoning", "high");
      await expect("[...document.querySelectorAll('.ai-choice')].find(label => label.textContent.startsWith('Reasoning'))?.querySelector('select')?.value === 'high'", "reasoning restored after reload");
      await send("Repository expire");
      await expect("[...document.querySelectorAll('.ai-confirmation.is-pending')].some(card => card.innerText.includes('expired.ts') && !!card.querySelector('.ai-actions'))", "expiry proposal is initially pending");
      await expirePendingReview();
      await call("Page.reload");
      await expect("!!document.querySelector('.composer textarea') && !document.querySelector('.loading-data')", "application ready for expired review");
      await click('[aria-label="Pilih agent Browser approval"]');
      await expect("[...document.querySelectorAll('.ai-confirmation.is-expired')].some(card => card.innerText.includes('expired.ts') && !card.querySelector('.ai-actions'))", "expired review cannot be decided after reload");
      assert.equal(await evaluate("[...document.querySelectorAll('.ai-artifact')].some(card => card.innerText.includes('expired.ts'))"), false, "Expired proposal must not publish an artifact");
      console.log("Repository expired approval browser scenario passed (memory workspace)");
    }
    if (liveModel) {
      await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await click('[aria-label="Pilih agent Live model smoke"]');
      await expect("document.querySelector('.composer textarea')?.placeholder.includes('Live model smoke')", "configured model is selected");
      await send("Simpan dokumen Markdown bernama live-smoke.md. Gunakan tool save_document. Isi dokumen persis # Smoke test dashboard. Setelah tersimpan, jawab bahwa dokumen siap.");
      await expect("[...document.querySelectorAll('.artifact-cards button')].some(button => button.innerText.includes('live-smoke.md'))", "document generated by the configured provider");
      await expect("!document.querySelector('.ai-choice select').disabled", "previous live Plan request is complete");
      await select("Mode chat", "agent");
      await expect("document.querySelector('.ai-choice select').value === 'agent'", "Agent selected for live provider");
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
