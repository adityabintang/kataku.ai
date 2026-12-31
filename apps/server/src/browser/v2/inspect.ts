import { createBrowserV2Client, browserV2Failure } from "./client";
const { client, close } = createBrowserV2Client();
try {
  const key = await client.currentApiKey();
  console.log(
    JSON.stringify({
      sdk: "2.24.0",
      projectId: key.projectId,
      projectName: key.context.projectName,
      organizationName: key.context.orgName,
      permissions: key.projectPermissions,
      expiresAt: key.expiresAt ?? null,
    }),
  );
} catch (error) {
  console.error(JSON.stringify(browserV2Failure(error)));
  process.exitCode = 1;
} finally {
  await close();
}
