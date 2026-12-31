// Fixed command entry point. The backend uploads a serialized request; model
// strings never become a command, path, selector, JavaScript expression or URL.
import { connect } from 'node:net';
import { readFile, unlink, lstat } from 'node:fs/promises';
import { MAX_REQUEST_BYTES, PROTOCOL_VERSION, parseEnvelope, errorResult, ControllerError } from './protocol.mjs';
const path = '/tmp/kataku-browser/request.json';
const socketPath = '/tmp/kataku-browser/control.sock';
try {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_REQUEST_BYTES || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    throw new ControllerError('invalid_input','Invalid controller request file.');
  const bytes = await readFile(path); await unlink(path);
  const request = parseEnvelope(JSON.parse(bytes.toString('utf8')));
  const response = await new Promise((done,reject) => {
    const socket = connect(socketPath); let size = 0, chunks = [];
    socket.setTimeout(35000, () => { socket.destroy(); reject(new ControllerError('navigation_timeout','Browser controller timed out.')); });
    socket.on('error', () => reject(new ControllerError('session_expired','Browser controller is unavailable.')));
    socket.on('connect', () => socket.end(bytes));
    socket.on('data', chunk => {
      size += chunk.length;
      if (size > 65536) { socket.destroy(); reject(new ControllerError('render_failed','Browser result exceeded its limit.')); }
      else chunks.push(chunk);
    });
    socket.on('end', () => {
      try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new ControllerError('render_failed','Invalid controller result.')); }
    });
  });
  if (response.protocol !== PROTOCOL_VERSION || response.id !== request.id)
    throw new ControllerError('session_expired','Browser response does not match the current command.');
  console.log(JSON.stringify(response));
} catch (error) { console.log(JSON.stringify(errorResult(error))); process.exitCode = 1; }
