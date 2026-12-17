# Security policy

tapnote's daemon passes notes to an AI agent that can edit your code, so anything that lets an untrusted party add or change notes is a security issue.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private vulnerability reporting (Security → Report a vulnerability) on this repository. We aim to reply within 7 days.

## Built-in protections

- The daemon listens on `127.0.0.1` only.
- Requests must be addressed to `localhost`, `127.0.0.1` or `[::1]`, which blocks DNS rebinding.
- Every API call needs a random per-session token, stored in the git-ignored `.tapnote/runtime.json`.
- Browser requests are refused unless their origin is listed in `allowedOrigins` in `.tapnote/config.json`.
- Live app previews are restricted to configured HTTP(S) origins. Only allow trusted development servers. The preview frame lets the app open popups (needed for Google and other OAuth sign-in), and those popups run without the frame's sandbox. Redesign drafts are pages of your own app and run with scripts in the Inbox. Deleting a redesign note removes the files listed in its `drafts.json`, but only regular files inside a `tapnote-draft` folder of the project. The local dashboard uses a bearer token and same-origin browser checks for screen access. Device pairing grants no ADB access.
- Route previews use a separate frame on an allowed local development origin. Use only trusted development servers with safe page loads. A frame can share browser storage with that origin. Scan routes saves visible page content in the project screenshot cache. A Flutter scan gallery should use local fixtures and start before production services are initialized.
- Dashboard worker controls, MCP registration and USB reverse have the same local dashboard checks. Worker names select commands from the startup configuration. Check that configuration and queued requests before starting a worker, particularly in a checkout from another person. MCP registration writes machine-specific paths to project files, without embedding the daemon token.
- Codex Auto processes current and future queued notes until stopped or disconnected. Only enable it for a trusted project and trusted note sources. It requests workspace-write sandboxing, rejects interactive approval requests and uses the signed-in Codex account. Review changes after interruptions, including the 45-minute turn timeout. On Windows, a standalone Codex installation under `%LOCALAPPDATA%\tapnote\codex\node_modules\@openai\codex` takes precedence over PATH.
- Starting Android preview exposes the whole selected screen to the dashboard until stopped or hidden. Frames are served with caching disabled and are not saved by the daemon. Submitted screenshot attachments are saved with the note. Control mode sends real device input, including taps, swipes and Back.
- tapnote never commits, pushes or changes git state.

## Background mode

`tapnote run` starts your agent in a mode where it edits files without asking, for example `claude -p --permission-mode acceptEdits`. Only use it on projects where you review changes before committing.
