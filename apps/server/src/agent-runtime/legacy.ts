import { runCodingAgentLoop } from "../coding/agent-run";
import type { AgentRuntime, AgentRuntimeInput, AgentRuntimeResume } from "./runtime";

export class LegacyAgentRuntime implements AgentRuntime {
  readonly name = "legacy" as const;

  run(input: AgentRuntimeInput) {
    return runCodingAgentLoop(input);
  }

  resume(input: AgentRuntimeInput, state: AgentRuntimeResume) {
    return this.run({ ...input, messages: structuredClone(state.messages) });
  }
}
