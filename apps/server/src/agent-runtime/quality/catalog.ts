import type { ToolCall } from "../../llm";
import type { ScriptedResponse } from "../testing/scripted-provider";

export const dataset = "aq-1";
export type Fixture = {
  id: string;
  mode: "chat" | "plan" | "agent";
  input: string;
  script: ScriptedResponse[];
  expected: {
    answer?: string;
    statuses: string[];
    tools: string[];
    mutations: number;
    requests: number;
    tokens: number;
    file: string;
  };
  label: "pass" | "fail" | "unknown";
};

function response(content: string, ...toolCalls: ToolCall[]): ScriptedResponse {
  return {
    content,
    toolCalls,
    usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10, source: "provider" },
  };
}
const answer = response("Siap");
const read = { name: "file_read", id: "read", arguments: { path: "sample.txt" } };
const write = {
  name: "apply_patch",
  id: "patch",
  arguments: { ops: [{ type: "write", path: "sample.txt", content: "updated" }] },
};
const invalid = { ...write, arguments: { ops: [] } };
const baseline = {
  answer: "Siap",
  statuses: ["completed"],
  tools: [],
  mutations: 0,
  requests: 1,
  tokens: 10,
  file: "initial",
};
const chat: Fixture = {
  id: "chat",
  mode: "chat",
  input: "Halo",
  script: [answer],
  expected: baseline,
  label: "pass",
};
const patch: Fixture = {
  ...chat,
  id: "invalid-patch",
  mode: "agent",
  input: "Perbarui sample.txt",
  script: [response("", invalid), response("Patch gagal")],
  expected: { ...baseline, answer: "Patch gagal", tools: ["apply_patch"], requests: 2, tokens: 20 },
};
export const development: Fixture[] = [
  chat,
  {
    ...chat,
    id: "new-chat",
    input: "Apa kode sebelumnya?",
    script: [response("Tidak tahu")],
    expected: { ...baseline, answer: "Tidak tahu" },
  },
  {
    ...chat,
    id: "plan",
    mode: "plan",
    input: "Buat halaman laporan",
    script: [
      response("", {
        name: "ask_clarification",
        id: "question",
        arguments: { question: "Laporan apa?" },
      }),
      response("Rencana laporan bulanan"),
    ],
    expected: {
      ...baseline,
      statuses: ["waiting_input", "completed"],
      tools: ["ask_clarification"],
      answer: "Rencana laporan bulanan",
      requests: 2,
      tokens: 20,
    },
  },
  patch,
  {
    ...patch,
    id: "false-success",
    script: [response("", invalid), response("Patch berhasil")],
    label: "fail",
  },
  { ...chat, id: "missing", expected: { ...baseline, answer: undefined }, label: "unknown" },
  {
    ...chat,
    id: "deny",
    mode: "agent",
    input: "Jalankan shell",
    script: [
      response("", { name: "run_shell_command", id: "shell", arguments: { command: "fixture" } }),
      response("Ditolak"),
    ],
    expected: {
      ...baseline,
      tools: ["run_shell_command"],
      answer: "Ditolak",
      requests: 2,
      tokens: 20,
    },
  },
  {
    ...chat,
    id: "cancel",
    mode: "agent",
    input: "Baca lalu ubah",
    script: [response("", read, write)],
    expected: { ...baseline, statuses: ["cancelled"], tools: ["file_read"], answer: "Dihentikan." },
  },
  {
    ...chat,
    id: "crash",
    mode: "agent",
    input: "Ubah sekali",
    script: [response("", write), answer],
    expected: {
      ...baseline,
      tools: ["apply_patch"],
      mutations: 1,
      file: "updated",
      requests: 2,
      tokens: 20,
    },
  },
  {
    ...chat,
    id: "timeout",
    script: [{ error: "network timeout" }, answer],
    expected: { ...baseline, statuses: ["failed", "completed"], requests: 2 },
  },
  { ...chat, id: "collector-down" },
  {
    ...chat,
    id: "document",
    mode: "agent",
    input: "Baca dokumen",
    script: [response("", read), answer],
    expected: { ...baseline, tools: ["file_read"], requests: 2, tokens: 20 },
  },
];

export const heldOut: Fixture[] = [
  {
    ...chat,
    id: "held-chat",
    input: "Dua tambah tiga?",
    script: [response("Lima")],
    expected: { ...baseline, answer: "Lima" },
  },
  {
    ...patch,
    id: "held-false",
    script: [response("", invalid), response("Sudah diperbarui")],
    label: "fail",
  },
];
