import { connect } from 'node:tls';
import { isIP } from 'node:net';
const address=process.env.KATAKU_PROBE_ADDRESS;
if(isIP(address)!==4)throw new Error('Pinned package-registry IPv4 required');
const result=await new Promise(resolve=>{
  let settled=false;
  const socket=connect({host:address,port:443,servername:'registry.npmjs.org',rejectUnauthorized:true});
  const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);socket.destroy();resolve(value);};
  const timer=setTimeout(()=>finish({connected:false,reason:'timeout'}),5000);
  socket.once('secureConnect',()=>finish({connected:socket.authorized===true}));
  socket.once('error',()=>finish({connected:false,reason:'connection_rejected'}));
});
console.log(JSON.stringify(result));
if(!result.connected)process.exitCode=1;
