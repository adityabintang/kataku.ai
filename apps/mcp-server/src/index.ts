#!/usr/bin/env bun
import { createInterface } from "node:readline";

const apiUrl = (process.env.KATAKU_API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const apiKey = process.env.KATAKU_API_KEY ?? "";

if (!apiKey) {
  console.error(
    "KATAKU_API_KEY is required. Create one in the dashboard under Pengaturan agent > Koneksi eksternal.",
  );
  process.exit(1);
}

async function handle(message: any): Promise<any | null> {
  if (!message || typeof message !== "object") return null;
  try {
    const res = await fetch(`${apiUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(message),
    });
    if (res.status === 202) return null;
    const data = await res.json().catch(() => null);
    if (data) return data;
    if (message.id === undefined || message.id === null) return null;
    return {
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32603, message: `Upstream error (HTTP ${res.status})` },
    };
  } catch (e) {
    if (message.id === undefined || message.id === null) return null;
    return {
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32603, message: e instanceof Error ? e.message : "Network error" },
    };
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
for await (const line of rl) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  let message: any;
  try {
    message = JSON.parse(trimmed);
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      }) + "\n",
    );
    continue;
  }
  const response = await handle(message);
  if (response) process.stdout.write(JSON.stringify(response) + "\n");
}
