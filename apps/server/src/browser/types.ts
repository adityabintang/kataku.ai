import {safeUrl as safeDisplayUrl} from './controller/protocol.mjs';
export type BrowserEngine = 'http' | 'blood' | 'chromium';
export type RenderingEngine = Exclude<BrowserEngine, 'http'>;
export type BrowserAction =
  | { action: 'open_url'; url: string }
  | { action: 'snapshot' | 'get_links' | 'go_back' | 'close' }
  | { action: 'extract_text'; cursor?: string }
  | { action: 'click'; ref: string }
  | { action: 'scroll'; direction: 'up' | 'down'; pixels?: number }
  | { action: 'wait'; timeoutMs?: number }
  | { action: 'screenshot'; fullPage?: boolean };

// Supplied by the authenticated runtime, never taken from model arguments.
export interface BrowserIdentity {
  organizationId: string;
  userId: string;
  conversationId: string;
  runId: string;
}
export interface BrowserOperation extends BrowserIdentity {
  toolCallId: string;
  leaseOwner: string;
  leaseVersion: number;
  signal: AbortSignal;
}
export type BrowserErrorCode =
  | 'browser_disabled' | 'browser_unavailable' | 'invalid_input' | 'invalid_config'
  | 'security_gate_failed' | 'blocked_url' | 'invalid_tls' | 'access_denied'
  | 'http_404' | 'rate_limited' | 'sandbox_creation_failed' | 'navigation_timeout'
  | 'render_failed' | 'unsupported_cdp' | 'empty_content' | 'element_not_found'
  | 'stale_element' | 'screenshot_failed' | 'storage_failed' | 'session_expired'
  | 'lease_lost' | 'cancelled';
export interface BrowserActivity {
  engine: BrowserEngine;
  action: BrowserAction['action'];
  url?: string;
  title?: string;
  fallbackReason?: BrowserErrorCode;
  screenshotId?: string;
  width?: number;
  height?: number;
  durationMs: number;
}
export interface BrowserPage {
  url: string;
  title: string;
  text: string;
  headings: string[];
  elements: { ref: string; role: 'link'; text: string }[];
  links: { url: string; text: string }[];
  truncated: boolean;
  cursor?: string;
  contentHash: string;
}
export type BrowserResult =
  | { ok: true; activity: BrowserActivity; page?: BrowserPage }
  | { ok: false; error: { code: BrowserErrorCode; message: string; retryAfterSeconds?: number }; activity?: BrowserActivity };
export interface BrowserProvider {
  readonly engine: BrowserEngine;
  open(url: string, context: BrowserOperation): Promise<BrowserResult>;
  action(action: Exclude<BrowserAction, { action: 'open_url' }>, context: BrowserOperation): Promise<BrowserResult>;
  close(context: BrowserOperation): Promise<void>;
}

export class BrowserError extends Error {
  constructor(public readonly code: BrowserErrorCode, message: string) {
    super(message);
    this.name = 'BrowserError';
  }
}

// Display/persistence form only; never use this as the network validation gate.
export function sanitizeBrowserUrl(raw: string): string {
  try {return safeDisplayUrl(raw);}
  catch {throw new BrowserError('blocked_url','Only safe public HTTP(S) source URLs are supported.');}
}
