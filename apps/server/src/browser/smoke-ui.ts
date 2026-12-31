// Developer-invoked visual smoke of the actual chat run components with a real,
// retained local pilot screenshot. Uses Vite development transforms, not a mock API.
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { Hono } from "hono";
import { sql } from "../db";
import { sha256 } from "../crypto";
import { requireAuth, requireOrg } from "../auth";
import { browserRoutes } from "./routes";

const runId = process.argv[2];
assert.match(runId ?? "", /^[a-f0-9-]{36}$/i);
assert.ok(
  process.env.DATABASE_URL &&
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname),
);
const [run] = await sql`SELECT r.* FROM coding_runs r JOIN organizations o ON o.id=r.organization_id
  WHERE r.id=${runId!} AND o.name='SDK Pilot'`;
assert.ok(run, "Only a dedicated local pilot run is accepted.");
const [shot] = await sql`SELECT id FROM browser_screenshots WHERE run_id=${run.id}`;
assert.ok(shot, "Real persisted screenshot required.");
const token = crypto.randomUUID(),
  profile = await mkdtemp(join(tmpdir(), "kataku-browser-ui-"));
const htmlPath = resolve(import.meta.dir, "../../../web/browser-uat.html");
assert.equal(await Bun.file(htmlPath).exists(), false, "Do not overwrite an existing harness.");
let vite: ReturnType<typeof Bun.spawn> | undefined,
  browser: ReturnType<typeof Bun.spawn> | undefined,
  server: ReturnType<typeof Bun.serve> | undefined,
  socket: WebSocket | undefined;
let debugPage: (() => Promise<unknown>) | undefined;
async function wait<T>(read: () => Promise<T>, description: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 450; i++) {
    const result = await read().catch(() => undefined);
    if (result) return result as NonNullable<T>;
    await Bun.sleep(100);
  }
  throw new Error("Timed out: " + description);
}
try {
  await sql`INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(${run.user_id},${sha256(token)},clock_timestamp()+interval '10 minutes')`;
  const routes = new Hono();
  routes.use("/api/browser-uat/*", requireAuth, requireOrg);
  routes.get("/api/browser-uat/run", (c) =>
    c.get("orgId") === run.organization_id && c.get("user").id === run.user_id
      ? c.json({ id: run.id, status: run.status, events: run.events })
      : c.json({ error: "Forbidden" }, 403),
  );
  routes.route("/", browserRoutes);
  await Bun.write(
    htmlPath,
    `<!doctype html><html lang="id"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Browser chat UAT</title><div id="root"></div><script type="module">
import React,{useEffect,useState} from 'react';import{createRoot}from'react-dom/client';import{RunActivity,RunResults}from'/src/chat/run.tsx';import{buildRunView}from'/src/chat/run-view.ts';import{api}from'/src/api.ts';import'/src/styles.css';import'/src/chat/chat.css';
function App(){const[r,setRun]=useState();useEffect(()=>{api('/api/browser-uat/run').then(setRun)},[]);if(!r)return React.createElement('p',null,'Memuat…');const view=buildRunView(r,[]);return React.createElement('main',{style:{maxWidth:900,margin:'auto',padding:16}},React.createElement(RunActivity,{run:r,view,busy:false}),React.createElement(RunResults,{run:r,view,agentName:'SDK Pilot Agent'}));}createRoot(document.getElementById('root')).render(React.createElement(App));</script></html>`,
  );
  vite = Bun.spawn(
    [
      process.execPath,
      resolve(import.meta.dir, "../../../web/node_modules/vite/bin/vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      "5173",
      "--strictPort",
    ],
    { cwd: resolve(import.meta.dir, "../../../web"), stdout: "ignore", stderr: "pipe" },
  );
  await wait(async () => {
    const r = await fetch("http://127.0.0.1:5173/browser-uat.html");
    return r.ok;
  }, "Vite");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      if (new URL(request.url).pathname.startsWith("/api/")) return routes.fetch(request);
      const response = await fetch(
        new URL(
          new URL(request.url).pathname + new URL(request.url).search,
          "http://127.0.0.1:5173",
        ),
      );
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      return new Response(response.body, { status: response.status, headers });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const probe = await fetch(origin + "/browser-uat.html", { signal: AbortSignal.timeout(10000) });
  console.log(
    JSON.stringify({
      phase: "ui-server",
      status: probe.status,
      htmlBytes: (await probe.text()).length,
    }),
  );
  const executable =
    process.env.ARTIFACT_SMOKE_BROWSER ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  browser = Bun.spawn(
    [
      executable,
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--disable-background-networking",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  const port = await wait(
    async () => Number((await Bun.file(join(profile, "DevToolsActivePort")).text()).split("\n")[0]),
    "Edge port",
  );
  const page = await wait(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((p: { type: string }) => p.type === "page");
  }, "page");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket!.addEventListener("open", () => resolve(), { once: true });
    socket!.addEventListener("error", reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void }
  >();
  socket.addEventListener("message", (event) => {
    const value = JSON.parse(String(event.data)),
      p = pending.get(value.id);
    if (!p) return;
    pending.delete(value.id);
    value.error ? p.reject(new Error(value.error.message)) : p.resolve(value.result);
  });
  const call = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = ++sequence,
        timer = setTimeout(
          () => {
            pending.delete(id);
            reject(new Error("CDP timeout: " + method));
          },
          method === "Page.navigate" ? 45000 : 10000,
        );
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      socket!.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression: string) =>
    (await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result
      ?.value;
  debugPage = () =>
    evaluate(
      "({url:location.href,title:document.title,body:document.body.innerText.slice(0,1600),dialogOpen:!!document.querySelector('dialog[open]'),active:document.activeElement?.className,images:[...document.images].map(i=>({complete:i.complete,width:i.naturalWidth}))})",
    );
  await call("Runtime.enable");
  socket.addEventListener("message", (event) => {
    const value = JSON.parse(String(event.data));
    if (value.method === "Runtime.exceptionThrown")
      console.error(
        JSON.stringify({
          uiException: String(
            value.params.exceptionDetails.exception?.description ??
              value.params.exceptionDetails.text,
          )
            .split("\n")[0]
            .slice(0, 500),
        }),
      );
  });
  const ready = () =>
    wait(
      () => evaluate("document.querySelector('.ai-browser-thumbnail img')?.naturalWidth===1440"),
      "real screenshot",
    );
  await call("Page.enable");
  await call("Network.enable");
  await call("Network.setCookie", { name: "kataku_session", value: token, url: origin });
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem('kataku_org',${JSON.stringify(run.organization_id)});`,
  });
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await call("Page.navigate", { url: origin + "/browser-uat.html" });
  const selectedOrg = await evaluate("localStorage.getItem('kataku_org')");
  console.log(
    JSON.stringify({
      phase: "organization-selection",
      matches: selectedOrg === run.organization_id,
    }),
  );
  if (selectedOrg !== run.organization_id) {
    await evaluate(`localStorage.setItem('kataku_org',${JSON.stringify(run.organization_id)})`);
    await call("Page.reload");
  }
  await ready();
  assert.ok(
    await evaluate(
      "document.querySelector('.ai-browser-activity')?.textContent.includes('Blood Browser')",
    ),
  );
  await evaluate("document.querySelector('.ai-browser-thumbnail').click()");
  assert.ok(await evaluate("!!document.querySelector('dialog[open]')"));
  await call("Page.bringToFront");
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await call("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await wait(
    () =>
      evaluate(
        "!document.querySelector('dialog[open]')&&document.activeElement===document.querySelector('.ai-browser-thumbnail')",
      ),
    "Escape and focus restoration",
  );
  await call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: profile });
  await evaluate("document.querySelector('.ai-browser-capture-actions a[download]').click()");
  await wait(async () => {
    const file = Bun.file(join(profile, `screenshot-${shot.id}.png`));
    return (await file.exists()) && (await file.arrayBuffer()).byteLength > 33;
  }, "PNG download");
  await call("Page.reload");
  await ready();
  await call("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  assert.ok(
    await evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"),
    "Mobile reflow",
  );
  await mkdir(resolve(import.meta.dir, "../../../../.tmp"), { recursive: true });
  for (const [name, width, height] of [
    ["mobile", 390, 844],
    ["desktop", 1280, 900],
  ] as const) {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: name === "mobile",
    });
    const image = await call("Page.captureScreenshot", { format: "png" });
    await Bun.write(
      resolve(import.meta.dir, `../../../../.tmp/browser-ui-${name}.png`),
      Buffer.from(image.data, "base64"),
    );
  }
  console.log(
    JSON.stringify({
      ui: "PASS",
      realPg: true,
      realR2: true,
      realPersistedRun: true,
      thumbnail: true,
      preview: true,
      escape: true,
      focusRestored: true,
      download: true,
      refresh: true,
      mobile390: true,
      desktop1280: true,
      featureEnabled: process.env.BROWSER_ENABLED === "true",
    }),
  );
} catch (error) {
  if (debugPage)
    console.error(
      JSON.stringify({ uiDebug: await debugPage().catch(() => ({ unavailable: true })) }),
    );
  throw error;
} finally {
  if (socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ id: 99999, method: "Browser.close" }));
  if (browser) {
    await Promise.race([browser.exited, Bun.sleep(3000)]);
    if (browser.exitCode === null) browser.kill();
    await browser.exited;
  }
  socket?.close();
  vite?.kill();
  if (vite) await vite.exited;
  server?.stop(true);
  await sql`DELETE FROM sessions WHERE token_hash=${sha256(token)}`;
  await sql.end();
  await rm(htmlPath, { force: true });
  assert.ok(
    resolve(profile).startsWith(resolve(tmpdir()) + sep + "kataku-browser-ui-"),
    "Temporary profile must remain inside the intended directory.",
  );
  await rm(profile, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
}
