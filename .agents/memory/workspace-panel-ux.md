---
name: Workspace and question UX
description: Persistent expectations for panel resizing and background clarification behavior in Kataku's workspace.
---

The user expects a clear open/close trigger for the left sidebar and a right project panel that can resize through all available width without a fixed maximum.

When a clarification is sent to the background, the run stays waiting for the user's answer. The user can switch chats and return to answer it.

**Why:** the user said earlier panel controls did not feel clear, and clarified that background questions should wait rather than continue without an answer.

**How to apply:** Keep the left sidebar's state control easy to find in both open and collapsed states. Calculate the right panel's expansion from the available viewport space rather than a hard-coded width cap. Preserve unanswered clarification runs when the user changes conversations.
