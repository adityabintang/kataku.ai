import { z } from "zod";
import { sanitizeBrowserUrl } from "./types";
const url = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return sanitizeBrowserUrl(value) === value;
    } catch {
      return false;
    }
  });
const code = z.enum([
  "browser_disabled",
  "browser_unavailable",
  "invalid_input",
  "invalid_config",
  "security_gate_failed",
  "blocked_url",
  "invalid_tls",
  "access_denied",
  "http_404",
  "rate_limited",
  "sandbox_creation_failed",
  "navigation_timeout",
  "render_failed",
  "unsupported_cdp",
  "empty_content",
  "element_not_found",
  "stale_element",
  "screenshot_failed",
  "storage_failed",
  "session_expired",
  "lease_lost",
  "cancelled",
]);
const ref = z.string().regex(/^[a-f0-9]{16}:e\d{1,2}$/);
const activity = z
  .object({
    engine: z.enum(["blood", "chromium"]),
    action: z.enum([
      "open_url",
      "snapshot",
      "extract_text",
      "get_links",
      "click",
      "scroll",
      "wait",
      "go_back",
      "screenshot",
      "close",
    ]),
    url: url.optional(),
    title: z.string().max(200).optional(),
    durationMs: z.number().int().min(0).max(300000),
  })
  .strict();
const page = z
  .object({
    url,
    title: z.string().max(200),
    text: z.string().max(8000),
    headings: z.array(z.string().max(200)).max(20),
    elements: z
      .array(z.object({ ref, role: z.literal("link"), text: z.string().max(160) }).strict())
      .max(60),
    links: z.array(z.object({ url, text: z.string().max(160) }).strict()).max(50),
    truncated: z.boolean(),
    cursor: z
      .string()
      .regex(/^[a-f0-9]{16}:\d{1,6}$/)
      .optional(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const envelope = { protocol: z.literal(1), id: z.string().min(1).max(128) };
export const controllerReplySchema = z.discriminatedUnion("ok", [
  z
    .object({
      ...envelope,
      ok: z.literal(true),
      activity,
      page: page.optional(),
      capture: z
        .object({
          id: z.uuid(),
          width: z.literal(1440),
          height: z.literal(900),
          sizeBytes: z.number().int().min(33).max(5242880),
        })
        .strict()
        .optional(),
      pageUrl: url.optional(),
      pageTitle: z.string().max(200).optional(),
    })
    .strict(),
  z
    .object({
      ...envelope,
      ok: z.literal(false),
      error: z.object({ code, message: z.string().max(500) }).strict(),
    })
    .strict(),
]);
export type ControllerReply = z.infer<typeof controllerReplySchema>;
