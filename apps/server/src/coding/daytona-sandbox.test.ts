import { expect, test } from "bun:test";
import { ambiguousMutationResult } from "../agent-runtime/decisions";
import { loadDaytonaConfig, validateWorkspaceEndpoint } from "./daytona-sandbox";
import { CodingToolRuntime } from "./tools";

const ctx = { orgId: "org", userId: "user", conversationId: "chat", agentId: "agent" };

test("coding accepts its default and custom Daytona endpoints", () => {
  const config = loadDaytonaConfig({ DAYTONA_API_KEY: "test" });
  expect(config.apiUrl).toBe("https://app.daytona.io/api");
  validateWorkspaceEndpoint(config.apiUrl);
  validateWorkspaceEndpoint("https://daytona.example.org/");
});

test.each(["https://api.daytona.com", "https://api.daytona.com/"])(
  "workspace_create rejects %s before dispatch with a definitive tool result",
  async (url) => {
    const runtime = new CodingToolRuntime(async () => {
      validateWorkspaceEndpoint(url);
      throw new Error("unexpected dispatch");
    });
    const name = "workspace_create";
    const output = await runtime.run(name, {}, ctx);
    expect(JSON.parse(output).error.code).toBe("invalid_input");
    expect(ambiguousMutationResult({ name }, output)).toBe(false);
  },
);
