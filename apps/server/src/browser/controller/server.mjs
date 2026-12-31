import { createServer } from 'node:net';
import { readFile, unlink, mkdir, chmod, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createController, closedNetworkPolicy } from './actions.mjs';
import { MAX_REQUEST_BYTES, PROTOCOL_VERSION, ControllerError, parseEnvelope, errorResult } from './protocol.mjs';

export const ROOT = '/tmp/kataku-browser';
export const SOCKET = `${ROOT}/control.sock`;
export async function serveController({ policy } = {}) {
  if (process.platform !== 'linux' || process.getuid?.() === 0) throw new ControllerError('security_gate_failed', 'Non-root Linux controller required.');
  await mkdir(ROOT, { recursive: true, mode: 0o700 });
  const bootPath = `${ROOT}/boot.json`;
  const info = await lstat(bootPath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_REQUEST_BYTES || info.uid !== process.getuid() || (info.mode & 0o077) !== 0)
    throw new ControllerError('security_gate_failed', 'Private controller bootstrap permissions are invalid.');
  const boot = JSON.parse(await readFile(bootPath, 'utf8')); await unlink(bootPath);
  if (!['blood','chromium'].includes(boot.engine) || ![undefined,'closed','mediated'].includes(boot.networkMode) || Object.keys(boot).some(key => !['engine','protocol','identity','lease','token','networkMode'].includes(key)))
    throw new ControllerError('invalid_input', 'Invalid controller bootstrap.');
  const { engine, networkMode, ...credentials } = boot;
  parseEnvelope({ ...credentials, id: 'bootstrap', action: { action: 'close' } });
  const activePolicy=policy??(networkMode==='mediated'?(await import('./network-policy.mjs')).createMediatedNetworkPolicy(ROOT):closedNetworkPolicy);
  const controller = createController({ engine: boot.engine, identity: boot.identity,
    lease: boot.lease, token: boot.token, captureDirectory: `${ROOT}/captures`, policy:activePolicy });
  const connections = new Set();
  const server = createServer({ allowHalfOpen: true }, socket => {
    connections.add(socket); socket.setTimeout(35000, () => socket.destroy());
    socket.on('error', () => {}); socket.on('close', () => connections.delete(socket));
    let bytes = 0, chunks = [];
    socket.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_REQUEST_BYTES) { socket.destroy(); return; }
      chunks.push(chunk);
    });
    socket.on('end', async () => {
      try {
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        chunks = [];
        const result = await controller.dispatch(input);
        const output = JSON.stringify({ protocol: PROTOCOL_VERSION, id: input.id, ...result });
        socket.end(output.length <= 65536 ? output : JSON.stringify(errorResult(new ControllerError('render_failed','Browser result exceeded its limit.'))));
      } catch { socket.end(JSON.stringify(errorResult(new ControllerError('invalid_input','Invalid controller request.')))); }
    });
  });
  server.maxConnections = 4;
  const stop = async () => {
    clearInterval(watchdog); server.close();
    for (const socket of connections) socket.destroy();
    await controller.close(); await unlink(SOCKET).catch(() => {});
  };
  // Refuse to replace a live controller or a stale socket. The backend must
  // provision a fresh isolated sandbox on recovery rather than reuse its state.
  await new Promise((done, reject) => { server.once('error', reject); server.listen(SOCKET, done); });
  await chmod(SOCKET, 0o600);
  const watchdog = setInterval(() => { if (Date.now() >= boot.lease.expiresAt) void stop(); }, 1000);
  watchdog.unref();
  process.once('SIGTERM', () => void stop()); process.once('SIGINT', () => void stop());
  return { stop };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await serveController().catch(() => { console.error('Browser controller startup failed.'); process.exitCode = 1; });
}
