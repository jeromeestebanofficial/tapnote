# tapnote

[![CI](https://github.com/jeromeestebanofficial/tapnote/actions/workflows/ci.yml/badge.svg)](https://github.com/jeromeestebanofficial/tapnote/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tapnote.svg)](https://www.npmjs.com/package/tapnote)
[![pub.dev](https://img.shields.io/pub/v/tapnote_flutter.svg)](https://pub.dev/packages/tapnote_flutter)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Point at any element in your running app, say what should happen, and your AI coding agent builds it.**

tapnote runs next to your app while you develop. You right-click a button (or long-press it on a phone), write a note like *"ask for confirmation before charging the card"*, and the note joins a queue. Claude Code, Codex or another agent works through the queue one note at a time, with the exact component, file and line attached. When one note is done, it starts the next.

tapnote also keeps a **flow map** of your app (`.tapnote/flow.json`): which pages exist and how users move between them. Your agent reads it before changing code, so every change fits the flow you agreed on.

> **Early release (v0.1).** The CLI, daemon, MCP server, background runner, Inbox and Flow Studio are stable enough for daily use. Expect breaking changes before 1.0. See the [roadmap](docs/ROADMAP.md) and [changelog](CHANGELOG.md).

## Packages

| Package | Registry | What it is |
|---|---|---|
| [`tapnote`](packages/tapnote) | [npm](https://www.npmjs.com/package/tapnote) | CLI, daemon, MCP server, background runner and the web dashboard |
| [`@tapnote/web`](packages/adapter-web) | [npm](https://www.npmjs.com/package/@tapnote/web) | Vite plugin, Next.js helper and Babel plugin for web apps |
| [`@tapnote/react-native`](packages/adapter-react-native) | [npm](https://www.npmjs.com/package/@tapnote/react-native) | Picker for React Native and Expo development builds |
| [`tapnote_flutter`](packages/tapnote_flutter) | [pub.dev](https://pub.dev/packages/tapnote_flutter) | Picker for Flutter debug builds |

---

## How it works

```
 Your app (dev mode)            Your computer                        Your AI agent
┌────────────────────┐   ┌──────────────────────────────┐   ┌────────────────────┐
│ tapnote adapter    │──▶│ tapnote daemon (npx tapnote) │◀─▶│ Claude Code        │
│ right-click / tap  │   │  • note queue, auto-next     │MCP│ Codex              │
│ element + file:line│   │  • .tapnote/flow.json        │or │ any MCP agent      │
│ + screenshot       │   │  • localhost only, token auth│CLI│                    │
└────────────────────┘   └──────────────────────────────┘   └────────────────────┘
```

Everything stays on your machine. tapnote never commits or pushes. You stay in charge of git.

## Requirements

- Node.js 22 or newer
- An AI coding agent: [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex CLI](https://github.com/openai/codex), or any agent that supports MCP

## Getting started

**1. Set up tapnote in your project** (once)

```bash
cd my-app
npx tapnote init
```

This creates a `.tapnote/` folder and detects your stack (React, Next.js, Vue, Svelte, Flutter, React Native, Expo, Swift, Android).

**2. Connect your agent** (once per agent)

```bash
claude mcp add tapnote -- npx tapnote mcp
codex mcp add tapnote -- npx tapnote mcp
```

**3. Every day, run three things**

```bash
npm run dev        # your app, as usual (or flutter run, npx expo start…)
npx tapnote        # the tapnote daemon
claude             # then say: "work through the tapnote queue"
```

Or let tapnote start your app for you. Turn on **autorun** once per project:

```bash
npx tapnote autorun on   # Flutter, Vite or Next.js apps
```

From then on, `npx tapnote` starts your dev server, opens **Live app** in your browser with the running app inside, and adds the pages it finds in your routes to **Flow**. The terminal tells you when the app is ready, or why it stopped. Skip it once with `npx tapnote --no-run-project`, or turn it off with `npx tapnote autorun off`. The setting is saved in your user profile, not in the project, because it runs the project's dev script: a repository you clone can never turn it on for you. Set `BROWSER=none` to print the link instead of opening a tab.

**4. Leave notes**

Open the **Inbox** in your browser with `npx tapnote open` (or click the Inbox link that `npx tapnote` prints). It shows every note live: what is queued, what the agent is doing right now, questions waiting for you and what changed. You can add notes, answer questions, reorder, retry and delete there.

**In your web app** (React, Vue, Svelte or plain HTML), add the Vite plugin from [`@tapnote/web`](packages/adapter-web/README.md):

```js
// vite.config.js
import { tapnote } from '@tapnote/web/vite';
export default { plugins: [tapnote() /* , react(), vue(), … */] };
```

Then hold **Alt and right-click** any element in your running app (or click the yellow bubble), write what should happen and press **Ctrl + Enter**. The note carries the component name, the source file and line, a CSS selector and a screenshot. Next.js and other setups: see the [`@tapnote/web` README](packages/adapter-web/README.md).

**In your Flutter app**, add [`tapnote_flutter`](packages/tapnote_flutter/README.md) and wrap the app in debug builds:

```dart
MaterialApp(builder: (context, child) => Tapnote(child: child!), ...)
```

Pair once per device: run `npx tapnote pair` (or click **Devices** in the Inbox) and type the code in the app. The same dialog lists paired devices and removes them. Then tap the yellow bubble (or long-press with two fingers, or Alt+Shift+T on a desktop) and tap any widget. The note carries the widget, its file and line, the page and a screenshot. Phones on USB: `npx tapnote android`; phones on Wi-Fi: `npx tapnote start --lan`.

**In React Native or Expo**, wrap your app in [`<Tapnote>`](packages/adapter-react-native/README.md), tap the bubble and enter a pairing code from **Devices**. Tap the bubble again to pick an element.

**For any other app**, choose **+ Screenshot** in the Inbox or paste an image into the note. Drag a box and choose **Attach**. The browser sends only the selected region when you submit the note. Add the source file or component manually if you know it.

You can also add notes from the terminal:

```bash
npx tapnote add "Ask for confirmation before charging the card" --file src/Order.tsx:88 --component PayButton
npx tapnote add "Add a Split bill button" --next      # put it at the front of the queue
```

Your agent picks them up one by one. If a note is unclear, the agent asks instead of guessing. The note waits for your answer and the queue keeps moving:

```bash
npx tapnote list
npx tapnote reply 12 "Use a dialog, not a bottom sheet"
```

## Live App Studio

Start the daemon, run `tapnote open` and choose **Live app**. The queue beside the preview is the same Inbox, including replies, filters and drafts. **Split** shows web and Android together. Narrow screens put the queue below the previews.

### Web

**Browser** fills the viewer at native size. **Show queue** brings back the sidebar. Use **Full window** for more room and **Exit full window** to return. Desktop, Tablet and Mobile keep their fixed viewport sizes.

Use **−** and **+** beside the viewport options to zoom the running project. Click the percentage to reset to 100% in Browser or fit a device preview to the viewer. Scroll to reach the edges of a magnified device preview. Changing viewport resets the zoom.

Right-click an element or use **Pick element**. Drag the note by its heading to move it out of the way. Choose **Frontend** for layout and interaction details, **Backend** for API, data and permission requirements, or **Full stack** for both. Describe how to verify the result in **Acceptance criteria**. Optional details and test requests go to the coding worker as part of the note. Review the screenshot before sending. Flutter widget crops are opt-in when available.

On Windows open **Open tapnote.cmd**, browse to a trusted project folder and click **Run project**. In an existing dashboard use **Live app → Run project**. This executes local build scripts on your computer. No agent prompt is required. The runner looks for Flutter or a Vite / Next.js npm dev script at the root or under `app`, `web` or `frontend`. Install the project's toolchain and dependencies first.

Tapnote uses the first configured local HTTP origin on a nonprivileged port. Projects with no configured origins get a temporary loopback origin while the server runs. **Stop** only stops a server Tapnote launched. An existing external server keeps its own reload controls. **Auto-refresh** batches edits in watched source directories and waits for running notes to finish. Flutter previews reload after a successful rebuild. Turn it off to avoid losing unsaved input during edits.

For a manually started server, follow these steps.

1. Start your dev server with [@tapnote/web](packages/adapter-web/README.md). If needed, add its exact origin (for example `http://localhost:5173`) to `allowedOrigins` in `.tapnote/config.json`. Reload the dashboard after adding an origin.
2. Choose the address and click **Open**. Use **Desktop**, **Tablet** or **Mobile** to change the app's CSS viewport. These sizes use the current browser engine.
3. Once connected, right-click an element or choose **Pick element** and click it. Write your note and send it. The overlay includes source information when available.

Switching to Inbox, Flow or Android keeps the same web preview loaded, including its current route, scroll position and unsent form input. Live App remembers the last allowed URL per project in this browser, including navigation reported by the overlay. Reloading the dashboard or reopening it at the same address restores that route in a fresh preview. **Close** forgets it. Removing the origin from the allowlist or losing dashboard authorization also unloads the preview.

If the app blocks framing, use its own browser tab with the overlay. An app without the overlay can still be previewed if it allows framing.

### Android

Install Android SDK platform-tools and set `ANDROID_HOME` or put `adb` on PATH. Start an emulator or connect a phone and authorize USB debugging. Choose **Android → Refresh**, select the device and press **Start**. This shares the entire screen, including notifications, with the local dashboard.

- In **Annotate**, drag a box to select a region or click to select the full screen. Review the crop, attach it and submit the note. You can add a file or component before sending.
- In **Control**, clicks, swipes and **Back** operate the selected device. The preview refreshes through periodic screenshots, so allow time for updates.
- **Stop**, leaving the Android preview or hiding the dashboard tab clears the live screen. Attached drafts remain until removed or submitted.

**Record flow** shares the Flow tab's switch. Navigation between matching routes in `.tapnote/flow.json` is recorded through the web overlay or a paired Flutter or React Native adapter. ADB alone supplies pixels and input. For native source locations, use the adapter's picker inside the running app.

### Flow canvas

**Scan routes** discovers source routes and captures previews through a separate local frame. Start your development server and choose **Flow → Scan routes**. Tapnote uses the selected local Live App origin or the first allowed local origin. Progress shows captured pages and component links. Hover over the result for skipped routes. Select a page to reveal shared sidebar and back links. A scan runs independently of passive recording and replaces the captured page images. Cancel ends the scan and retains completed images.

For web apps with the overlay, the scanner visits concrete local paths and measures visible links and elements marked with `data-tapnote-to="/destination"`. Use a development environment with safe GET routes. Redirects, dynamic routes without samples, JavaScript-only handlers and hidden or off-screen components can require manual wiring.

For Flutter web, use `package:tapnote_flutter/scan.dart` in a debug-only branch before initializing production services. When `TapnoteScan.requested` is true, mount `TapnoteScan` with your app package name, a sample router and local fixture data. Keep widget creation tracking on. Reuse the app's own route definitions in the gallery so nested pages are found too.

After refreshing your debug build, click **Scan routes**. Tapnote matches rendered controls to the Dart code that created them. It recognizes navigation calls such as `context.go('/menu')`, `context.pushNamed('receipt')`, simple route arguments and unambiguous local methods. A custom widget can wrap a button or gesture detector. The scan measures its position without executing the callback. Select a link to see whether it came from Dart code. Computed paths, role-dependent actions and controls inside unopened dialogs can still need an explicit `linkFor` override or a manual wire.

Scan routes first. With **Record flow & previews** on, visit pages in **Live App** using the web overlay or Flutter debug web bridge. The latest snapshot of each recognized page is stored locally in `.tapnote/shots/flow/`. Treat these images as sensitive. They can include visible app data. Turn recording off before viewing private content. Select a card to replace or remove a preview.

Drag empty space to pan, scroll to zoom around the pointer, and use **Fit** to find the whole map. Drag a header to move a card. **Arrange** replaces the current layout with a grid. Drag from a button in a preview to its destination card and name the trigger. To adjust a wire, select its label, choose **Move component pin** or **Pin to component**, then click the source component. Pin positions are relative to the captured screen. After a responsive layout change, revisit the link or adjust the pin.

## Run without typing commands on Windows

In a built checkout, double-click **Open tapnote.cmd**. Browse to the project folder and choose **Start or open**. A new project gets a `.tapnote` folder. Port and LAN options apply when starting a new daemon. Leave its window open while you work. Opening an existing project uses its running daemon.

Select **Agents** in the dashboard header. The status shows whether someone is taking notes. An idle MCP session can be connected without requesting work.

For automatic Codex edits, select **Agents → MCP connections → Codex → Connect & auto-run**. If a dashboard worker is listening, choose **Switch to Codex Auto**. Review the project and queue, then confirm once. A signed-in Codex CLI with app-server support is required. Tapnote starts a dedicated MCP session without reopening your editor or sending prompts to a chat.

Wait for **Listening**, then add notes in Live App. Each queued note starts a Codex turn using your account. Idle listening uses no model turns. Check the Inbox for results or **Needs answer**. Closing the browser leaves the listener running.

Enable **Reconnect and listen when Tapnote starts for this project** once to start Codex Auto on future daemon launches, even without a browser. The setting is local to your user profile and project folder. Uncheck it to keep listening just for this run. **Stop Codex Auto** disconnects and turns off automatic startup.

- **Background worker** lets you choose Claude Code, Codex or a configured worker. Check the project, command and queue before pressing **Start worker**. Use **Run one note** for one request, or **Keep listening** until stopped. Hide terminal output keeps the Inbox log available. Stop affects only the dashboard's own worker. Interrupted runs may already have changed files, so review before retrying.
- For manual chat sessions, **Connect Claude Code** adds tapnote to the project's `.mcp.json`. **Register for Codex chat** adds it to `.codex/config.toml`. The entries use absolute paths to this build. Keep them local to this machine. Reopen the trusted project in your agent and approve MCP if prompted. Use **Copy agent prompt** to ask it to take the queue. For other clients use **Copy MCP JSON**. The dashboard shows the client after it completes the MCP handshake.
- **Project tools** previews the route scan without saving, opens device pairing and management, enables ADB reverse on a selected Android device and opens another dashboard. Use **Flow** to apply a scan or download Mermaid and Markdown. **Inbox** supports filtering, replies, requeue, removal, priority, page and destination. Pause and resume are in the header.

The header shows background work and MCP activity separately. Open **Agents → MCP connections** to see each client and the time since its last signal. **Registered · offline** means the project has a configuration entry. **Connected · idle** means the client has opened a session. **Listening** means a request for the next note is pending. **Working** shows the note number held by that session. Multiple sessions with the same name are tracked separately. Status refreshes every three seconds while visible.

Worker startup is explicit. An open dashboard alone does not start a paid agent. If a run reaches an account limit or fails, read **Needs answer** before requeueing.

## Two ways to run your agent

| | **Open session** (recommended) | **Background** |
|---|---|---|
| Start | `claude`, then *"work through the tapnote queue"* | `npx tapnote run` (or `--worker codex`) |
| How | One agent session keeps calling `next_note` | A fresh `claude -p` / `codex exec` process per note |
| Best for | Watching and steering each change | Leaving it to work while you test |
| Note | Long sessions grow; restart it now and then | The agent edits without asking. Review the changes in git. |

The background worker commands live in `.tapnote/config.json` and can be changed or extended:

```json
{
  "port": 4711,
  "autoRun": true,
  "worker": "claude",
  "workers": {
    "claude": { "command": "claude", "args": ["-p", "--permission-mode", "acceptEdits"] },
    "codex": { "command": "codex", "args": ["exec", "--sandbox", "workspace-write", "-"] }
  },
  "allowedOrigins": []
}
```

The note prompt is written to the worker's standard input.

## CLI

| Command | What it does |
|---|---|
| `tapnote init` | Set up `.tapnote/` in this project |
| `tapnote` / `tapnote start [--port] [--open] [--lan] [--[no-]run-project]` | Start the daemon (`--open` opens the Inbox, `--lan` lets paired phones on your Wi-Fi connect, `--run-project` starts your app and opens Live App once) |
| `tapnote autorun [on\|off]` | Start your app, open Live App and scan routes into Flow every time `tapnote` starts in this project |
| `tapnote open` | Open the Inbox in your browser |
| `tapnote mcp` | MCP server over stdio, for agents |
| `tapnote run [--worker] [--once] [--quiet]` | Work through the queue in the background |
| `tapnote add <text> [--file] [--component] [--page] [--link-to] [--next]` | Add a note |
| `tapnote list [--status]` | List notes |
| `tapnote reply <id> <answer>` | Answer an agent's question |
| `tapnote requeue <id>` · `remove <id>` | Retry or delete a note |
| `tapnote pause` · `resume` | Stop or restart handing out notes |
| `tapnote pair` | Show a code to pair a phone, emulator or desktop app (Flutter) |
| `tapnote devices [--revoke id]` | List paired devices, or take one's access away |
| `tapnote android` | Let an Android phone on USB reach tapnote (`adb reverse`) |
| `tapnote flow scan [--dry-run]` | Find the pages in your router code (React Router, Next.js, go_router) and add the new ones to the flow map |
| `tapnote flow export [--markdown] [-o file]` | Print the flow map as a Mermaid diagram, or as Markdown with tables of pages and links (for SPEC.md or a README) |

## MCP tools

| Tool | Purpose |
|---|---|
| `next_note` | Claim the next note (waits when the queue is empty) |
| `complete_note` | Mark a note done, with a summary and the files changed |
| `ask_question` | Park an unclear note with a question for the developer |
| `get_flow` | Read the page flow, or the links around one page |
| `list_notes` | List notes by status |

## What lives in your repo

```
.tapnote/
├─ config.json   # commit: port, workers, allowed origins
├─ flow.json     # commit: pages, links and what they should do
├─ notes/        # ignored: your personal queue, one JSON file per note
├─ shots/        # ignored: element screenshots
├─ runtime.json  # ignored: port and access token of the running daemon
└─ devices.json  # ignored: paired devices (hashed keys)
```

## Security

The daemon listens on `127.0.0.1` only, rejects requests addressed to other host names (DNS rebinding), requires a per-session token, and refuses browser requests from any origin you haven't listed in `allowedOrigins`. The web overlay gets the token only when it is loaded by a page from an allowed origin (the Vite plugin and `withTapnote` add your dev server's address). Apps (Flutter) pair once with a code from `tapnote pair` and get a key that can only send notes. `--lan` is opt-in and lets only paired devices in from the network. A random website can't add notes for your agent to run. See [SECURITY.md](SECURITY.md).

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture notes](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE)
