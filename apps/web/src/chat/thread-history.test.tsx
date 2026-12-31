/// <reference types="bun-types" />
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import ChatThread, { type ThreadProps } from "./ChatThread";

function threadProps(): ThreadProps {
  return {
    orgId: "org", agent: { name: "Agent", initials: "A", tone: 0, modelNote: "" },
    messages: Array.from({ length: 100 }, (_, i) => [
      { id: `q${i}`, role: "user", content: `Question ${i}` },
      { id: `a${i}`, role: "assistant", content: `Answer ${i}` },
    ]).flat(),
    runs: [], approvals: [], live: [], skillNames: [], draft: "", sending: false, busy: false,
    decidingId: null, runActionId: null, continuation: null,
    onDecide() {}, onResume() {}, onStopCommand() {}, onOpenArtifact() {},
    onAnswerClarification() {}, onSkipClarification() {},
    onRetry() {}, onEdit() {}, onRestore() {}, onSelectVersion() {},
  };
}

test("long conversations open with the latest 20 turns and an older-history control", () => {
  const html = renderToStaticMarkup(<ChatThread {...threadProps()} />);
  expect(html.match(/data-turn="true"/g)).toHaveLength(20);
  expect(html).toContain("Question 99");
  expect(html).not.toContain("Question 79<");
  expect(html).toContain("Tampilkan pesan sebelumnya (80 giliran)");
});

test("older pending approvals are visible immediately", () => {
  const props = threadProps();
  props.runs = [{ id: "run", status: "waiting", promptMessageId: "q5" }];
  props.approvals = [{ id: "approval", runId: "run", status: "pending", toolName: "command_run" }];
  const html = renderToStaticMarkup(<ChatThread {...props} />);
  expect(html).toContain("Question 5<");
  expect(html).toContain("Setujui dan jalankan");
});

test("short conversations keep all messages", () => {
  const props = threadProps();
  props.messages = props.messages.slice(0, 6);
  const html = renderToStaticMarkup(<ChatThread {...props} />);
  expect(html.match(/data-turn="true"/g)).toHaveLength(3);
  expect(html).not.toContain("Tampilkan pesan sebelumnya");
});
