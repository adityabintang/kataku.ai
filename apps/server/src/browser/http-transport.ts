import { request as httpRequest, Agent as HttpAgent, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { connect as tcpConnect, isIP, type Socket } from 'node:net';
import { connect as tlsConnect, checkServerIdentity, type TLSSocket, type PeerCertificate } from 'node:tls';
import { createGunzip, createBrotliDecompress, createInflate } from 'node:zlib';
import { BrowserError } from './types';
import { resolveBrowserTarget, assertBrowserPeer, isPublicBrowserAddress, type ResolvedBrowserTarget } from './security';

export interface BrowserHttpResponse {status:number;headers:Record<string,string>;body:Buffer;}
export interface BrowserHttpOptions {
  signal:AbortSignal;
  method?:'GET'|'HEAD';
  headers?:Record<string,string>;
  // No default public permit. The owner must enforce the sandbox egress policy.
  authorize?:(target:ResolvedBrowserTarget)=>Promise<string|void>;
  maxBytes?:number;
}
function transportError(error:unknown):BrowserError {
  if(error instanceof BrowserError)return error;
  const code=String((error as NodeJS.ErrnoException)?.code??'');
  if(/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code))return new BrowserError('invalid_tls','The site TLS certificate could not be verified.');
  return new BrowserError('render_failed','The public HTTP connection failed.');
}
// The normal entry point resolves/authorizes first. This lower-level connector
// checks the actual peer before giving a socket to HTTP; no headers/body are
// released before peer pinning and certificate verification complete.
export async function openPinnedBrowserSocket(target:ResolvedBrowserTarget,signal:AbortSignal):Promise<Socket|TLSSocket> {
  const address=target.addresses.find(value=>value.family===4);
  if(!address)throw new BrowserError('blocked_url','Secured browser egress currently requires an IPv4 destination.');
  if(signal.aborted)throw new BrowserError('cancelled','Browser HTTP operation was cancelled.');
  const url=new URL(target.url);
  return new Promise((resolve,reject)=>{
    let settled=false;
    const secure=url.protocol==='https:';
    const port=Number(url.port || (secure?443:80));
    const socket=secure?tlsConnect({host:address.address,port,
      servername:isIP(target.hostname)?undefined:target.hostname,
      rejectUnauthorized:true,checkServerIdentity:(_host:string,certificate:PeerCertificate)=>checkServerIdentity(target.hostname,certificate),
      ALPNProtocols:['http/1.1'],
    }):tcpConnect({host:address.address,port});
    const finish=(error?:unknown)=>{
      if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
      if(error){socket.destroy();reject(transportError(error));return;}
      resolve(socket);
    };
    const abort=()=>finish(new BrowserError('cancelled','Browser HTTP operation was cancelled.'));
    const timer=setTimeout(()=>finish(new BrowserError('navigation_timeout','Browser HTTP connection timed out.')),10000);
    signal.addEventListener('abort',abort,{once:true});
    socket.once('error',finish);
    socket.once(secure?'secureConnect':'connect',()=>{
      try {assertBrowserPeer(socket.remoteAddress??'',target);finish();}catch(error){finish(error);}
    });
  });
}

export { validateBrowserUrl, assertReadOnlyBrowserNavigation, resolveBrowserTarget, assertBrowserPeer, isPublicBrowserAddress } from './security';
const allowedRequestHeaders=new Set(['accept','accept-language','user-agent','cookie','referer','origin']);
function requestHeaders(headers:Record<string,string>={},url:URL) {
  const safe:Record<string,string>={'user-agent':'Kataku public research browser','accept':'text/html,application/xhtml+xml,*/*;q=0.8','accept-encoding':'identity','host':url.host};
  for(const [name,value] of Object.entries(headers)) {
    const key=name.toLowerCase();
    if(allowedRequestHeaders.has(key) && value.length<=8192 && !/[\r\n\u0000]/.test(value))safe[key]=value;
  }
  return safe;
}
function responseHeaders(headers:IncomingHttpHeaders) {
  const safe:Record<string,string>={};
  for(const [name,value] of Object.entries(headers)) {
    if(value===undefined || ['connection','transfer-encoding','content-encoding','content-length','proxy-authenticate','proxy-authorization','upgrade'].includes(name))continue;
    const text=Array.isArray(value)?value.join('\n'):value;
    if(text.length<=16384)safe[name]=text;
  }
  return safe;
}
export async function readPublicBrowserHttp(raw:string,options:BrowserHttpOptions):Promise<BrowserHttpResponse> {
  if(!options.authorize)throw new BrowserError('security_gate_failed','Public browser networking is disabled.');
  if(options.signal.aborted)throw new BrowserError('cancelled','Browser HTTP operation was cancelled.');
  let target=await resolveBrowserTarget(raw);
  const approvedAddress=await options.authorize(target);
  if(approvedAddress!==undefined) {
    if(isIP(approvedAddress)!==4 || !isPublicBrowserAddress(approvedAddress))throw new BrowserError('security_gate_failed','Egress authorization returned an invalid address.');
    target=Object.freeze({...target,addresses:Object.freeze([{address:approvedAddress,family:4 as const}])});
  }
  if(options.signal.aborted)throw new BrowserError('cancelled','Browser HTTP operation was cancelled.');
  const socket=await openPinnedBrowserSocket(target,options.signal);
  const url=new URL(target.url),secure=url.protocol==='https:';
  const agent=secure?new HttpsAgent({keepAlive:false}):new HttpAgent({keepAlive:false});
  agent.createConnection=()=>socket;
  const maxBytes=Math.min(options.maxBytes??5242880,5242880);
  try {
    return await new Promise((resolve,reject)=>{
      let settled=false;
      const request=(secure?httpsRequest:httpRequest)(url,{method:options.method??'GET',agent,headers:requestHeaders(options.headers,url)},response=>{
        if(/attachment/i.test(String(response.headers['content-disposition']??''))){response.destroy();finish(new BrowserError('access_denied','Website file downloads are not permitted.'));return;}
        const encoding=String(response.headers['content-encoding']??'identity').toLowerCase();
        const decoder=encoding==='gzip'?createGunzip():encoding==='br'?createBrotliDecompress():encoding==='deflate'?createInflate():undefined;
        if(!decoder && !['','identity'].includes(encoding)){response.destroy();finish(new BrowserError('render_failed','Unsupported HTTP content encoding.'));return;}
        const body=decoder?response.pipe(decoder):response;
        let size=0;const chunks:Buffer[]=[];
        response.once('error',finish);body.once('error',finish);
        body.on('data',(chunk:Buffer)=>{
          size+=chunk.length;
          if(size>maxBytes){response.destroy();decoder?.destroy();finish(new BrowserError('render_failed','Browser response exceeded its size limit.'));}
          else chunks.push(chunk);
        });
        body.once('end',()=>finish(undefined,{status:response.statusCode??502,headers:responseHeaders(response.headers),body:Buffer.concat(chunks)}));
      });
      const finish=(error?:unknown,result?:BrowserHttpResponse)=>{
        if(settled)return;settled=true;clearTimeout(timer);options.signal.removeEventListener('abort',abort);
        if(error){request.destroy();reject(transportError(error));}else resolve(result!);
      };
      const abort=()=>finish(new BrowserError('cancelled','Browser HTTP operation was cancelled.'));
      const timer=setTimeout(()=>finish(new BrowserError('navigation_timeout','Browser HTTP response timed out.')),30000);
      options.signal.addEventListener('abort',abort,{once:true});
      request.once('error',finish);
      request.once('socket',assigned=>{
        if(assigned!==socket){finish(new BrowserError('security_gate_failed','HTTP transport did not retain its verified socket.'));return;}
        request.end();
      });
    });
  } finally {agent.destroy();socket.destroy();}
}
