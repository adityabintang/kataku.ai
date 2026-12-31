import { mkdir,writeFile,readFile,unlink,stat,rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { ControllerError } from './protocol.mjs';
import { assertReadOnlyBrowserNavigation } from './network.mjs';

// Public HTTP runs in the trusted backend boundary. The sandbox renderer has
// zero network sockets; bounded resource bytes arrive through SDK/CDP.
export function createMediatedNetworkPolicy(root) {
  const signal=new AbortController();
  const directory=`${root}/network`;
  let requests=0,bytes=0;
  const fetchThroughBackend=async requestData=>{
    if(signal.signal.aborted)throw new ControllerError('cancelled','Browser networking was cancelled.');
    await mkdir(directory,{recursive:true,mode:0o700});
    const id=randomUUID(),request=`${directory}/${id}.request.json`,response=`${directory}/${id}.response.json`;
    const payload=JSON.stringify({protocol:1,id,...requestData});
    if(Buffer.byteLength(payload)>16384)throw new ControllerError('invalid_input','Page request headers exceeded the transport limit.');
    await writeFile(request+'.tmp',payload,{mode:0o600,flag:'wx'});
    await rename(request+'.tmp',request);
    const deadline=Date.now()+30000;
    try {
      while(Date.now()<deadline && !signal.signal.aborted) {
        try {
          if((await stat(response)).size>7*1024*1024+65536)throw new ControllerError('security_gate_failed','Page response exceeded its transport limit.');
          const approval=JSON.parse(await readFile(response,'utf8'));
          if(approval.id!==id || approval.protocol!==1)throw new ControllerError('security_gate_failed','Page response does not match the request.');
          if(approval.ok!==true) {
            const code=['blocked_url','invalid_tls','access_denied','lease_lost','cancelled','navigation_timeout','browser_unavailable','security_gate_failed'].includes(approval.code)?approval.code:'render_failed';
            throw new ControllerError(code,'A page request could not be completed safely.');
          }
          if(!Number.isInteger(approval.status) || approval.status<200 || approval.status>599 || typeof approval.bodyBase64!=='string' || approval.bodyBase64.length>6990508 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(approval.bodyBase64))
            throw new ControllerError('security_gate_failed','Invalid mediated HTTP response.');
          if(!approval.headers || typeof approval.headers!=='object' || Array.isArray(approval.headers) || Object.keys(approval.headers).length>100 || Object.entries(approval.headers).some(([name,value])=>name.length>128 || typeof value!=='string' || value.length>16384))
            throw new ControllerError('security_gate_failed','Invalid mediated HTTP response headers.');
          const body=Buffer.from(approval.bodyBase64,'base64');
          if(body.length>5242880 || body.length!==approval.sizeBytes)throw new ControllerError('security_gate_failed','Page response size does not match its metadata.');
          return {status:approval.status,headers:approval.headers,body};
        } catch(error) {if(error?.code!=='ENOENT')throw error;}
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw new ControllerError(signal.signal.aborted?'cancelled':'security_gate_failed','Browser egress authorization timed out or was cancelled.');
    } finally {await unlink(request).catch(()=>{});await unlink(response).catch(()=>{});}
  };
  return {
    async assertUrl(raw) {return assertReadOnlyBrowserNavigation(raw).href;},
    async assertRequest(raw) {return assertReadOnlyBrowserNavigation(raw).href;},
    async fulfill(request) {
      if(!['GET','HEAD'].includes(request.method()))throw new ControllerError('access_denied','Only read-only HTTP requests are allowed.');
      if(++requests>160)throw new ControllerError('browser_unavailable','Browser resource budget exceeded.');
      const url=assertReadOnlyBrowserNavigation(request.url()).href;
      try {
        const result=await fetchThroughBackend({url,method:request.method(),headers:request.headers()});
        bytes+=result.body.length;
        if(bytes>20*1024*1024)throw new ControllerError('browser_unavailable','Browser resource byte budget exceeded.');
        return result;
      } catch(error) {
        if(error instanceof ControllerError)throw error;
        const code=['blocked_url','invalid_tls','access_denied','cancelled','navigation_timeout','security_gate_failed'].includes(error?.code)?error.code:'render_failed';
        throw new ControllerError(code,'A public page resource could not be fetched safely.');
      }
    },
    async close(){signal.abort();},
  };
}
