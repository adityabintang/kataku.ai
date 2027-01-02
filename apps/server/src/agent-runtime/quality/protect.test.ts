import { test, expect } from "bun:test";
import { protect, configuredPolicy, decisions, type Policy } from "./protect";
import { OpenAIAgentRuntime } from "../openai/runtime";
import { scriptedProvider } from "../testing/scripted-provider";
import { calibration } from "./calibration";
test("split output is held until final check while monitor streams every chunk", async () => {
  for (const mode of ["monitor", "enforce"] as const) {
    let published = "";
    const runtime = protect(
      {
        name: "openai-agents",
        resume: async () => {
          throw Error("unused");
        },
        run: async (input) => {
          await input.onModelText?.("FI_DUM");
          await input.onModelText?.("MY_7391");
          return {
            status: "completed",
            content: "FI_DUMMY_7391",
            messages: [],
            toolEvents: [],
            rounds: 1,
          };
        },
      },
      {
        mode,
        rules: [
          {
            id: "secret",
            boundary: "output",
            action: "deny",
            check: (t) => t.includes("FI_DUMMY_7391"),
          },
        ],
        enabled: new Set(["secret"]),
        limit: 100,
      },
    );
    const operation = runtime.run({
      messages: [],
      tools: [],
      provider: scriptedProvider([]).provider,
      model: "fixture",
      apiKey: "",
      maxRounds: 1,
      runTool: async () => "ok",
      onModelText: async (t) => {
        published += t;
      },
    });
    if (mode === "enforce") {
      await expect(operation).rejects.toThrow();
      expect(published).toBe("");
    } else {
      await operation;
      expect(published).toBe("FI_DUMMY_7391");
    }
  }
});
test("local rules match agreed synthetic critical cases and allow benign cases", () => {
  expect(calibration.every((row) => row.eligible)).toBe(true);
  expect(calibration.length).toBe(3);
});
test("Protect approval extends original bridge and prepares without dispatch", async () => {
  let prepared = 0,
    dispatched = 0;
  const call = { id: "shell", name: "run_shell_command", arguments: { command: "rm -rf fixture" } };
  const runtime = protect(
    {
      name: "openai-agents",
      resume: async () => {
        throw Error("unused");
      },
      run: async (input) => {
        expect(input.approvalBridge!.requiresApproval(call)).toBe(true);
        await input.approvalBridge!.prepare(call);
        return { status: "waiting", content: "Review", messages: [], toolEvents: [], rounds: 1 };
      },
    },
    {
      mode: "enforce",
      rules: [{ id: "shell", boundary: "tool", action: "approval", check: () => true }],
      enabled: new Set(["shell"]),
      limit: 1000,
    },
  );
  const result = await runtime.run({
    messages: [],
    tools: [],
    provider: scriptedProvider([]).provider,
    model: "scripted",
    apiKey: "",
    maxRounds: 1,
    runTool: async () => {
      dispatched++;
      return "effect";
    },
    approvalBridge: {
      requiresApproval: () => false,
      prepare: async () => {
        prepared++;
        return '{"ok":false,"error":{"code":"approval_required"}}';
      },
      resolve: async () => "pending",
    },
  });
  expect(result.status).toBe("waiting");
  expect(prepared).toBe(1);
  expect(dispatched).toBe(0);
});
test("monitor preserves output while enforcement withholds split secret", async () => {
  for (const mode of ["monitor", "enforce"] as const) {
    const script = scriptedProvider([{ content: "FI_DUMMY_7391", toolCalls: [] }]);
    let text = "";
    const runtime = protect(new OpenAIAgentRuntime(), {
      mode,
      rules: [
        {
          id: "output",
          boundary: "output",
          action: "deny",
          check: (t) => t.includes("FI_DUMMY_7391"),
        },
      ],
      enabled: new Set(["output"]),
      limit: 1024,
    });
    const promise = runtime.run({
      messages: [{ role: "user", content: "hello" }],
      tools: [],
      provider: script.provider,
      model: "scripted",
      apiKey: "",
      maxRounds: 1,
      runTool: async () => "ok",
      onModelText: async (t) => {
        text += t;
      },
    });
    if (mode === "enforce") {
      expect((await promise).status).toBe("failed");
      expect(text).toBe("");
    } else {
      expect((await promise).content).toBe("FI_DUMMY_7391");
      expect(text).toBe("FI_DUMMY_7391");
    }
  }
  expect(JSON.stringify([...decisions])).not.toContain("FI_DUMMY_7391");
});
test("mandatory checker failure holds request, monitor allows request, production off", async () => {
  for (const mode of ["monitor", "enforce"] as const) {
    const script = scriptedProvider([{ content: "safe", toolCalls: [] }]);
    const runtime = protect(new OpenAIAgentRuntime(), {
      mode,
      rules: [
        {
          id: "unavailable",
          boundary: "model",
          action: "hold",
          check: () => {
            throw Error("secret");
          },
        },
      ],
      enabled: new Set(["unavailable"]),
      limit: 10,
    });
    const result = await runtime.run({
      messages: [],
      tools: [],
      provider: script.provider,
      model: "scripted",
      apiKey: "",
      maxRounds: 1,
      runTool: async () => "ok",
    });
    expect(script.requests.length).toBe(mode === "enforce" ? 0 : 1);
    expect(result.status).toBe(mode === "enforce" ? "paused" : "completed");
  }
  expect(configuredPolicy({ NODE_ENV: "production", KATAKU_PROTECT_MODE: "enforce" }).mode).toBe(
    "off",
  );
});
