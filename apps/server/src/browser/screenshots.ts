import { S3Client } from "bun";
import { projectEndpoint } from "../coding/project-storage";
import { sql, withTenant } from "../db";
import { assertRunOwnership } from "../agent-runtime/operation-context";
import type { RunOperationOwner } from "../agent-runtime/decisions";
import { browserManager } from "./manager";
import type { ControllerReply } from "./controller-result";
import { BrowserError, sanitizeBrowserUrl } from "./types";

export interface ScreenshotRow {
  id: string;
  organization_id: string;
  user_id: string;
  conversation_id: string;
  run_id: string;
  session_id: string;
  tool_call_id: string;
  storage_key: string;
  page_url: string;
  page_title: string;
  width: number;
  height: number;
  size_bytes: number;
  created_at: Date;
  engine?: "blood" | "chromium";
}
export function screenshotMetadata(row: ScreenshotRow) {
  return {
    id: row.id,
    runId: row.run_id,
    conversationId: row.conversation_id,
    pageUrl: row.page_url,
    pageTitle: row.page_title,
    width: row.width,
    height: row.height,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  };
}
function storage() {
  if (process.env.BROWSER_R2_PRIVATE_CONFIRMED !== "true")
    throw new BrowserError(
      "storage_failed",
      "Confirm that the R2 bucket has no public r2.dev URL or public custom domains before enabling screenshot storage.",
    );
  const endpoint = process.env.BROWSER_R2_ENDPOINT,
    bucket = process.env.BROWSER_R2_BUCKET;
  const accessKeyId = process.env.BROWSER_R2_ACCESS_KEY_ID || process.env.PROJECT_R2_ACCESS_KEY_ID;
  const secretAccessKey =
    process.env.BROWSER_R2_SECRET_ACCESS_KEY || process.env.PROJECT_R2_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey)
    throw new BrowserError("storage_failed", "Private R2 screenshot storage is not configured.");
  const parsed = new URL(endpoint);
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
  )
    throw new BrowserError(
      "invalid_config",
      "Screenshot storage requires a valid private bucket and HTTPS endpoint without URL credentials.",
    );
  return new S3Client({
    endpoint: projectEndpoint(endpoint, bucket),
    bucket,
    accessKeyId,
    secretAccessKey,
    region: "auto",
  });
}
const objectKey =
  /^browser-screenshots\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.png$/;
async function objectRequest(
  key: string,
  method: "GET" | "PUT" | "DELETE" | "HEAD",
  body?: Buffer,
) {
  if (!objectKey.test(key))
    throw new BrowserError("storage_failed", "Invalid screenshot storage key.");
  const signed = storage().presign(key, {
    method,
    expiresIn: 60,
    ...(method === "PUT" ? { type: "image/png" } : {}),
  });
  return fetch(signed, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    ...(body ? { body: new Uint8Array(body), headers: { "Content-Type": "image/png" } } : {}),
  });
}
export async function findRunScreenshot(owner: RunOperationOwner, callId: string) {
  return withTenant(owner.organizationId, owner.userId, async (db) => {
    await assertRunOwnership(db, owner);
    const [row] = await db<
      ScreenshotRow[]
    >`SELECT s.*,b.engine FROM browser_screenshots s JOIN browser_sessions b ON b.id=s.session_id WHERE s.organization_id=${owner.organizationId}
      AND s.user_id=${owner.userId} AND s.conversation_id=${owner.conversationId} AND s.run_id=${owner.id} AND s.tool_call_id=${callId}`;
    return row;
  });
}
export async function assertScreenshotAvailable(owner: RunOperationOwner) {
  storage();
  await withTenant(owner.organizationId, owner.userId, async (db) => {
    await assertRunOwnership(db, owner);
    const [row] =
      await db`SELECT count(*)::int AS total FROM browser_screenshots WHERE run_id=${owner.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
    if (row.total >= 10)
      throw new BrowserError("screenshot_failed", "Screenshot limit reached for this run.");
  });
}
export async function persistBrowserScreenshot(
  owner: RunOperationOwner,
  callId: string,
  reply: Extract<ControllerReply, { ok: true }>,
) {
  const existing = await findRunScreenshot(owner, callId);
  if (existing) return existing;
  if (!reply.capture || !reply.pageUrl)
    throw new BrowserError("screenshot_failed", "Screenshot metadata is missing.");
  const png = await browserManager.readCapture(owner, reply),
    sessionId = await browserManager.captureSession(owner);
  if (
    png.length < 33 ||
    png.length > 5242880 ||
    png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
    png.readUInt32BE(16) !== 1440 ||
    png.readUInt32BE(20) !== 900
  )
    throw new BrowserError("screenshot_failed", "Screenshot PNG validation failed.");
  storage();
  const id = crypto.randomUUID();
  const key = `browser-screenshots/${owner.organizationId}/${owner.conversationId}/${owner.id}/${id}.png`;
  // Durable orphan marker precedes the remote write. A process crash at any
  // later point cannot lose the object key. Active uploads get a grace period.
  await sql`INSERT INTO browser_screenshot_cleanup(storage_key,retry_at) VALUES(${key},clock_timestamp()+interval '10 minutes')`;
  let stage = "metadata-lock";
  try {
    return await withTenant(owner.organizationId, owner.userId, async (db) => {
      await assertRunOwnership(db, owner);
      await db`SELECT pg_advisory_xact_lock(hashtextextended(${"browser-shot:" + owner.id},0))`;
      const [prior] = await db<
        ScreenshotRow[]
      >`SELECT * FROM browser_screenshots WHERE run_id=${owner.id} AND tool_call_id=${callId}
        AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
      if (prior) {
        await db`DELETE FROM browser_screenshot_cleanup WHERE storage_key=${key}`;
        return prior;
      }
      const [count] =
        await db`SELECT count(*)::int AS total FROM browser_screenshots WHERE run_id=${owner.id}`;
      if (count.total >= 10)
        throw new BrowserError("screenshot_failed", "Screenshot limit reached for this run.");
      stage = "upload";
      const uploaded = await objectRequest(key, "PUT", png);
      await uploaded.body?.cancel();
      if (!uploaded.ok) throw new BrowserError("storage_failed", "R2 screenshot upload failed.");
      // No public URL is ever returned. Reject a bucket whose S3 endpoint
      // permits anonymous reads; credentials are only used by this backend.
      const endpoint = new URL(
        projectEndpoint(process.env.BROWSER_R2_ENDPOINT!, process.env.BROWSER_R2_BUCKET!),
      );
      endpoint.pathname =
        endpoint.pathname.replace(/\/$/, "") + "/" + process.env.BROWSER_R2_BUCKET + "/" + key;
      stage = "privacy";
      const anonymous = await fetch(endpoint, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      const denial = anonymous.status === 400 ? (await anonymous.text()).slice(0, 4096) : "";
      if (anonymous.status !== 400) await anonymous.body?.cancel();
      // R2's S3 endpoint reports unsigned requests as 400 InvalidArgument /
      // Authorization, rather than the conventional 401/403.
      const missingAuthorization =
        anonymous.status === 400 &&
        /<Code>InvalidArgument<\/Code>/.test(denial) &&
        /<Message>Authorization<\/Message>/.test(denial);
      if (![401, 403].includes(anonymous.status) && !missingAuthorization)
        throw new BrowserError(
          "storage_failed",
          "R2 screenshot endpoint privacy could not be verified.",
        );
      stage = "metadata-commit";
      await assertRunOwnership(db, owner);
      const [row] = await db<
        ScreenshotRow[]
      >`INSERT INTO browser_screenshots(id,organization_id,user_id,conversation_id,run_id,session_id,tool_call_id,
        storage_key,page_url,page_title,width,height,size_bytes) VALUES(${id},${owner.organizationId},${owner.userId},${owner.conversationId},${owner.id},${sessionId},${callId},
        ${key},${sanitizeBrowserUrl(reply.pageUrl!)},${reply.pageTitle ?? ""},1440,900,${png.length}) RETURNING *`;
      await db`DELETE FROM browser_screenshot_cleanup WHERE storage_key=${key}`;
      return row!;
    });
  } catch (error) {
    if (process.env.BROWSER_LOCAL_DIAGNOSTICS === "true") {
      const detail = error as { name?: string; code?: string; status?: number };
      console.error(
        JSON.stringify({
          screenshotPersistFailed: true,
          stage,
          name: detail.name ?? "Error",
          code: detail.code ?? null,
          status: detail.status ?? null,
        }),
      );
    }
    await sql`UPDATE browser_screenshot_cleanup SET retry_at=clock_timestamp() WHERE storage_key=${key}`;
    throw error instanceof BrowserError
      ? error
      : new BrowserError(
          "storage_failed",
          "Screenshot could not be saved; page text remains available.",
        );
  }
}
export async function listBrowserScreenshots(
  scope: { orgId: string; userId: string },
  runId: string,
) {
  return withTenant(
    scope.orgId,
    scope.userId,
    (db) => db<ScreenshotRow[]>`SELECT s.* FROM browser_screenshots s
    JOIN coding_runs r ON r.id=s.run_id JOIN conversations c ON c.id=s.conversation_id
    WHERE s.run_id=${runId} AND s.organization_id=${scope.orgId} AND s.user_id=${scope.userId}
      AND r.organization_id=${scope.orgId} AND r.user_id=${scope.userId} AND c.organization_id=${scope.orgId} AND c.user_id=${scope.userId}
    ORDER BY s.created_at LIMIT 10`,
  );
}
export async function openBrowserScreenshot(scope: { orgId: string; userId: string }, id: string) {
  const [row] = await withTenant(
    scope.orgId,
    scope.userId,
    (db) => db<ScreenshotRow[]>`SELECT s.* FROM browser_screenshots s
    JOIN coding_runs r ON r.id=s.run_id JOIN conversations c ON c.id=s.conversation_id
    WHERE s.id=${id} AND s.organization_id=${scope.orgId} AND s.user_id=${scope.userId}
      AND r.organization_id=${scope.orgId} AND r.user_id=${scope.userId} AND c.organization_id=${scope.orgId} AND c.user_id=${scope.userId}`,
  );
  if (!row || !objectKey.test(row.storage_key)) return null;
  const response = await objectRequest(row.storage_key, "GET");
  if (!response.ok || !response.body)
    throw new BrowserError("storage_failed", "Screenshot is unavailable.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 5242880)
        throw new BrowserError("storage_failed", "Screenshot exceeded its limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const png = Buffer.concat(chunks);
  if (
    png.length !== row.size_bytes ||
    png.length > 5242880 ||
    png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
  )
    throw new BrowserError("storage_failed", "Screenshot is unavailable.");
  return { row, png };
}
let sweeping = false;
export async function sweepBrowserScreenshots() {
  if (sweeping) return;
  sweeping = true;
  try {
    storage();
    const rows = await sql<
      { storage_key: string; attempts: number }[]
    >`SELECT storage_key,attempts FROM browser_screenshot_cleanup WHERE retry_at<=clock_timestamp() ORDER BY retry_at LIMIT 20`;
    for (const row of rows) {
      try {
        if (!objectKey.test(row.storage_key)) throw new Error("Invalid screenshot cleanup key.");
        // A committed metadata row always wins over a stale orphan marker.
        const [live] =
          await sql`SELECT id FROM browser_screenshots WHERE storage_key=${row.storage_key}`;
        if (!live) {
          const deleted = await objectRequest(row.storage_key, "DELETE");
          await deleted.body?.cancel();
          if (!deleted.ok && deleted.status !== 404) throw new Error("Object delete failed.");
          const checked = await objectRequest(row.storage_key, "GET");
          await checked.body?.cancel();
          if (checked.status !== 404) throw new Error("Object deletion not confirmed.");
        }
        await sql`DELETE FROM browser_screenshot_cleanup WHERE storage_key=${row.storage_key}`;
      } catch {
        const delay = Math.min(1800, 2 ** Math.min(row.attempts + 1, 11));
        await sql`UPDATE browser_screenshot_cleanup SET attempts=attempts+1,retry_at=clock_timestamp()+${delay}*interval '1 second' WHERE storage_key=${row.storage_key}`;
      }
    }
  } finally {
    sweeping = false;
  }
}
