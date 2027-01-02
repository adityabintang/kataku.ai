import { LegacyAgentRuntime } from "./legacy";
import { protect } from "./quality/protect";
import { OpenAIAgentRuntime } from "./openai/runtime";
import { configuredRuntimeName, type AgentRuntime, type AgentRuntimeName } from "./runtime";

/** Runtime selection is independent of persistent queue enablement. */
export class AgentRuntimeRegistry {
  private readonly runtimes = new Map<AgentRuntimeName, AgentRuntime>();

  constructor(runtimes: AgentRuntime[] = [new LegacyAgentRuntime(), new OpenAIAgentRuntime()]) {
    for (const runtime of runtimes) {
      if (this.runtimes.has(runtime.name))
        throw new Error(`Duplicate agent runtime: ${runtime.name}`);
      this.runtimes.set(runtime.name, runtime);
    }
  }

  get(name?: string): AgentRuntime {
    const selected = configuredRuntimeName(name);
    const runtime = this.runtimes.get(selected);
    if (!runtime) throw new Error(`Agent runtime is not registered: ${selected}`);
    return protect(runtime);
  }
}
