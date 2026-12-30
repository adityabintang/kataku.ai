import { S3Client } from "bun";

export function projectEndpoint(endpoint: string, bucket: string) {
  const url = new URL(endpoint);
  // Bun appends the bucket itself. Keep any reverse-proxy base path.
  const path = url.pathname.replace(/\/+$/, "");
  if (!path.endsWith(`/${bucket}`)) return endpoint;
  url.pathname = path.slice(0, -bucket.length - 1);
  return url.href;
}

export function projectBucket() {
  const {
    PROJECT_R2_ENDPOINT: endpoint,
    PROJECT_R2_BUCKET: bucket,
    PROJECT_R2_ACCESS_KEY_ID: accessKeyId,
    PROJECT_R2_SECRET_ACCESS_KEY: secretAccessKey,
  } = process.env;
  if (![endpoint, bucket, accessKeyId, secretAccessKey].some(Boolean)) return null;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("Konfigurasi penyimpanan R2 proyek belum lengkap.");
  }
  return {
    client: new S3Client({
      endpoint: projectEndpoint(endpoint, bucket),
      bucket,
      accessKeyId,
      secretAccessKey,
      region: "auto",
    }),
    legacyPrefix: `${bucket}/`,
  };
}

function errorCode(error: unknown) {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[\w.-]{1,80}$/.test(error.code)
  )
    return error.code;
  return "unknown";
}

type Storage = {
  legacyPrefix: string;
  client: {
    file(key: string): { json(): Promise<unknown> };
    list(options: { prefix: string; maxKeys: number }): Promise<Bun.S3ListObjectsResponse>;
    delete(key: string): Promise<unknown>;
  };
};

export async function readManifest({ client, legacyPrefix }: Storage, key: string) {
  try {
    return await client.file(key).json();
  } catch (error) {
    if (errorCode(error) !== "NoSuchKey") throw error;
    return client.file(legacyPrefix + key).json();
  }
}

// Drain the first page on each pass so retries also handle partial deletes.
export async function cleanupSourcePage({ client, legacyPrefix }: Storage, projectId: string) {
  let remaining = 25;
  for (const base of ["", legacyPrefix]) {
    const prefix = `${base}coding-projects/${projectId}/`;
    let operation = "list";
    try {
      const page = await client.list({ prefix, maxKeys: remaining });
      for (const { key } of page.contents ?? []) {
        operation = "validate";
        if (!key.startsWith(prefix)) throw new Error("Unexpected project object prefix");
        operation = "delete";
        await client.delete(key);
        remaining--;
      }
      if (page.isTruncated || (!base && !remaining)) return false;
    } catch (error) {
      // Avoid raw S3 errors, which may include signed URLs or credentials.
      console.error("Project source cleanup failed", {
        projectId,
        operation,
        prefix,
        name: error instanceof Error ? error.name : "unknown",
        code: errorCode(error),
        retrySeconds: 60,
      });
      throw error;
    }
  }
  return true;
}
