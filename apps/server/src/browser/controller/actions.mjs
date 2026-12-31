import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ControllerError, parseEnvelope, safeUrl, safeText, errorResult } from './protocol.mjs';
import { startEngine } from './cdp.mjs';

export const closedNetworkPolicy = Object.freeze({
  async assertUrl() { throw new ControllerError('security_gate_failed', 'Public network enforcement has not passed its security gate.'); },
  async assertRequest() { throw new ControllerError('security_gate_failed', 'Public browser requests are disabled.'); },
});

// The production entry point uses closedNetworkPolicy until BB-04 supplies a
// verified policy. A fixture policy is injected only by the trusted smoke entry.
export function createController({ engine, identity, lease, token, captureDirectory,
  policy = closedNetworkPolicy, engineFactory = startEngine, idleTimeoutMs = 300000 }) {
  if (!/^[a-f0-9]{64}$/.test(token) || !['blood','chromium'].includes(engine))
    throw new ControllerError('invalid_input', 'Invalid controller bootstrap.');
  identity = Object.freeze({ ...identity }); lease = Object.freeze({ ...lease });
  let runtime, context, page, serialized = Promise.resolve(), idleTimer, closed = false, blockedRequest;
  let generation = '', refs = new Map(), fullText = '', title = '', lastUrl = '', history = [], screenshots = 0;
  const completed = new Map();
  const reset = async () => {
    const old = [...refs.values()];
    generation = randomBytes(8).toString('hex'); refs = new Map(); fullText = '';
    await Promise.allSettled(old.map(value => value.handle.dispose()));
  };
  const close = async () => {
    if (closed) return;
    closed = true; clearTimeout(idleTimer); refs = new Map(); fullText = ''; completed.clear();
    await policy.close?.();
    await runtime?.close();
  };
  const touch = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => void close(), idleTimeoutMs); idleTimer.unref(); };
  const assertLease = request => {
    for (const key of ['organizationId','userId','conversationId','runId'])
      if (identity[key] !== request.identity[key]) throw new ControllerError('access_denied', 'Browser session owner mismatch.');
    const actual = Buffer.from(request.token), expected = Buffer.from(token);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new ControllerError('access_denied', 'Browser session authorization failed.');
    if (request.lease.owner !== lease.owner || request.lease.version !== lease.version || request.lease.expiresAt > lease.expiresAt)
      throw new ControllerError('lease_lost', 'Browser lease no longer belongs to this worker.');
    if (request.action.action === 'close') return;
    if (closed) throw new ControllerError('session_expired', 'Browser session is closed.');
    if (Date.now() >= lease.expiresAt || Date.now() >= request.lease.expiresAt)
      throw new ControllerError('lease_lost', 'Browser lease has expired.');
  };
  const ready = async () => {
    if (runtime) return;
    runtime = await engineFactory(engine);
    if (!runtime.privateCdp || !runtime.nonRoot || !runtime.rendererNetworkDenied) {
      await close(); throw new ControllerError('security_gate_failed', 'Browser isolation is unavailable.');
    }
    context = await runtime.browser.newContext({ viewport: { width: 1440, height: 900 },
      acceptDownloads: false, serviceWorkers: 'block', ignoreHTTPSErrors: false });
    await context.route('**/*', async route => {
      let mainNavigation=false;
      try {
        const request = route.request();
        mainNavigation=request.isNavigationRequest() && request.frame()===page?.mainFrame();
        if (!['GET','HEAD'].includes(request.method()) || ['websocket','eventsource','media'].includes(request.resourceType())) {
          if(!mainNavigation){await route.abort('blockedbyclient').catch(()=>{});return;}
          throw new ControllerError('access_denied', 'Only read-only public navigation is permitted.');
        }
        if(request.isNavigationRequest() && page && request.frame().page()!==page) {
          await route.abort('blockedbyclient').catch(()=>{});return;
        }
        if (mainNavigation) {
          // Renderer-initiated forms, scripts and popups cannot choose a target.
          let first = request;
          while (first.redirectedFrom()) first = first.redirectedFrom();
          if (first.url() !== permittedNavigation) throw new ControllerError('access_denied', 'Unrequested navigation is blocked.');
        }
        await policy.assertRequest(request.url());
        if(typeof policy.fulfill!=='function')throw new ControllerError('security_gate_failed','A mediated network transport is required.');
        // Never release a renderer request to the network. Kernel enforcement
        // denies direct sockets even if CDP interception unexpectedly releases.
        const response=await policy.fulfill(request);
        await route.fulfill(response);
      } catch (error) {
        // Attachments and forbidden auxiliary endpoints remain blocked without
        // failing a readable main document. No blocked bytes are released.
        // Private-network, TLS, lease and enforcement failures stay fatal.
        if(!mainNavigation && error instanceof ControllerError && error.code==='access_denied') {
          await route.abort('blockedbyclient').catch(()=>{});return;
        }
        blockedRequest ??= error instanceof ControllerError ? error : new ControllerError('security_gate_failed','A page request failed its network policy.');
        await route.abort('blockedbyclient').catch(() => {});
      }
    });
    // Closing popups is a second layer. Navigation still passes the request gate.
    context.on('page', candidate => { if (page && candidate !== page) void candidate.close(); });
    page = await context.newPage();
    page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(30000);
    page.on('dialog', dialog => void dialog.dismiss());
    page.on('download', download => void download.cancel());
    const cdp = await context.newCDPSession(page);
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    await reset();
  };
  let permittedNavigation = '';
  const navigate = async (raw, remember = true) => {
    const url = await policy.assertUrl(raw);
    await ready();
    if (remember && lastUrl && lastUrl !== url) history.push(lastUrl);
    history = history.slice(-20); await reset(); permittedNavigation = url; lastUrl = ''; blockedRequest = undefined;
    let response;
    try { response = await page.goto(url, { waitUntil: 'domcontentloaded' }); }
    catch (error) { throw blockedRequest || error; }
    if (blockedRequest) throw blockedRequest;
    await policy.assertUrl(page.url());
    const status = response?.status() ?? 200;
    if ([401,403].includes(status)) throw new ControllerError('access_denied', 'The page denies public access.');
    if (status === 404) throw new ControllerError('http_404', 'The page does not exist.');
    if (status === 429) throw new ControllerError('rate_limited', 'The site rate limit was reached.');
    if (status >= 400) throw new ControllerError('render_failed', 'The page returned an HTTP error.');
    lastUrl = page.url();
  };
  const snapshot = async (offset = 0, refresh = true) => {
    if (!page || !lastUrl) throw new ControllerError('session_expired', 'Open a page before reading it.');
    if (blockedRequest) throw blockedRequest;
    await policy.assertUrl(page.url());
    if (refresh) {
      await reset();
      const readDocument=()=>page.evaluate(() => {
        const main=document.querySelector('main,article,[role="main"]')||document.body;
        let text=main?.innerText||'';
        // content-visibility/entrance animations can omit off-screen text from
        // innerText. Read a pruned semantic main clone rather than raw HTML.
        if(main&&text.trim().length<400){
          const clone=main.cloneNode(true);clone.querySelectorAll('script,style,noscript,template,[hidden],[aria-hidden="true"]').forEach(node=>node.remove());
          const semantic=(clone.textContent||'').replace(/\s+/g,' ').trim();
          if(semantic.length>text.trim().length*2)text=semantic;
          if(document.body&&main!==document.body){
            const body=document.body.cloneNode(true);body.querySelectorAll('script,style,noscript,template,[hidden],[aria-hidden="true"]').forEach(node=>node.remove());
            const complete=(body.textContent||'').replace(/\s+/g,' ').trim();
            if(complete.length>text.trim().length*2)text=complete;
          }
        }
        return {title:document.title.slice(0,300),text:text.slice(0,500000),headings:Array.from(document.querySelectorAll('h1,h2,h3')).slice(0,20).map(node=>node.textContent?.slice(0,200)||'')};
      });
      let data=await readDocument();
      // Keep servicing bounded resources while an SPA commits its first view.
      for(let attempt=0;attempt<6 && data.text.trim().length<80;attempt++) {
        await page.waitForTimeout(250);if(blockedRequest)throw blockedRequest;data=await readDocument();
      }
      if(!data.text.trim())throw new ControllerError('empty_content','No readable main content rendered. Wait briefly or choose another public source.');
      title = safeText(data.title, 200); fullText = data.text.trim();
      const anchors = page.locator('a[href]:not([download])');
      const count = Math.min(await anchors.count(), 120);
      for (let index = 0; index < count && refs.size < 60; index++) {
        const handle = await anchors.nth(index).elementHandle();
        if (!handle) continue;
        try {
          const href = await handle.getAttribute('href');
          const url = new URL(href, page.url()).href;
          await policy.assertUrl(url);
          const label = safeText(await handle.innerText(), 160);
          if (!label) { await handle.dispose(); continue; }
          refs.set(`${generation}:e${refs.size + 1}`, { handle, url, label });
        } catch { await handle.dispose(); }
      }
      // Extraction uses trusted fixed code; model expressions/selectors are never accepted.
      currentHeadings = data.headings.map(value => safeText(value,200)).filter(Boolean);
    }
    const text = fullText.slice(offset, offset + 8000);
    const truncated = offset + text.length < fullText.length;
    const entries = [...refs.entries()];
    return { url: safeUrl(page.url()), title, text, headings: currentHeadings,
      elements: entries.map(([ref,value]) => ({ ref, role: 'link', text: value.label })),
      links: entries.slice(0,50).map(([,value]) => ({ url: safeUrl(value.url), text: value.label })),
      truncated, ...(truncated ? { cursor: `${generation}:${offset + text.length}` } : {}),
      contentHash: createHash('sha256').update(`${safeUrl(page.url())}\n${text}`).digest('hex'),
    };
  };
  let currentHeadings = [];
  const perform = async request => {
    const { action } = request;
    let result;
    switch (action.action) {
      case 'close': await close(); return {};
      case 'open_url': await navigate(action.url); return { page: await snapshot() };
      case 'snapshot': case 'get_links': return { page: await snapshot() };
      case 'extract_text': {
        if (!action.cursor) return { page: await snapshot() };
        const [version, rawOffset] = action.cursor.split(':');
        const offset = Number(rawOffset);
        if (version !== generation || offset % 8000 !== 0 || offset >= fullText.length)
          throw new ControllerError('stale_element', 'Text cursor expired. Request a new snapshot.');
        return { page: await snapshot(offset, false) };
      }
      case 'click': {
        const target = refs.get(action.ref);
        if (!target || !action.ref.startsWith(generation + ':')) throw new ControllerError('stale_element', 'Element reference expired. Request a new snapshot.');
        const stillMatches = await target.handle.evaluate((element, expected) => element.isConnected && element instanceof HTMLAnchorElement && !element.hasAttribute('download') && element.href === expected, target.url);
        if (!stillMatches) throw new ControllerError('stale_element', 'Link changed. Request a new snapshot.');
        // Follow the verified href rather than invoke arbitrary page click handlers.
        await navigate(target.url); return { page: await snapshot() };
      }
      case 'go_back': {
        const previous = history.pop();
        if (!previous) throw new ControllerError('element_not_found', 'No earlier public page is available.');
        await navigate(previous, false); return { page: await snapshot() };
      }
      case 'scroll':
        if (!page) throw new ControllerError('session_expired', 'Open a page before scrolling.');
        await page.mouse.wheel(0, action.pixels * (action.direction === 'up' ? -1 : 1));
        await page.waitForTimeout(100); return { page: await snapshot() };
      case 'wait':
        if (!page) throw new ControllerError('session_expired', 'Open a page before waiting.');
        await page.waitForTimeout(action.timeoutMs); return { page: await snapshot() };
      case 'screenshot': {
        if (!page || !lastUrl) throw new ControllerError('session_expired', 'Open a page before capturing.');
        if (screenshots >= 10) throw new ControllerError('screenshot_failed', 'Screenshot limit reached for this session.');
        await policy.assertUrl(page.url());
        const png = await page.screenshot({ type: 'png', fullPage: false, timeout: 10000 });
        if (png.length > 5242880 || png.length < 33 || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' || png.readUInt32BE(16) !== 1440 || png.readUInt32BE(20) !== 900)
          throw new ControllerError('screenshot_failed', 'Screenshot PNG exceeded supported dimensions or size.');
        const id = randomUUID();
        await mkdir(captureDirectory, { recursive: true, mode: 0o700 });
        await writeFile(join(captureDirectory, `${id}.png`), png, { mode: 0o600, flag: 'wx' });
        screenshots++;
        return { capture: { id, width: 1440, height: 900, sizeBytes: png.length }, pageUrl: safeUrl(page.url()), pageTitle: title };
      }
      default: throw new ControllerError('invalid_input', 'Unsupported action.');
    }
    return result;
  };
  const execute = async raw => {
    let request, authorized = false;
    const startedAt = Date.now();
    try {
      request = parseEnvelope(raw); assertLease(request); authorized = true; touch();
      const hash = createHash('sha256').update(JSON.stringify(request.action)).digest('hex');
      const prior = completed.get(request.id);
      if (prior) {
        if (prior.hash !== hash) throw new ControllerError('invalid_input', 'Browser command id was reused with different arguments.');
        return prior.result;
      }
      let deadline;
      const operationTimeout = request.action.action === 'open_url' || request.action.action === 'click' || request.action.action === 'go_back' ? 30000 : 10000;
      const remainingLease=Math.min(lease.expiresAt,request.lease.expiresAt)-Date.now();
      const timeoutMs=Math.max(1,Math.min(operationTimeout,remainingLease));
      const output = await Promise.race([
        perform(request),
        new Promise((_, reject) => { deadline = setTimeout(() => {
          void close(); reject(new ControllerError(remainingLease<operationTimeout?'lease_lost':'navigation_timeout', remainingLease<operationTimeout?'Browser lease expired during the operation.':'Browser operation timed out.'));
        }, timeoutMs); }),
      ]).finally(() => clearTimeout(deadline));
      if (request.action.action !== 'close') assertLease(request);
      const result = { ok: true, ...output, activity: { engine, action: request.action.action,
        ...(lastUrl ? { url: safeUrl(lastUrl), title } : {}), durationMs: Date.now() - startedAt } };
      // Bound replay memory. The backend ledger remains authoritative across restart.
      if (completed.size >= 64) completed.delete(completed.keys().next().value);
      if (!closed) completed.set(request.id, { hash, result });
      return result;
    } catch (error) {
      if(authorized && !(error instanceof ControllerError) && captureDirectory) {
        // Private bounded diagnostics for the trusted backend, never included
        // in tool results, events or image metadata.
        const message=String(error?.message??'').split('\n')[0].replace(/(?:https?|wss?):\/\/\S+/g,'[endpoint]').replace(/[a-z0-9_-]{32,}/gi,'[opaque]').slice(0,300);
        await mkdir(captureDirectory,{recursive:true,mode:0o700}).then(()=>writeFile(join(captureDirectory,'last-error.json'),JSON.stringify({action:request.action.action,name:String(error?.name??'Error').slice(0,60),code:String(error?.code??'').slice(0,40),message}),{mode:0o600})).catch(()=>{});
      }
      if (authorized && ['lease_lost','security_gate_failed','blocked_url','invalid_tls','access_denied'].includes(error?.code)) await close();
      return errorResult(error);
    }
  };
  return { close,
    dispatch(raw) {
      const next = serialized.then(() => execute(raw));
      serialized = next.catch(() => {}); return next;
    },
  };
}
