---
name: Workspace panel UX
description: Persistent expectations for sidebar visibility and project-panel resizing in Kataku's workspace.
---

The user expects a clear open/close trigger for the left sidebar and a right project panel that can resize through all available width without a fixed maximum.

**Why:** the earlier merged layout did not make those controls clear enough in the user-facing experience.

**How to apply:** Keep the left sidebar's state control easy to find in both open and collapsed states. Calculate the right panel's expansion from the available viewport space rather than a hard-coded width cap.
