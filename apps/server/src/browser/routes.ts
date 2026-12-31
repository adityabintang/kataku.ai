import { Hono } from "hono";
import { requireAuth, requireOrg } from "../auth";
import { listBrowserScreenshots, openBrowserScreenshot, screenshotMetadata } from "./screenshots";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const browserRoutes = new Hono();
browserRoutes.use("/api/browser/*", requireAuth, requireOrg);
browserRoutes.get("/api/browser/runs/:runId/screenshots", async (c) => {
  if (!uuid.test(c.req.param("runId"))) return c.json({ error: "Run tidak ditemukan." }, 404);
  c.header("Cache-Control", "private, no-store");
  const rows = await listBrowserScreenshots(
    { orgId: c.get("orgId"), userId: c.get("user").id },
    c.req.param("runId"),
  );
  return c.json({ screenshots: rows.map(screenshotMetadata) });
});
browserRoutes.get("/api/browser/screenshots/:id", async (c) => {
  if (!uuid.test(c.req.param("id"))) return c.json({ error: "Screenshot tidak ditemukan." }, 404);
  try {
    const result = await openBrowserScreenshot(
      { orgId: c.get("orgId"), userId: c.get("user").id },
      c.req.param("id"),
    );
    if (!result) return c.json({ error: "Screenshot tidak ditemukan." }, 404);
    return new Response(result.png, {
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(result.png.length),
        "Content-Disposition": `${c.req.query("download") === "1" ? "attachment" : "inline"}; filename="screenshot-${result.row.id}.png"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch {
    return c.json({ error: "Screenshot sementara tidak tersedia. Coba lagi." }, 503);
  }
});
