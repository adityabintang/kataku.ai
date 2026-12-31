import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { BrowserError } from './types';

export interface ResolvedBrowserTarget {
  readonly url: string;
  readonly hostname: string;
  readonly addresses: readonly {address:string;family:4|6}[];
}
export type BrowserResolver = (hostname:string) => Promise<readonly {address:string;family:number}[]>;

function ipv4Number(address:string) {
  return address.split('.').reduce((value,part)=>value*256+Number(part),0);
}
const forbiddenV4 = [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3],
  // Azure platform virtual IP is public-looking but is not a public research site.
  ['168.63.129.16',32],
] as const;
function canonicalIp(address:string) {
  if(isIP(address)===4)return address;
  if(isIP(address)===6)return new URL(`http://[${address}]/`).hostname.slice(1,-1).toLowerCase();
  return '';
}
export function isPublicBrowserAddress(address:string): boolean {
  const family=isIP(address);
  if(family===4) {
    const value=ipv4Number(address);
    return !forbiddenV4.some(([base,prefix])=>Math.floor(value/2**(32-prefix))===Math.floor(ipv4Number(base)/2**(32-prefix)));
  }
  if(family!==6 || address.includes('%'))return false;
  const normalized=canonicalIp(address);
  const [firstText,secondText='0']=normalized.split(':');
  const first=parseInt(firstText||'0',16),second=parseInt(secondText||'0',16);
  if(!Number.isFinite(first)||!Number.isFinite(second))return false;
  // Only global unicast 2000::/3. Reject mapped, NAT64, ULA, local,
  // multicast, transition, documentation and special-purpose destinations.
  if(first<0x2000 || first>0x3fff || first===0x2002)return false;
  if(first===0x2001 && (second<0x0200 || second===0x0db8))return false;
  if(first===0x3fff && second<0x1000)return false;
  return true;
}
export function validateBrowserUrl(raw:string): URL {
  if(typeof raw!=='string' || raw.length>2048 || /[\u0000-\u0020\u007f\\]/.test(raw))
    throw new BrowserError('blocked_url','Browser URL is invalid.');
  let url:URL;
  try {url=new URL(raw);}catch{throw new BrowserError('blocked_url','Browser URL is invalid.');}
  if(!['http:','https:'].includes(url.protocol) || url.username || url.password)
    throw new BrowserError('blocked_url','Only public HTTP(S) URLs without credentials are permitted.');
  if(url.port && url.port!==(url.protocol==='https:'?'443':'80'))
    throw new BrowserError('blocked_url','Browser navigation is limited to standard HTTP(S) ports.');
  const host=url.hostname.replace(/^\[|\]$/g,'').toLowerCase().replace(/\.$/,'');
  if(!host || host.length>253 || /(^|\.)(localhost|local|internal|lan|home|test|invalid|localdomain)$/.test(host) ||
    (!isIP(host) && (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host))))
    throw new BrowserError('blocked_url','Local or internal browser destinations are not permitted.');
  if(isIP(host) && !isPublicBrowserAddress(host))throw new BrowserError('blocked_url','Browser destination is not a public address.');
  // Normalize a terminal DNS dot before resolution/pinning so redirects and the
  // Host header cannot disagree about the same host.
  if(!isIP(host))url.hostname=host;
  url.hash='';return url;
}
export function assertReadOnlyBrowserNavigation(raw:string): URL {
  const url=validateBrowserUrl(raw);
  let path=url.pathname;
  try {path=decodeURIComponent(decodeURIComponent(path));}catch{throw new BrowserError('blocked_url','Invalid navigation path.');}
  if(/(?:^|\/)(login|log-in|signin|sign-in|logout|signout|signup|register|checkout|cart|basket|purchase|pay|payment|delete|remove|edit|update|upload|download|subscribe|unsubscribe|admin|account|settings)(?:\/|$)/i.test(path) ||
    /\.(?:zip|tar|gz|exe|msi|dmg|iso|pdf|docx?|xlsx?|pptx?|csv)(?:$|\/)/i.test(path))
    throw new BrowserError('access_denied','Only read-only public content navigation is permitted.');
  for(const key of url.searchParams.keys())
    if(/token|password|passwd|secret|credential|authorization|signature|session|csrf|^(action|do|cmd|operation|api.?key|key|sig|auth)$/i.test(key))
      throw new BrowserError('access_denied','Action, authentication and transfer URLs are not supported.');
  return url;
}
export async function resolveBrowserTarget(raw:string,resolver:BrowserResolver=hostname=>lookup(hostname,{all:true,verbatim:true})):Promise<ResolvedBrowserTarget> {
  const url=validateBrowserUrl(raw);
  const hostname=url.hostname.replace(/^\[|\]$/g,'');
  let addresses:readonly {address:string;family:number}[];
  try {addresses=isIP(hostname)?[{address:hostname,family:isIP(hostname)}]:await resolver(hostname);}
  catch {throw new BrowserError('blocked_url','Browser destination could not be resolved safely.');}
  if(!addresses.length || addresses.length>64)throw new BrowserError('blocked_url','Browser DNS address count is outside its supported limit.');
  if(addresses.some(value=>![4,6].includes(value.family) || isIP(value.address)!==value.family || !isPublicBrowserAddress(value.address)))
    throw new BrowserError('blocked_url','Browser DNS includes a non-public destination.');
  const unique=new Map<string,{address:string;family:4|6}>();
  for(const value of addresses) {
    const address=canonicalIp(value.address);
    unique.set(address,Object.freeze({address,family:value.family as 4|6}));
  }
  return Object.freeze({url:url.href,hostname,addresses:Object.freeze([...unique.values()])});
}
// Socket implementations must connect using one of the resolved addresses,
// retain the original TLS servername/Host, and verify the connected peer before
// releasing request data. Calling fetch(target.url) would re-resolve DNS and is
// deliberately not provided as a shortcut.
export function assertBrowserPeer(address:string,target:ResolvedBrowserTarget) {
  const actual=canonicalIp(address);
  if(!isPublicBrowserAddress(address) || !target.addresses.some(value=>value.address===actual))
    throw new BrowserError('blocked_url','Browser connection peer differs from its approved DNS address.');
}
