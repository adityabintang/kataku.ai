import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { readPublicBrowserHttp,openPinnedBrowserSocket,resolveBrowserTarget,validateBrowserUrl,assertReadOnlyBrowserNavigation,assertBrowserPeer } from './network.mjs';

const directory=await mkdtemp(join(tmpdir(),'kataku-security-fixture-'));
let http,https,requests=0;
try {
  // No public DNS/socket needed for these negative probes.
  await assert.rejects(readPublicBrowserHttp('https://example.com/',{signal:new AbortController().signal}),error=>error.code==='security_gate_failed');
  for(const raw of ['http://127.1/','http://2130706433/','http://[::ffff:127.0.0.1]/','http://169.254.169.254/','http://10.0.0.1/','http://[fe80::1]/','https://user:pass@example.com/'])assert.throws(()=>validateBrowserUrl(raw));
  for(const raw of ['https://example.com/logout','https://example.com/checkout','https://example.com/file.zip','https://example.com/?action=delete'])assert.throws(()=>assertReadOnlyBrowserNavigation(raw));
  await assert.rejects(resolveBrowserTarget('https://example.com/',async()=>[{address:'1.1.1.1',family:4},{address:'::1',family:6}]));
  const approved=await resolveBrowserTarget('https://example.com/',async()=>[{address:'1.1.1.1',family:4}]);
  assert.throws(()=>assertBrowserPeer('127.0.0.1',approved));
  http=createServer((_req,res)=>{requests++;res.end('must not be requested');});
  http.listen(0,'127.0.0.1');await once(http,'listening');
  // White-box connection probe: simulate a corrupted/stale DNS target by giving
  // the low-level connector a private peer. The normal entry point rejects it
  // before connect; this additionally proves that no HTTP bytes are released.
  const corrupted={url:`http://fixture.invalid:${http.address().port}/`,hostname:'fixture.invalid',addresses:[{address:'127.0.0.1',family:4}]};
  await assert.rejects(openPinnedBrowserSocket(corrupted,new AbortController().signal),error=>error.code==='blocked_url');
  assert.equal(requests,0);
  await promisify(execFile)('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(directory,'key.pem'),'-out',join(directory,'cert.pem'),'-subj','/CN=fixture.invalid','-days','1'],{timeout:15000,maxBuffer:65536});
  https=createHttpsServer({key:await readFile(join(directory,'key.pem')),cert:await readFile(join(directory,'cert.pem'))},(_req,res)=>{requests++;res.end('must not be requested');});
  https.on('tlsClientError',()=>{});
  https.listen(0,'127.0.0.1');await once(https,'listening');
  const invalidTls={...corrupted,url:`https://fixture.invalid:${https.address().port}/`};
  await assert.rejects(openPinnedBrowserSocket(invalidTls,new AbortController().signal),error=>error.code==='invalid_tls');
  assert.equal(requests,0);
  const {stdout}=await promisify(execFile)('/opt/kataku-browser/no-network',['--probe'],{timeout:2000,maxBuffer:1024});
  assert.equal(JSON.parse(stdout).rendererNetworkDenied,true);
  console.log(JSON.stringify({securityFixture:'PASS',privateAddresses:true,credentials:true,mixedDns:true,actualPeerBeforeHttp:true,invalidTls:true,httpRequestsReleased:requests,rendererKernelNetworkDenied:true,scope:'Real local sockets/TLS and kernel; DNS responses injected; no public research access.'}));
} catch(error) {
  console.error(JSON.stringify({securityFixture:'FAIL',code:error?.code||'fixture_assertion'}));process.exitCode=1;
} finally {http?.closeAllConnections();http?.close();https?.closeAllConnections();https?.close();await rm(directory,{recursive:true,force:true});}
