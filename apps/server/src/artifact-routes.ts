import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  ArtifactError,
  artifactFileLimit,
  openArtifactRevision,
  saveArtifact,
  searchArtifacts,
  uploadExtensions,
} from "./artifacts";
import { requireAuth, requireOrg } from "./auth";

export const artifactRoutes = new Hono();
const root = "/api/artifacts";

artifactRoutes.use(`${root}/*`, requireAuth, requireOrg);

artifactRoutes.get(root, async (c) => {
  const parsed = z.object({ query: z.string().trim().max(200).default(""), kind: z.enum(["document", "code"]).optional() })
    .safeParse(c.req.query());
  if (!parsed.success) return c.json({ error: "Pencarian artifact tidak valid." }, 400);
  c.header("Cache-Control", "no-store");
  const artifacts = await searchArtifacts({ orgId: c.get("orgId"), userId: c.get("user").id }, parsed.data.query, parsed.data.kind);
  return c.json({ artifacts });
});

artifactRoutes.post(root, bodyLimit({
  maxSize: artifactFileLimit * 6 + 2048,
  onError: (c) => c.json({ error: "Ukuran file melebihi 200 KB." }, 413),
}), async (c) => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(255).regex(/^[^\\\u0000-\u001f\u007f]+$/u)
      .refine((name) => name.split("/").every((part) => part && part !== "." && part !== "..")),
    content: z.string(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Nama file atau isi lampiran tidak valid." }, 400);
  const { name, content } = parsed.data;
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (!uploadExtensions.includes(extension)) {
    return c.json({ error: `Format lampiran yang didukung ${uploadExtensions.join(", ")}.` }, 400);
  }
  try {
    const artifact = await saveArtifact({ orgId: c.get("orgId"), userId: c.get("user").id }, {
      name,
      content,
      kind: ["json", "yaml", "yml", "xml"].includes(extension) ? "code" : "document",
      sourceKey: `upload:${randomUUID()}`,
    });
    return c.json({ artifact }, 201);
  } catch (error) {
    if (error instanceof ArtifactError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});

artifactRoutes.get(`${root}/revisions/:id`, async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Versi artifact tidak valid." }, 400);
  try {
    const revision = await openArtifactRevision({ orgId: c.get("orgId"), userId: c.get("user").id }, id.data);
    c.header("Cache-Control", "no-store");
    if (c.req.query("download") === "1") {
      const name = revision.name.split("/").pop() ?? "artifact.txt";
      const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
      c.header("Content-Disposition", `attachment; filename*=UTF-8''${encoded}`);
      c.header("X-Content-Type-Options", "nosniff");
      return c.text(revision.content);
    }
    const { sourceKey, ...artifact } = revision;
    return c.json({ artifact });
  } catch (error) {
    if (error instanceof ArtifactError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
