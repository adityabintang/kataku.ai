/** Real provider check. Reads configured credentials, sends only fixed fixture data, and never writes application rows. */
import assert from "node:assert/strict";
import { Agent, tool } from "@openai/agents";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "../../crypto";
import { sql } from "../../db";
import { registry } from "../../llm";
import { classifyProviderFailure } from "../retry";
import { KatakuModel } from "./model";
import { createSdkRunner } from "./runner";

let failed = false;
let unverified = false;
try {
  for (const provider of ["openai", "custom"]) {
    if (process.env.AGENT_SDK_SMOKE_PROVIDER && process.env.AGENT_SDK_SMOKE_PROVIDER !== provider) continue;
    const [stored] = await sql<
      {
        model_config: { provider: string; model: string; baseUrl?: string };
        encrypted_key: string;
      }[]
    >`
      SELECT a.model_config, credential.encrypted_key
      FROM agents a
      JOIN LATERAL (
        SELECT encrypted_key FROM llm_credentials k
        WHERE k.organization_id=a.organization_id AND k.provider=${provider}
          AND (k.agent_id=a.id OR k.agent_id IS NULL)
        ORDER BY (k.agent_id IS NULL), k.created_at DESC LIMIT 1
      ) credential ON true
      WHERE a.model_config->>'provider'=${provider}
        AND length(a.model_config->>'model')>0
        AND (${process.env.AGENT_SDK_SMOKE_AGENT_ID ?? ""}='' OR a.id::text=${process.env.AGENT_SDK_SMOKE_AGENT_ID ?? ""})
      ORDER BY a.created_at DESC LIMIT 1`;
    const suppliedKey = provider === "custom" ? process.env.AGENT_SDK_SMOKE_CUSTOM_KEY : undefined;
    if (suppliedKey) {
      assert.ok(process.env.AGENT_SDK_SMOKE_CUSTOM_MODEL, "Custom smoke model is required");
      assert.ok(process.env.AGENT_SDK_SMOKE_CUSTOM_URL, "Custom smoke URL is required");
      assert.equal(new URL(process.env.AGENT_SDK_SMOKE_CUSTOM_URL!).protocol, "https:");
    }
    const configured = suppliedKey ? {
      model_config: { provider: "custom", model: process.env.AGENT_SDK_SMOKE_CUSTOM_MODEL!,
        baseUrl: process.env.AGENT_SDK_SMOKE_CUSTOM_URL! },
      encrypted_key: encryptSecret(suppliedKey),
    } : stored;
    if (!configured) {
      unverified = true;
      console.log(
        JSON.stringify({
          provider,
          status: "not_configured",
          note: "Real provider acceptance remains unverified",
        }),
      );
      continue;
    }
    try {
      let pings = 0;
      let textEvents = 0;
      let reasoningEvents = 0;
      const usage: string[] = [];
      const model = new KatakuModel({
        provider: registry.get(provider),
        apiKey: decryptSecret(configured.encrypted_key),
        model: configured.model_config.model,
        baseUrl: configured.model_config.baseUrl,
        onResult: async (result) => {
          usage.push(result.usage!.source);
        },
      });
      const agent = new Agent({
        name: "Kataku SDK provider acceptance fixture",
        model,
        tools: [
          tool({
            name: "ping",
            description: "Return a harmless fixture acknowledgement.",
            parameters: z.object({}),
            execute: async () => {
              pings++;
              return "fixture acknowledged";
            },
          }),
        ],
      });
      const runner = createSdkRunner();
      assert.equal(runner.config.tracingDisabled, true, "Live smoke requires tracing disabled");
      const stream = await runner.run(
        agent,
        "Call ping exactly once, then answer with OK. This is an integration test; do not perform other actions.",
        {
          stream: true,
          maxTurns: 3,
          signal: AbortSignal.timeout(45_000),
        },
      );
      for await (const event of stream) {
        if (event.type !== "raw_model_stream_event") continue;
        if (event.data.type === "output_text_delta") textEvents++;
        if (event.data.type === "model" && event.data.event?.type === "kataku.reasoning_delta")
          reasoningEvents++;
      }
      await stream.completed;
      assert.equal(pings, 1, "Provider must call the fixture tool once");
      assert.ok(typeof stream.finalOutput === "string" && stream.finalOutput.trim());
      assert.ok(textEvents > 0);
      assert.equal(usage.length, 2, "Exactly one accounting record per model request");
      console.log(
        JSON.stringify({ provider, status: "passed", pings, textEvents, reasoningEvents, usage }),
      );
    } catch (error) {
      failed = true;
      // Never print provider response bodies, keys, endpoints or customer data.
      console.error(
        JSON.stringify({
          provider,
          status: "failed",
          failureCode: classifyProviderFailure(error).code,
          errorType: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  }
} finally {
  await sql.end();
}
if (failed) process.exitCode = 1;
else if (unverified) process.exitCode = 2;
