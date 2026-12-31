import type { RunOperationOwner } from "../agent-runtime/decisions";
import { assertRunOwnership } from "../agent-runtime/operation-context";
import { withTenant } from "../db";
import { loadBrowserConfig } from "./config";
import { parseAction } from "./controller/protocol.mjs";
import { browserManager } from "./manager";
import { readPublicBrowserHttp } from "./http-transport";
import { assertReadOnlyBrowserNavigation } from "./security";
import { extractHttpBrowserPage, needsBrowserRendering } from "./extraction";
import { BrowserError, type BrowserActivity } from "./types";
import type { ControllerReply } from "./controller-result";
import { BrowserSessionStore } from "./session";

type HttpPage = ReturnType<typeof extractHttpBrowserPage>;
type State = { url: string; page?: HttpPage; rendered: boolean; fallbackUsed?: boolean };
const states = new Map<string, State>();
const sessions = new BrowserSessionStore();
const stateKey = (owner: RunOperationOwner) =>
  [
    owner.organizationId,
    owner.userId,
    owner.conversationId,
    owner.id,
    owner.leaseOwner,
    owner.leaseVersion,
  ].join(":");
export async function closeBrowserRun(owner: RunOperationOwner) {
  states.delete(stateKey(owner));
  try {
    await browserManager.close(owner);
  } finally {
    browserManager.forget(owner);
  }
}
export async function routeBrowserAction(
  owner: RunOperationOwner,
  args: unknown,
  id: string,
  signal: AbortSignal,
) {
  const action = parseAction(args),
    key = stateKey(owner);
  const authorize = async () => {
    if (signal.aborted) throw new BrowserError("cancelled", "Browser operation was cancelled.");
    await withTenant(owner.organizationId, owner.userId, (db) => assertRunOwnership(db, owner));
  };
  await authorize();
  if (action.action === "close") {
    const engine = browserManager.activeEngine(owner) ?? "http",
      started = Date.now();
    await closeBrowserRun(owner);
    const activity: BrowserActivity = { engine, action: "close", durationMs: Date.now() - started };
    return { ok: true as const, activity };
  }
  let state = states.get(key);
  if (!state && action.action !== "open_url") {
    const recovered = await sessions.recoveryUrl(owner, action.action === "snapshot");
    if (recovered) {
      state = {
        url: assertReadOnlyBrowserNavigation(recovered).href,
        rendered: false,
        fallbackUsed: await sessions.usedFallback(owner),
      };
      states.set(key, state);
      if (action.action === "click" || (action.action === "extract_text" && action.cursor))
        throw new BrowserError(
          "stale_element",
          "Browser recovered its last safe source. Request a snapshot for fresh refs and cursors.",
        );
    }
  }
  if (action.action === "open_url") {
    const started = Date.now();
    let url = assertReadOnlyBrowserNavigation(action.url).href;
    for (let hop = 0; hop < 4; hop++) {
      const response = await readPublicBrowserHttp(url, {
        signal,
        authorize,
        headers: { accept: "text/html,text/plain;q=0.9" },
        maxBytes: 2 * 1024 * 1024,
      });
      if (response.status >= 300 && response.status < 400) {
        if (!response.headers.location || hop === 3)
          throw new BrowserError("render_failed", "Too many page redirects.");
        url = assertReadOnlyBrowserNavigation(new URL(response.headers.location, url).href).href;
        continue;
      }
      if ([401, 403].includes(response.status))
        throw new BrowserError("access_denied", "The site denies public access.");
      if (response.status === 404)
        throw new BrowserError("http_404", "The page does not exist; choose another source.");
      if (response.status === 429)
        throw new BrowserError(
          "rate_limited",
          "The site rate limit was reached; wait before retrying.",
        );
      if (response.status >= 400)
        throw new BrowserError("render_failed", "The page returned an HTTP error.");
      const type = response.headers["content-type"] ?? "";
      if (!/text\/(?:html|plain)|application\/xhtml\+xml/i.test(type))
        throw new BrowserError(
          "access_denied",
          "Only public HTML and plain text pages can be read.",
        );
      const html = response.body.toString("utf8");
      if (/(?:g-recaptcha|h-captcha|cf-chl-|verify (?:you are|that you are) human)/i.test(html))
        throw new BrowserError(
          "access_denied",
          "A human access check is required; choose another public source.",
        );
      const page = extractHttpBrowserPage(html, url, /text\/plain/i.test(type));
      state = {
        url,
        rendered: false,
        page,
        fallbackUsed: state?.fallbackUsed ?? (await sessions.usedFallback(owner)),
      };
      states.set(key, state);
      if (!needsBrowserRendering(html, page.text)) {
        await authorize();
        return {
          ok: true as const,
          page,
          activity: {
            engine: "http" as const,
            action: action.action,
            url: page.url,
            title: page.title,
            durationMs: Date.now() - started,
          },
        };
      }
      break;
    }
  }
  if (!state)
    throw new BrowserError(
      "session_expired",
      "Open a public page first. After recovery, reopen its source URL and request fresh refs.",
    );
  const dispatch = async (payload: unknown, commandId: string) => {
    let result: ControllerReply;
    try {
      result = await browserManager.dispatch(owner, payload, commandId, signal);
    } catch (error) {
      if (!(error instanceof BrowserError)) throw error;
      result = {
        protocol: 1,
        id: commandId,
        ok: false,
        error: { code: error.code, message: error.message },
      };
    }
    if (
      !result.ok &&
      result.error.code === "empty_content" &&
      (payload as { action?: string }).action === "open_url" &&
      !signal.aborted
    ) {
      // One bounded settle wait while safe SPA resources keep loading.
      const started = Date.now();
      result = await browserManager.dispatch(
        owner,
        { action: "wait", timeoutMs: 2000 },
        `${commandId.slice(0, 108)}:settle`,
        signal,
      );
      if (result.ok)
        result = {
          ...result,
          activity: { ...result.activity, action: "open_url", durationMs: Date.now() - started },
        };
    }
    const config = loadBrowserConfig();
    if (
      !result.ok &&
      config.enabled &&
      config.fallbackEnabled &&
      !state!.fallbackUsed &&
      !signal.aborted &&
      !result.error.message.startsWith("Screenshot limit reached") &&
      [
        "navigation_timeout",
        "render_failed",
        "unsupported_cdp",
        "empty_content",
        "screenshot_failed",
        "browser_unavailable",
      ].includes(result.error.code)
    ) {
      state!.fallbackUsed = true;
      await browserManager.useFallback(owner);
      // Reopen the last safe URL, never replay an old click/ref or submit.
      const reopened = await browserManager.dispatch(
        owner,
        { action: "open_url", url: state!.url },
        `${commandId.slice(0, 105)}:fallback`,
        signal,
      );
      if (reopened.ok) {
        const recovered =
          action.action === "screenshot"
            ? await browserManager.dispatch(
                owner,
                { action: "screenshot", fullPage: false },
                `${commandId.slice(0, 105)}:capture`,
                signal,
              )
            : reopened;
        return recovered.ok
          ? { ...recovered, activity: { ...recovered.activity, fallbackReason: result.error.code } }
          : recovered;
      }
      return reopened;
    }
    return result;
  };
  if (!state.rendered) {
    // HTTP has no live refs, viewport or script state. Upgrade from its safe URL.
    const opened = await dispatch(
      { action: "open_url", url: state.url },
      action.action === "open_url" ? id : `${id.slice(0, 110)}:open`,
    );
    if (!opened.ok) {
      if (opened.error.code === "empty_content") state.rendered = true;
      return opened;
    }
    state.rendered = true;
    if (action.action === "open_url" || action.action === "snapshot") return opened;
  }
  const result = await dispatch(action, id);
  if (result.ok && result.page) state.url = result.page.url;
  return result;
}
