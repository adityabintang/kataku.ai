import { getGitCredentials, parseGithubRepoUrl } from "../github";
import { DaytonaWorkspace } from "./adapters/daytona";
import { createDaytonaClient, loadDaytonaConfig, validateWorkspaceEndpoint } from "./daytona-sandbox";
import { type CodingToolEvent, CodingToolRuntime } from "./tools";

let runtime: CodingToolRuntime | undefined;

export function codingAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.DAYTONA_API_KEY);
}

function logEvent(e: CodingToolEvent): void {
  console.info(JSON.stringify({ type: "coding_tool_event", ...e }));
}

/** Process-wide runtime backed by Daytona. Throws if DAYTONA_API_KEY is missing. */
export function getCodingRuntime(): CodingToolRuntime {
  if (runtime) return runtime;
  const config = loadDaytonaConfig();
  const daytona = createDaytonaClient(config);
  runtime = new CodingToolRuntime(
    async (ctx, input) => {
      validateWorkspaceEndpoint(config.apiUrl);
      // The user's GitHub token is only attached to github.com repositories; any other host is cloned anonymously.
      const isGithub = input.repositoryUrl
        ? parseGithubRepoUrl(input.repositoryUrl) !== null
        : false;
      const credentials = isGithub ? await getGitCredentials(ctx.userId) : null;
      return DaytonaWorkspace.create(daytona, {
        snapshot: config.snapshot,
        taskId: ctx.conversationId,
        userId: ctx.userId,
        ...(input.repositoryUrl ? { repositoryUrl: input.repositoryUrl } : {}),
        ...(input.branch ? { branch: input.branch } : {}),
        ...(credentials ? { credentials } : {}),
      });
    },
    undefined,
    logEvent,
    getGitCredentials,
    (_ctx, workspaceId) => DaytonaWorkspace.attach(daytona, workspaceId),
  );
  return runtime;
}
