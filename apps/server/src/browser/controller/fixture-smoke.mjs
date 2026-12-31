import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ControllerError } from './protocol.mjs';
import { serveController, ROOT } from './server.mjs';

const engine = process.argv[2];
if (!['blood','chromium'].includes(engine)) throw new Error('Expected blood or chromium');
if (process.platform !== 'linux' || process.getuid() === 0) throw new Error('Non-root Linux fixture required');
const fixtureOrigin = 'http://127.0.0.1:8123';
// Test-only policy, never imported by the application/server entry point.
const fixturePolicy = { async assertUrl(raw) {
  const url = new URL(raw);
  if (url.origin !== fixtureOrigin || url.username || url.password)
    throw new ControllerError('blocked_url','Fixture permits only its fixed loopback origin.');
  return url.href;
}, async assertRequest(raw) { return this.assertUrl(raw); }, async fulfill(request) {
  const url=await this.assertUrl(request.url());
  const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(5000)});
  return {status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())};
} };
const fixture = createServer((req,res) => {
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if (req.url === '/next') res.end('<title>Second fixture</title><main><h1>Navigation passed</h1><p>Second page evidence.</p></main>');
  else res.end(`<!doctype html><title>Controller fixture</title><body style="height:4000px"><main><h1>First fixture</h1><p id="render"></p><p>${'Long fixture content. '.repeat(500)}</p></main><a href="/next">Next page</a><script>document.getElementById('render').textContent='JavaScript rendered';</script></body>`);
});
const identity = Object.fromEntries(['organizationId','userId','conversationId','runId'].map(key => [key,randomUUID()]));
const token = randomBytes(32).toString('hex');
const lease = {owner:randomUUID(),version:1,expiresAt:Date.now()+120000};
let controller, stage = 'bootstrap';
try {
  fixture.listen(8123,'127.0.0.1'); await once(fixture,'listening');
  await mkdir(ROOT,{recursive:true,mode:0o700});
  await writeFile(`${ROOT}/boot.json`,JSON.stringify({protocol:1,engine,identity,lease,token}),{mode:0o600,flag:'wx'});
  controller = await serveController({policy:fixturePolicy});
  const send = async (action,id = randomUUID(),overrides = {}) => {
    await writeFile(`${ROOT}/request.json`,JSON.stringify({protocol:1,id,token,identity,lease,action,...overrides}),{mode:0o600,flag:'wx'});
    const {stdout} = await promisify(execFile)(process.execPath,['/opt/kataku-browser/controller/request.mjs'],{timeout:35000,maxBuffer:65536});
    return JSON.parse(stdout);
  };
  stage = 'authorization';
  assert.equal((await send({action:'snapshot'},randomUUID(),{token:'0'.repeat(64)})).error.code,'access_denied');
  assert.equal((await send({action:'snapshot'},randomUUID(),{identity:{...identity,userId:randomUUID()}})).error.code,'access_denied');
  stage = 'open';
  const opened = await send({url:fixtureOrigin+'/'});
  assert.equal(opened.ok,true,`open failed: ${opened.error?.code}`);
  assert.match(opened.page.text,/JavaScript rendered/);
  assert.equal(opened.page.url,fixtureOrigin+'/');
  assert.ok(opened.page.text.length<=8000 && opened.page.cursor);
  stage = 'cursor';
  const continuation = await send({action:'extract_text',cursor:opened.page.cursor});
  assert.equal(continuation.ok,true); assert.notEqual(continuation.page.contentHash,opened.page.contentHash);
  stage = 'capture';
  const captureCall = randomUUID();
  const captured = await send({action:'screenshot',fullPage:false},captureCall);
  assert.equal(captured.ok,true);
  const replay = await send({action:'screenshot',fullPage:false},captureCall);
  assert.equal(replay.capture.id,captured.capture.id);
  const png = await readFile(`${ROOT}/captures/${captured.capture.id}.png`);
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.length,captured.capture.sizeBytes);
  stage = 'scroll';
  const scrolled = await send({action:'scroll',direction:'down',pixels:600});
  assert.equal(scrolled.ok,true);
  assert.equal((await send({action:'click',ref:opened.page.elements[0].ref})).error.code,'stale_element');
  stage = 'click';
  const clicked = await send({action:'click',ref:scrolled.page.elements[0].ref});
  assert.equal(clicked.ok,true); assert.match(clicked.page.text,/Navigation passed/);
  assert.equal(clicked.page.url,fixtureOrigin+'/next');
  stage = 'back';
  assert.equal((await send({action:'go_back'})).page.url,fixtureOrigin+'/');
  stage = 'close';
  assert.equal((await send({action:'close'})).ok,true);
  assert.equal((await send({action:'close'})).ok,true);
  console.log(JSON.stringify({engine,fixtureController:'PASS',authorization:true,pipeCdp:true,open:true,cursor:true,scroll:true,staleRef:true,click:true,back:true,captureBytes:png.length,captureReplay:true,close:true}));
} catch (error) {
  console.error(JSON.stringify({engine,fixtureController:'FAIL',stage,error:error?.code||'fixture_assertion',detail: error?.message?.startsWith('open failed:') ? error.message : undefined}));
  process.exitCode=1;
} finally {
  await controller?.stop(); fixture.close();
  await rm(ROOT,{recursive:true,force:true});
}
