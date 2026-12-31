import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Explicit allowlist: never archive the workspace or environment files.
const files = ['protocol.mjs','cdp.mjs','actions.mjs','server.mjs','request.mjs','fixture-smoke.mjs','no-network.c','security-fixture-smoke.mjs','network-policy.mjs'] as const;
export async function browserControllerFiles() {
  const digest = createHash('sha256');
  const assets:Array<{name:string;bytes:Buffer}>=[];
  for (const name of files) {
    const bytes = await readFile(new URL(`./controller/${name}`, import.meta.url));
    digest.update(name).update(bytes); assets.push({name,bytes});
  }
  const bundled=await Bun.build({entrypoints:[fileURLToPath(new URL('./http-transport.ts',import.meta.url))],target:'node',format:'esm',minify:false});
  if(!bundled.success || bundled.outputs.length!==1)throw new Error('Browser network transport bundle failed.');
  const network=Buffer.from(await bundled.outputs[0].arrayBuffer());
  digest.update('network.mjs').update(network);assets.push({name:'network.mjs',bytes:network});
  const manifest = { protocol: 1, sha256: digest.digest('hex') };
  return { assets, manifest };
}
