import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { ControllerError } from './protocol.mjs';

// CDP uses inherited pipes, never a raw TCP port. The one loopback WebSocket
// gateway requires a random bearer token and rejects browser Origins.
export async function startEngine(engine) {
  if (process.platform !== 'linux' || process.getuid?.() === 0)
    throw new ControllerError('security_gate_failed', 'Browser requires a non-root Linux sandbox.');
  if (!['blood', 'chromium'].includes(engine)) throw new ControllerError('invalid_input', 'Unknown browser engine.');
  try {
    const {stdout}=await promisify(execFile)('/opt/kataku-browser/no-network',['--probe'],{timeout:2000,maxBuffer:1024});
    if(JSON.parse(stdout).rendererNetworkDenied!==true)throw new Error('Isolation probe failed');
  } catch {throw new ControllerError('security_gate_failed','Kernel renderer network isolation is unavailable.');}
  const { chromium } = await import('playwright-core');
  const { WebSocketServer, WebSocket } = await import('ws');
  const profile = await mkdtemp(join(tmpdir(), 'kataku-browser-profile-'));
  const token = randomBytes(32).toString('hex');
  const server = createServer((_req, res) => { res.writeHead(401, { 'Cache-Control': 'no-store' }); res.end(); });
  // A permitted 5 MiB resource becomes about 6.7 MiB in CDP base64. Keep a
  // bounded envelope large enough for that payload, with pipe backpressure.
  const gateway = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });
  let browser, child, client;
  let stopped = false;
  let pending = Buffer.alloc(0);
  const close = async () => {
    if (stopped) return;
    stopped = true;
    client?.terminate();
    gateway.close();
    server.closeAllConnections(); server.close();
    // The authenticated gateway is already closed. Do not await Playwright's
    // close handshake before killing the renderer: a broken CDP pipe can leave
    // that handshake pending indefinitely.
    const disconnected = browser?.close().catch(() => {});
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit').catch(() => {});
      child.kill('SIGTERM');
      const killer = setTimeout(() => child.kill('SIGKILL'), 1000);
      await exited; clearTimeout(killer);
    }
    await Promise.race([disconnected, new Promise(resolve => setTimeout(resolve, 1000))]);
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  };
  try {
    const executable = engine === 'blood' ? '/usr/local/bin/blood-browser' : chromium.executablePath();
    const args = [
      '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-startup-window',
      ...(engine === 'blood' ? ['--process-per-page', '--block-request=*,*,websocket', '--block-request=*,POST,*', '--block-request=*,PUT,*', '--block-request=*,PATCH,*', '--block-request=*,DELETE,*']
        : ['--headless', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--disable-sync']),
    ];
    child = spawn('/opt/kataku-browser/no-network', [executable,...args], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: profile, TMPDIR: profile,
        PLAYWRIGHT_BROWSERS_PATH: '/opt/ms-playwright', BLOOD_BROWSER_NO_UPDATE_NOTIFIER: '1' } });
    child.on('error', () => { client?.terminate(); });
    child.on('exit', () => { client?.terminate(); });
    child.stdio[3].on('error', () => client?.terminate());
    child.stdio[4].on('error', () => client?.terminate());
    server.on('upgrade', (req, socket, head) => {
      const authorization = Buffer.from(String(req.headers.authorization ?? ''));
      const expected = Buffer.from(`Bearer ${token}`);
      if (stopped || client || req.url !== '/cdp' || req.headers.origin !== undefined ||
          req.headers.host !== `127.0.0.1:${server.address()?.port}` ||
          authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return;
      }
      gateway.handleUpgrade(req, socket, head, ws => {
        client = ws;
        ws.on('error', () => {});
        ws.on('message', (message, binary) => {
          if (binary || message.includes(0)) { ws.terminate(); return; }
          if (child.stdio[3].writableLength > 12 * 1024 * 1024) { ws.terminate(); return; }
          if(!child.stdio[3].write(Buffer.concat([message, Buffer.from([0])]))) {
            ws.pause();child.stdio[3].once('drain',()=>{if(ws.readyState===WebSocket.OPEN)ws.resume();});
          }
        });
        ws.on('close', () => { if (!stopped) void close(); });
      });
    });
    child.stdio[4].on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length > 12 * 1024 * 1024) { void close(); return; }
      let index;
      while ((index = pending.indexOf(0)) >= 0) {
        const message = pending.subarray(0, index); pending = pending.subarray(index + 1);
        if (client?.readyState === WebSocket.OPEN) {
          if (client.bufferedAmount > 12 * 1024 * 1024) { void close(); return; }
          client.send(message, { binary: false });
        }
      }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = `http://127.0.0.1:${server.address().port}`;
    // Negative auth probe is mandatory for each engine start; no CDP discovery.
    const probe = await fetch(address, { signal: AbortSignal.timeout(2000) });
    if (probe.status !== 401) throw new ControllerError('security_gate_failed', 'Private CDP authentication probe failed.');
    const rejectsWebSocket=headers=>new Promise((resolve,reject)=>{
      const attempt=new WebSocket(`${address.replace('http:','ws:')}/cdp`,{headers,handshakeTimeout:2000});
      let completed=false;
      const finish=passed=>{if(completed)return;completed=true;attempt.terminate();passed?resolve():reject(new ControllerError('security_gate_failed','Private CDP upgrade authorization failed.'));};
      attempt.once('unexpected-response',(_request,response)=>{response.resume();finish(response.statusCode===401);});
      attempt.once('open',()=>finish(false));attempt.once('error',()=>{if(!completed)finish(false);});
    });
    await rejectsWebSocket({Authorization:'Bearer '+'0'.repeat(64)});
    await rejectsWebSocket({Authorization:`Bearer ${token}`,Origin:'https://untrusted.invalid'});
    browser = await chromium.connectOverCDP(`${address.replace('http:', 'ws:')}/cdp`, {
      headers: { Authorization: `Bearer ${token}` }, timeout: 10000,
    });
    return { browser, close, privateCdp: true, nonRoot: true, rendererNetworkDenied: true };
  } catch (error) { await close(); throw error; }
}
