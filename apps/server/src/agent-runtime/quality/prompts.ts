import { RunRecoveryPause } from "../decisions";

// Released versions remain in source so delayed runs can resume after rollback.
export const prompts: Readonly<Record<string, string>> = Object.freeze({
  baseline: "",
  "verify-results-v1":
    "Before claiming a change succeeded, verify the actual tool result. If an operation failed or evidence is missing, describe that outcome and do not claim success.",
});
export function pinnedPrompt(
  saved?: string,
  resumed = false,
  selected = process.env.KATAKU_PROMPT_VERSION,
) {
  const version = saved ?? (resumed ? "baseline" : selected || "baseline");
  if (!Object.hasOwn(prompts, version))
    throw new RunRecoveryPause("operation_mismatch", "Pinned prompt version is unavailable");
  return { version, text: prompts[version] };
}
