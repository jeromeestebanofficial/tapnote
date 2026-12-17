# Roadmap

tapnote is built in phases. Each phase ships something usable and tested on its own.

| Phase | Scope | Status |
|---|---|---|
| **1. Core** | Monorepo, `tapnote` CLI, daemon with token auth, file-based queue with auto-next, MCP server (Claude Code, Codex, any MCP agent), background runner (`claude -p`, `codex exec`), `init` with stack detection | ✅ Done |
| **2. Web adapter + Inbox** | Right-click overlay for React, Vue, Svelte and plain HTML. Maps each element to its source component. Screenshot capture. Vite and Next.js plugins. Inbox UI served by the daemon (queued, working, needs answer, done) | Done |
| **3. Flow Studio** | Canvas to draw pages and links in `flow.json`. Records links automatically while you navigate. Scans routes (React Router, Next.js, go_router). Mermaid and Markdown export | Done |
| **4. Flutter adapter** | Dart package with inspector locations, two-finger hold, bubble and six-digit pairing. Android emulator trial complete. Shake and QR pairing remain open. | Core working |
| **5. React Native + screenshot mode** | React Native and Expo package, navigation visits and Inbox screenshot cropping for any app. | Android Expo and Edge verified. iOS and optional native capture untested. |
| **5.2. Live App Studio** | Interactive web preview, viewport controls, element picker, Android screen and controls, annotations, split previews, live status, Flow recording and shared queue | Verified in Edge with an Android emulator. Physical device trial pending. |
| **5.3. Proof** | Before and after picture of each finished web note, with the clicks that led to the element replayed, and each done note re-checked after later notes with a Broken warning (element memory) (done). Next: undo a single note from file snapshots | In progress |
| **6. Release** | Docs site, demo GIF, example apps, npm and pub.dev publishing | Planned |

## Decisions so far

- **One tool, one shared `flow.json`.** In-app notes can create links on the flow map, and agents read the map before changing code.
- **Agent-agnostic.** MCP is the common interface. Command-line agents are supported through configurable worker commands.
- **The queue runs one note at a time and starts the next automatically.** Two agents editing the same files would conflict.
- **Unclear notes don't block the queue.** The agent asks, the note waits for the developer, and the queue moves on. An answered note goes back to the front.
- **No git actions.** tapnote never commits, pushes or branches. The developer reviews and commits.
- **Touch screens** support a two-finger long press and a floating bubble. Shake-to-pick is still a proposal.
