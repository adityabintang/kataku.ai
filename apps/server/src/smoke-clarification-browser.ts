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

async function connectDevTools(path: string) {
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
    call: (method: string, params?: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
      const requestId = ++id;
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Browser command timed out: ${method}`));
      }, 5000);
      pending.set(requestId, {
        resolve: (value) => { clearTimeout(timeout); resolve(value); },
        reject: (error) => { clearTimeout(timeout); reject(error); },
      });
      socket.send(JSON.stringify({ id: requestId, method, params }));
    }),
    close: () => socket.close(),
  };
}

export async function smokeClarificationBrowser(
  executable: string,
  route: (request: Request) => Response | Promise<Response>,
  orgId: string,
) {
  const dist = resolve(import.meta.dir, "../../web/dist");
  assert.ok(await Bun.file(join(dist, "index.html")).exists(), "Build apps/web before the browser smoke");
  const profile = await mkdtemp(join(tmpdir(), "kataku-clarification-browser-"));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 255,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.startsWith("/api/")) {
        return route(request);
      }
      if (/^\/assets\/[\w.-]+$/.test(path)) return new Response(Bun.file(join(dist, path.slice(1))));
      return new Response(Bun.file(join(dist, "index.html")));
    },
  });
  const browser = Bun.spawn([
    executable,
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--no-first-run",
    "--disable-background-networking",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdout: "ignore", stderr: "ignore" });
  let session: Awaited<ReturnType<typeof connectDevTools>> | undefined;
  let debug: (() => Promise<unknown>) | undefined;
  try {
    const port = await waitFor(
      async () => Number((await Bun.file(join(profile, "DevToolsActivePort")).text()).split("\n")[0]),
      "browser debugging port",
    );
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
    const expect = (expression: string, description: string) => waitFor(() => evaluate(expression), description);
    const click = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const press = async (key: string, code: number) => {
      await call("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r" } : {}) });
      await call("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
    };
    const type = (text: string) => call("Input.insertText", { text });
    const startClarification = async (prompt: string) => {
      await expect(
        `[...document.querySelectorAll('button.conv-item')].some((item) => item.querySelector('.conv-title')?.textContent.trim() === ${JSON.stringify(prompt)})`,
        `conversation ${prompt}`,
      );
      await evaluate(`(() => {
        const item = [...document.querySelectorAll('button.conv-item')]
          .find((button) => button.querySelector('.conv-title')?.textContent.trim() === ${JSON.stringify(prompt)});
        if (!item) throw new Error('Conversation not found');
        item.click();
      })()`);
      await expect(
        "document.querySelector('.kataku-clarification')?.innerText.includes('Platform apa yang digunakan?')",
        "clarification card",
      );
    };
    debug = () => evaluate("({page: location.href, text: document.body.innerText.slice(-1300)})");
    await call("Network.setCookie", { name: "kataku_session", value: "owner", url });
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `localStorage.setItem('kataku_org', ${JSON.stringify(orgId)});`,
    });
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await call("Page.navigate", { url });
    await expect("document.querySelector('.new-chat:not(:disabled)') && !document.querySelector('.loading-data')", "dashboard");

    await startClarification("Klarifikasi UI");
    assert.equal(await evaluate("document.querySelectorAll('.kataku-clarification-option input').length"), 3);
    assert.equal(await evaluate("document.querySelector('.kataku-clarification').innerText.includes('Buka lewat browser.')"), true);
    await click(".kataku-clarification-option input[type='radio']");
    await expect("document.querySelector('.kataku-clarification-option input').checked", "select a radio answer");
    await click(".kataku-clarification-background-toggle input");
    await expect(
      "!!document.querySelector('.kataku-clarification-background-status')",
      "move a waiting question to the background",
    );
    await startClarification("Klarifikasi UI custom");
    await startClarification("Klarifikasi UI");
    await expect(
      "!!document.querySelector('.kataku-clarification-background-status')",
      "restore background waiting after changing conversations",
    );
    await click(".kataku-clarification-background-toggle input");
    await expect(
      "!document.querySelector('.kataku-clarification-background-status')",
      "return to the answer form",
    );
    await expect(
      "document.querySelector('.kataku-clarification-option input').checked",
      "restore the selected answer",
    );
    await click(".kataku-clarification-actions button[type='submit']");
    await expect(
      "document.body.innerText.includes('Pilihan diterima: Web.') && !document.querySelector('.kataku-clarification')",
      "submit a selected option",
    );

    const sidebar = await evaluate("getComputedStyle(document.querySelector('#workspace-sidebar')).display");
    assert.notEqual(sidebar, "none", "left sidebar starts open");
    await click(".workspace-collapse");
    await expect("getComputedStyle(document.querySelector('#workspace-sidebar')).display === 'none'", "close left sidebar");
    assert.equal(await evaluate("!!document.querySelector('.rail-sidebar-toggle')"), true);
    await click(".rail-sidebar-toggle");
    await expect("getComputedStyle(document.querySelector('#workspace-sidebar')).display !== 'none'", "reopen left sidebar");

    await startClarification("Klarifikasi UI custom");
    await evaluate("document.querySelector('.kataku-clarification-input').focus()");
    await type("Situs web untuk bisnis");
    await press("Enter", 13);
    await expect(
      "document.body.innerText.includes('Pilihan diterima: Situs web untuk bisnis.') && !document.querySelector('.kataku-clarification')",
      "submit a custom answer with the keyboard",
    );

    await startClarification("Lewati");
    await call("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
    const mobile = await evaluate(`({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
      card: document.querySelector('.kataku-clarification').getBoundingClientRect().right,
    })`);
    assert.ok(mobile.content <= mobile.viewport && mobile.card <= mobile.viewport, JSON.stringify(mobile));
    await click(".kataku-clarification-skip");
    await expect(
      "document.querySelector('.kataku-clarification-result')?.innerText.includes('Dilewati')",
      "skip a clarification on mobile",
    );
    await expect(
      "getComputedStyle(document.querySelector('.rail')).display === 'none' && getComputedStyle(document.querySelector('.sidebar')).display === 'none'",
      "use mobile navigation instead of desktop sidebar controls",
    );

    await call("Emulation.setDeviceMetricsOverride", { width: 1024, height: 800, deviceScaleFactor: 1, mobile: false });
    await evaluate("window.dispatchEvent(new Event('resize')); true");
    await expect(
      "[...document.querySelectorAll('button.conv-item .conv-title')].some((item) => item.textContent.trim() === 'Proyek resize')",
      "project conversation",
    );
    await evaluate(`(() => {
      [...document.querySelectorAll('button.conv-item')].find((button) =>
        button.querySelector('.conv-title')?.textContent.trim() === 'Proyek resize'
      )?.click();
    })()`);
    await expect(
      "[...document.querySelectorAll('.chat-actions button')].some((button) => button.textContent.trim() === 'Proyek')",
      "open the project panel",
    );
    await click(".chat-actions button:not(.icon-button)");
    await expect("!!document.querySelector('#coding-project-panel')", "project panel");
    await expect("!!document.querySelector('.panel-resize-handle.is-right')", "right resize handle");

    await evaluate("document.querySelector('.kataku-project-search input').focus(); true");
    await type("script.js");
    await expect(
      "!!document.querySelector('[data-tree-path=\"src\"]') && !!document.querySelector('[data-tree-path=\"src/script.js\"]') && !document.querySelector('[data-tree-path=\"README.md\"]')",
      "filter the nested project file tree",
    );
    await click('[data-tree-path="src/script.js"]');
    await expect(
      "document.querySelector('.kataku-project-source-head p')?.textContent.trim() === 'src/script.js'",
      "open a file from search results",
    );
    await evaluate("document.querySelector('.kataku-project-search input').focus(); document.querySelector('.kataku-project-search input').select(); true");
    await type("no-such-file");
    await expect(
      "document.querySelector('.kataku-project-search-empty')?.textContent.includes('Tidak ada file')",
      "show an empty file-search state",
    );
    await evaluate("document.querySelector('.kataku-project-search input').focus(); document.querySelector('.kataku-project-search input').select(); true");
    await press("Backspace", 8);
    await expect("!!document.querySelector('[data-tree-path=\"README.md\"]')", "restore files after clearing search");
    await evaluate("document.querySelector('.kataku-project-search input').blur(); true");

    await click('button[aria-label="Layar penuh"]');
    await expect(
      "!!document.fullscreenElement || document.querySelector('.kataku-project-panel.is-fallback-fullscreen') !== null",
      "enter fullscreen file view",
    );
    const fullscreenLayout = await evaluate(`(() => {
      const tree = document.querySelector('.kataku-project-tree').getBoundingClientRect();
      const source = document.querySelector('.kataku-project-source').getBoundingClientRect();
      return { treeRight: tree.right, sourceLeft: source.left, treeHeight: tree.height, sourceHeight: source.height };
    })()`);
    assert.ok(fullscreenLayout.treeRight <= fullscreenLayout.sourceLeft + 1, JSON.stringify(fullscreenLayout));
    assert.ok(fullscreenLayout.treeHeight > 500 && fullscreenLayout.sourceHeight > 500, JSON.stringify(fullscreenLayout));
    await click('button[aria-label="Keluar dari layar penuh"]');
    await expect(
      "!document.fullscreenElement && !document.querySelector('.kataku-project-panel.is-fallback-fullscreen')",
      "exit fullscreen file view",
    );

    const panelWidths = async () => await evaluate(`(() => {
      const panel = document.querySelector('#coding-project-panel');
      const chat = document.querySelector('.chat');
      const handle = document.querySelector('.panel-resize-handle.is-right');
      return {
        panel: panel ? Math.round(panel.getBoundingClientRect().width) : 0,
        chat: chat ? Math.round(chat.getBoundingClientRect().width) : 0,
        max: handle ? Number(handle.getAttribute('aria-valuemax')) : 0,
        viewport: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth,
        handleDisplay: handle ? getComputedStyle(handle).display : "missing",
      };
    })()`);

    await evaluate("document.querySelector('.panel-resize-handle.is-right').focus(); true");
    await press("Home", 36);
    const splitter = await evaluate(`(() => {
      const rect = document.querySelector('.panel-resize-handle.is-right').getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + Math.min(rect.height / 2, 240) };
    })()`);
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: splitter.x, y: splitter.y });
    await call("Input.dispatchMouseEvent", { type: "mousePressed", x: splitter.x, y: splitter.y, button: "left", clickCount: 1 });
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: splitter.x - 40, y: splitter.y, button: "left", buttons: 1 });
    await call("Input.dispatchMouseEvent", { type: "mouseReleased", x: splitter.x - 40, y: splitter.y, button: "left" });
    await expect(
      "Number(document.querySelector('.panel-resize-handle.is-right').getAttribute('aria-valuenow')) > 320",
      "drag the resize handle",
    );
    await evaluate("document.querySelector('.panel-resize-handle.is-right').focus(); true");
    await press("End", 35);
    await expect(
      "Number(document.querySelector('.panel-resize-handle.is-right').getAttribute('aria-valuenow')) === Number(document.querySelector('.panel-resize-handle.is-right').getAttribute('aria-valuemax'))",
      "expand project panel to the available width at 1024px",
    );
    let widths = await panelWidths();
    assert.ok(widths.panel + 8 <= widths.max + 1, JSON.stringify(widths));
    assert.ok(widths.chat >= 250 && widths.content <= widths.viewport, JSON.stringify(widths));

    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await evaluate("window.dispatchEvent(new Event('resize')); true");
    await evaluate("document.querySelector('.panel-resize-handle.is-right').focus(); true");
    await press("End", 35);
    await expect(
      "Number(document.querySelector('.panel-resize-handle.is-right').getAttribute('aria-valuenow')) === Number(document.querySelector('.panel-resize-handle.is-right').getAttribute('aria-valuemax'))",
      "expand project panel to all remaining desktop space",
    );
    widths = await panelWidths();
    assert.ok(widths.max > widths.viewport * 0.4, JSON.stringify(widths));
    assert.ok(widths.panel + 8 <= widths.max + 1, JSON.stringify(widths));
    assert.ok(widths.chat >= 250 && widths.content <= widths.viewport, JSON.stringify(widths));

    await call("Emulation.setDeviceMetricsOverride", { width: 900, height: 800, deviceScaleFactor: 1, mobile: false });
    await evaluate("window.dispatchEvent(new Event('resize')); true");
    await expect(
      "getComputedStyle(document.querySelector('.chat')).display === 'none' && getComputedStyle(document.querySelector('.panel-resize-handle.is-right')).display === 'none'",
      "project-focused layout at 900px",
    );
    widths = await panelWidths();
    assert.ok(widths.content <= widths.viewport && widths.panel > 560, JSON.stringify(widths));

    console.log("Clarification browser smoke passed on desktop and 360 px");
  } catch (error) {
    if (debug) console.error(await debug().catch(() => undefined));
    throw error;
  } finally {
    session?.close();
    browser.kill();
    server.stop(true);
    await Promise.race([browser.exited, Bun.sleep(3000)]);
    if (dirname(resolve(profile)) === resolve(tmpdir()) && basename(profile).startsWith("kataku-clarification-browser-")) {
      await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }).catch(() => undefined);
    }
  }
}
