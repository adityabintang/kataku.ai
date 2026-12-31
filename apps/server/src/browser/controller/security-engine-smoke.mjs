// Trusted one-off fixture, uploaded explicitly by smoke-security-engine.ts.
// Not part of the runtime image or reachable through model arguments.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {createController} from '/opt/kataku-browser/controller/actions.mjs';
import {ControllerError} from '/opt/kataku-browser/controller/protocol.mjs';
const engine=process.argv[2];assert.ok(['blood','chromium'].includes(engine));
const origin='http://127.0.0.1:8124',directory=await mkdtemp(join(tmpdir(),'kataku-security-fixture-'));
let posted=0,attachments=0,privateDenied=0,controller;
const fixture=createServer((request,response)=>{
  if(request.method!=='GET')posted++;
  if(request.url==='/short-main'){response.setHeader('Content-Type','text/html');response.end('<title>Semantic content fixture</title><main>Intro only.</main><section>'+('Actual semantic page content outside a narrow main element. '.repeat(20))+'</section><script>"must not appear in extracted text"</script>');return;}
  if(request.url==='/large.js'){response.setHeader('Content-Type','text/javascript');response.end('/*'+'L'.repeat(3*1024*1024)+'*/document.getElementById("large-proof").textContent="Large resource rendered";');return;}
  response.setHeader('Content-Type','text/html');
  response.end(`<title>Read-only fixture</title><main>${'Safe main document remains readable. '.repeat(10)}<p id="large-proof"></p></main>${request.url==='/private'?'<img src="http://169.254.169.254/latest/meta-data/">':'<img src="/attachment.png"><script src="/large.js"></script><script>fetch("/analytics",{method:"POST",body:"must-not-be-sent"}).catch(()=>{});</script>'}`);
});
const policy={async assertUrl(raw){const url=new URL(raw);if(url.origin!==origin){privateDenied++;throw new ControllerError('blocked_url','Fixture rejects private subresource.');}return url.href;},async assertRequest(raw){return this.assertUrl(raw);},async fulfill(request){const url=await this.assertUrl(request.url());if(new URL(url).pathname==='/attachment.png'){attachments++;throw new ControllerError('access_denied','Attachment is blocked.');}const result=await fetch(url,{redirect:'manual'});return {status:result.status,headers:Object.fromEntries(result.headers),body:Buffer.from(await result.arrayBuffer())};}};
const identity=Object.fromEntries(['organizationId','userId','conversationId','runId'].map(k=>[k,randomUUID()])),token=randomBytes(32).toString('hex'),lease={owner:randomUUID(),version:1,expiresAt:Date.now()+60000};
const send=action=>controller.dispatch({protocol:1,id:randomUUID(),identity,token,lease,action});
try {
  fixture.listen(8124,'127.0.0.1');await once(fixture,'listening');
  controller=createController({engine,identity,token,lease,captureDirectory:directory,policy});
  const opened=await send({action:'open_url',url:origin+'/auxiliary'});assert.equal(opened.ok,true);
  const settled=await send({action:'wait',timeoutMs:300});assert.equal(settled.ok,true);assert.match(settled.page.text,/Safe main document/);
  assert.match(settled.page.text,/Large resource rendered/);
  assert.equal(posted,0);assert.ok(attachments>0);
  const semantic=await send({action:'open_url',url:origin+'/short-main'});assert.equal(semantic.ok,true);assert.match(semantic.page.text,/Actual semantic page content/);assert.ok(!semantic.page.text.includes('must not appear'));
  let denied=await send({action:'open_url',url:origin+'/private'});
  if(denied.ok)denied=await send({action:'wait',timeoutMs:300});
  assert.equal(denied.ok,false);assert.equal(denied.error.code,'blocked_url');assert.ok(privateDenied>0);
  await send({action:'close'});
  console.log(JSON.stringify({engine,securityEngine:'PASS',mutationHttpRequests:posted,attachmentsBlocked:attachments,mainContentReadable:true,semanticFallback:true,largeCdpResourceMiB:3,privateSubresourceFatal:true,privateCdpAndKernelGate:true}));
}finally{await controller?.close();fixture.closeAllConnections();fixture.close();await rm(directory,{recursive:true,force:true});}
