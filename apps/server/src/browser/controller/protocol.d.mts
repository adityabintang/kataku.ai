import type { BrowserAction, BrowserIdentity, BrowserErrorCode } from '../types';
export const PROTOCOL_VERSION: 1;
export const MAX_REQUEST_BYTES: 16384;
export class ControllerError extends Error { code: BrowserErrorCode; constructor(code: BrowserErrorCode, message: string); }
export interface ControllerLease { owner: string; version: number; expiresAt: number; }
export interface ControllerEnvelope {
  protocol: 1; id: string; token: string; identity: BrowserIdentity; lease: ControllerLease; action: BrowserAction;
}
export function parseAction(value: unknown): BrowserAction;
export function parseEnvelope(value: unknown): ControllerEnvelope;
export function safeUrl(value: string): string;
export function safeText(value: unknown, max: number): string;
export function errorResult(error: unknown): { ok: false; error: { code: BrowserErrorCode; message: string } };
