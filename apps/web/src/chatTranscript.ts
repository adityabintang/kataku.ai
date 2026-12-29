export type TranscriptMessage = {
  id: string;
  role: string;
  createdAt?: string;
};

export type TranscriptRun = {
  id: string;
  createdAt?: string;
  assistantMessageId?: string | null;
  promptMessageId?: string | null;
};

export type TranscriptApproval = {
  id: string;
  createdAt?: string;
  status?: string;
  runId?: string | null;
};

const timeOf = (value?: string): number => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * Anchors coding runs and approval cards to the turn that produced them.
 * Runs linked to an assistant or prompt message win, then approvals follow their run; everything else is placed in the
 * turn open at its timestamp, so older work never sinks below newer bubbles.
 */
export function groupTranscript<TMsg extends TranscriptMessage, TRun extends TranscriptRun, TApproval extends TranscriptApproval>(
  messages: TMsg[],
  runs: TRun[],
  approvals: TApproval[],
): { turns: { key: string; messages: TMsg[]; runs: TRun[]; approvals: TApproval[] }[]; trailingRuns: TRun[]; trailingApprovals: TApproval[] } {
  const turns: { key: string; messages: TMsg[]; runs: TRun[]; approvals: TApproval[] }[] = [];
  let current: (typeof turns)[number] | null = null;
  const byAssistantId = new Map<string, (typeof turns)[number]>();
  for (const message of messages) {
    if (message.role === "user" || !current) {
      current = { key: `turn-${message.id}`, messages: [], runs: [], approvals: [] };
      turns.push(current);
    }
    current.messages.push(message);
    byAssistantId.set(message.id, current);
  }

  const trailingRuns: TRun[] = [];
  for (const run of runs) {
    const linked = (run.assistantMessageId ? byAssistantId.get(run.assistantMessageId) : undefined) ??
      (run.promptMessageId ? byAssistantId.get(run.promptMessageId) : undefined);
    if (linked) {
      linked.runs.push(run);
      continue;
    }
    const at = timeOf(run.createdAt);
    const target = [...turns].reverse().find((turn) => timeOf(turn.messages[0]?.createdAt) <= at) ?? turns[turns.length - 1];
    if (target) target.runs.push(run);
    else trailingRuns.push(run);
  }

  const trailingApprovals: TApproval[] = [];
  for (const approval of approvals) {
    const at = timeOf(approval.createdAt);
    const target = turns.find((turn) => turn.runs.some((run) => run.id === approval.runId)) ??
      [...turns].reverse().find((turn) => timeOf(turn.messages[0]?.createdAt) <= at) ?? turns[turns.length - 1];
    if (target) target.approvals.push(approval);
    else trailingApprovals.push(approval);
  }

  for (const turn of turns) {
    turn.runs.sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
    turn.approvals.sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  }
  return { turns, trailingRuns, trailingApprovals };
}
