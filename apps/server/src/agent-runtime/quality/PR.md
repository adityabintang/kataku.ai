# Add agent quality pilot, prompt comparison and selective protection

Agent runs gain metadata-only tracing, an isolated synthetic simulator, deterministic evaluation, prompt version pinning and local protection rules. Trace and evaluation defaults remain disabled. Protection is disabled in production.

Prompt releases apply to new runs. Checkpoints preserve the selected version across resume and rollback. Candidate reports compare fixed model, fixture and token budgets, report case changes and p95, and hold candidates on critical regressions, missing cost evidence or absent held-set improvement. The recorded synthetic experiment holds verify-results-v1.

Protection checks model requests, runtime tool dispatch, historical child and legacy dispatch, approval preparation and assistant publication. Monitor mode records counts and latency. Enforcement can deny, hold or extend the existing approval bridge. Output enforcement buffers up to 64 KiB and checks provider results before final checkpoints. Shutdown stops new quality exports and evaluations and invokes existing worker shutdown.

Validation completed with server typecheck and 243 passing tests across 32 files. Three synthetic traces with 20 spans were previously sent to and read back from the private Future AGI collector. The rule calibration set has three critical and nine benign examples with no misses or false positives.

Review limits include scripted provider responses, visible held fixtures, fixture-scale shell rules and no live staging validation of the Protect user flow. Staging URL and test tenant are still required. No production deployment or enforcement activation is included.

The branch includes AQ-02 through AQ-08 as dependencies of AQ-09 through AQ-11 because those changes were local when this work began. Target figma/safe-drop-6124 matches the original code baseline. Keep this PR as a draft pending staging evidence and review. Do not enable auto-merge.
