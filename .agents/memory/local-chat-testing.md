---
name: Testing chat without provider keys
description: How to run the chat end to end in a browser without provider keys
---

The whole chat can be exercised locally: run a throwaway Postgres, start the server with a random base64 32-byte `ENCRYPTION_KEY`, and point an agent at a small scripted OpenAI-compatible server through its custom base URL.

**Why:** unit and smoke tests alone missed real UI, timing and retry bugs, and real provider keys may not be available.

**How to apply:** for chat or agent-run changes, test both paths (with and without `AGENT_PERSISTENT_ENABLED` plus the worker). Also script a provider that fails once and then succeeds. Sandbox, commit and web preview need a real Daytona key.

**Browser checks:** throwaway Postgres here needs `-k /tmp` (the default socket directory is missing). `smoke:chat` also drives Chromium when `CHAT_SMOKE_BROWSER` is set and the web app is built. Select a conversation immediately when it appears during initial dashboard loading; do not add settle delays, so the browser smoke covers late initial responses replacing the selected conversation's pending question.
