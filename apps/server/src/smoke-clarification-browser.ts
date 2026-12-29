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
      // Opening a conversation loads messages and runs separately; let both settle before typing.
      await Bun.sleep(1500);
    };
    debug = () => evaluate("({page: location.href, text: document.body.innerText.slice(-1300)})");

    await call("Network.setCookie", { name: "kataku_session", value: "owner", url });
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `localStorage.setItem('kataku_org', ${JSON.stringify(orgId)});`,
    });
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await call("Page.navigate", { url });
    await expect("document.querySelector('.new-chat:not(:disabled)') && !document.querySelector('.loading-data')", "dashboard");
    // The first dashboard load also replaces run data; let it finish before choosing a conversation.
    await Bun.sleep(3000);

    await startClarification("Klarifikasi UI");
    assert.equal(await evaluate("document.querySelectorAll('.kataku-clarification-option input').length"), 3);
    assert.equal(await evaluate("document.querySelector('.kataku-clarification').innerText.includes('Buka lewat browser.')"), true);
    await click(".kataku-clarification-option input[type='radio']");
    assert.equal(await evaluate("document.querySelector('.kataku-clarification-option input').checked"), true);
    await click(".kataku-clarification-actions button[type='submit']");
    await expect(
      "document.body.innerText.includes('Pilihan diterima: Web.') && !document.querySelector('.kataku-clarification')",
      "submit a selected option",
    );

    const sidebar = await evaluate("getComputedStyle(document.querySelector('#workspace-sidebar')).display");
    assert.notEqual(sidebar, "none", "left sidebar starts open");
    await click('[aria-controls="workspace-sidebar"]');
    await expect("getComputedStyle(document.querySelector('#workspace-sidebar')).display === 'none'", "close left sidebar");
    await click('[aria-controls="workspace-sidebar"]');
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
      "getComputedStyle(document.querySelector('[aria-controls=\"workspace-sidebar\"]')).display === 'none'",
      "hide desktop sidebar control on mobile",
    );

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
