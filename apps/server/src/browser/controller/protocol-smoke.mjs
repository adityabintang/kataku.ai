import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { parseAction, parseEnvelope } from './protocol.mjs';
import { createController } from './actions.mjs';
const identity = Object.fromEntries(['organizationId','userId','conversationId','runId'].map(key => [key,randomUUID()]));
const lease = { owner: randomUUID(), version: 1, expiresAt: Date.now() + 60000 };
const token = randomBytes(32).toString('hex');
const request = { protocol: 1, id: 'call-1', token, identity, lease, action: { url: 'https://example.com/' } };
assert.equal(parseAction(request.action).action, 'open_url');
for (const action of [{action:'evaluate',script:'1+1'}, {action:'click',selector:'a'}, {action:'open_url',url:'https://example.com/',script:'x'}, {action:'screenshot',fullPage:true}, {action:'wait',timeoutMs:30000}]) assert.throws(() => parseAction(action));
assert.throws(() => parseEnvelope({...request,lease:{...lease,version:undefined}}));
let provisioned = 0;
const controller = createController({ engine:'blood', identity, lease, token,
  captureDirectory:'/tmp/kataku-browser/captures', engineFactory:async()=>{provisioned++;throw new Error('must not provision');} });
const denied = await controller.dispatch({...request,token:'0'.repeat(64)});
assert.equal(denied.error.code,'access_denied');
// A forged request cannot terminate the rightful session.
const closedGate = await controller.dispatch(request);
assert.equal(closedGate.error.code,'security_gate_failed');
assert.equal(provisioned,0);
const closeRequest = {...request,action:{action:'close'}};
assert.equal((await controller.dispatch(closeRequest)).ok,true);
assert.equal((await controller.dispatch(closeRequest)).ok,true);
await controller.close();
console.log('Controller protocol smoke PASS: strict actions, owner/token guard, closed network gate provisions zero engines, idempotent close. No browser/provider used.');
