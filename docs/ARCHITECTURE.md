# Architecture

## Pieces

| Piece | Where | Role |
|---|---|---|
| **Queue** | `packages/tapnote/src/core/queue.ts` | Applies changes in memory and serializes saves to `.tapnote/notes/<id>.json`. Failed saves and deletes return `IO_ERROR` for the affected note. The queue retries the latest state on the next change or automatically after 1, 2, 4, 8, 16 and then every 30 seconds. Explicit flushes and shutdown report all pending failures. Unsaved changes can be lost if the process exits before storage recovers. |
| **Daemon** | `src/daemon/server.ts` | One per project. Plain `node:http` server on `127.0.0.1`. The only process that touches the queue. Exposes a small JSON API and a server-sent event stream. |
| **Client** | `src/daemon/client.ts` | Reads the port and token from `.tapnote/runtime.json` and calls the daemon. Used by the CLI, the MCP server and the runner. |
| **MCP server** | `src/mcp/server.ts` | Started by the agent (`tapnote mcp`) over stdio. Turns tool calls into client calls. It connects on every call, so the agent can start before the daemon. |
| **Runner** | `src/runner/` | Background mode. Claims a note, writes a prompt to the worker command's stdin, and reads `TAPNOTE_QUESTION:` / `TAPNOTE_SUMMARY:` markers from its output. Compares `git status` before and after to list the changed files. Sends the agent's output to the daemon for the Inbox, and stops the agent (whole process tree) if the note is requeued or deleted while it runs. |
| **Dashboard** | `src/ui/index.html` | Live app and Inbox share the queue and composer. Flow edits `flow.json` with `PUT /api/flow`. The dashboard stores the CLI link's token from the URL fragment in localStorage and uses the API and event stream. Note text is inserted as text. |
| **Live app** | `src/ui/studio.js`, `src/daemon/studio.ts` | A sandboxed iframe communicates with the web overlay through source- and origin-checked messages. The dashboard polls for origin revocation. Android uses ADB via fixed argument arrays, a single outstanding capture per preview and an explicit Control mode. Only submitted crops enter note storage. |
| **Proof** | `src/ui/studio.js` (`captureProof`), `src/ui/overlay.js` | When a web note with `target.url` is done, the dashboard loads that page with `?tapnote-proof=1` in a hidden sandboxed frame sized to `target.viewport`. The overlay in that frame records no visits, repeats the clicks in `target.steps` (clicks on the same page before picking, recorded by the overlay and reset on a page change; each found by selector, else by its label), finds the element again (selector if it still belongs to the same source file, else `data-tapnote-source` file and line), photographs it (a drawn area is cropped from the viewport) and answers the dashboard's origin-checked message. The dashboard posts the picture to `/api/notes/:id/proof`. Element memory: after a note's own check, the Inbox rechecks up to 8 other done notes that have a check, one at a time, with `afterNote` set to the note that just finished; the queue sets `proof.brokenBy` when an element found before is gone. |
| **Route scanner** | `src/core/scan.ts` | Finds the pages of an app in its source without running it: Next.js `app/` and `pages/` (only when `next` is a dependency), React Router `<Route>` elements and route objects (also Vue Router objects; only in files that import a router), and Flutter `GoRoute(...)`. It reads files as text: strings and comments are masked so brackets can be matched, and nesting gives the full route. Only literal paths are found. The page's source is the component's file when the import (or Dart class) can be found, else `file:line` of the route. `addFoundPages` adds routes not yet in the flow (matched by route, parameter names ignored) as `found` pages and never changes existing ones. Used by `tapnote flow scan` and `POST /api/flow/scan` (the Flow tab's "Scan routes" button). |
| **Web overlay** | `src/ui/overlay.js` | Served by the daemon at `/tapnote.js` with the daemon address and token built in. Alt + right-click (or the bubble, or Alt+Shift+T then click) picks an element. While picking, a drag draws a box (Shift: circle) instead: the note gets `target.area` (shape and viewport rect), `target.elements` (the outermost elements inside the shape, up to 20; on Flutter web, inspector hits on a grid inside it), the common ancestor as the main target, and a screenshot cropped to the shape. It reads the source from `data-tapnote-source`, React fibers (`_debugSource`, component names; the nearest component that the project declares wins, and the daemon's component registry `GET /api/components` supplies its file and line, which React 19 no longer exposes), Vue (`__vueParentComponent`) or Svelte (`__svelte_meta`), builds a CSS selector, matches the page in `flow.json` by route, draws a screenshot of the element (SVG `foreignObject`, best effort) and posts the note. Its UI is in a closed shadow root. It also records navigation: it wraps `history.pushState`/`replaceState` and listens to `popstate`/`hashchange` (hash routes `#/x` count as paths), remembers the last click in the page ("tap <text>", else "tap <Component>"), and sends each page change to `POST /api/flow/visit`. Browser back/forward without a click in the page is skipped. A full page load hands the last page over in `sessionStorage` (only after a click, within 10 s). |
| **@tapnote/web** | `packages/adapter-web` | Dev-only glue for web apps. Vite plugin: adds the `<script crossorigin>` for the overlay, adds the dev server's origin to `allowedOrigins`, and tags JSX elements with `data-tapnote-source` (Babel plugin, also exported on its own). Next.js: `withTapnote()` config wrapper and `<TapnoteScript />`. |
| **Devices** | `src/core/devices.ts` | Pairing for apps that can't be handed the token (Flutter). `tapnote pair` opens a 6-digit code (5 minutes, 5 wrong tries, only the newest works); the app trades it at `POST /api/pair` for a device key `tnd_<id>_<secret>`. Keys survive daemon restarts; only their SHA-256 is stored, in the git-ignored `.tapnote/devices.json`. |
| **tapnote_flutter** | `packages/tapnote_flutter` | Dart package. `Tapnote(child: child!)` in `MaterialApp.builder`, debug builds only. Bubble, two-finger long press or Alt+Shift+T starts picking; Alt + right-click picks at once on desktops. Hit-tests the app, walks up to the nearest widget created in the app's own files and reads its creation location through the widget inspector (`--track-widget-creation`, the debug default). Screenshot from a `RepaintBoundary` around the app, cropped to the widget. Page from the route name, else from the flow page whose `source` is one of the widget's files. `TapnoteNavigatorObserver` records moves between named routes. Talks HTTP with `dart:io`; on the Android emulator it calls `10.0.2.2` with `Host: 127.0.0.1:<port>`. Keeps the address and key in `shared_preferences`. |
| **React Native and Expo** | `packages/adapter-react-native` | A development-only React wrapper uses the native inspector to locate the tapped view. It reads React 18 debug source or asks Metro to map React 19 stack frames. The device pairs directly with the daemon and can supply optional storage and screenshot capture. Route changes from the path prop feed Flow Studio with recent control labels. See the [adapter guide](../packages/adapter-react-native/README.md). |
| **Screenshot mode** | `packages/tapnote/src/ui/index.html` | The Inbox decodes a local image, maps pointer coordinates to image pixels and draws the selected region onto a separate canvas. Only that crop is attached when the developer submits the note. |

## Note lifecycle

```
            add                claim               complete
 (adapter / CLI) ──▶ queued ──────────▶ running ──────────────▶ done
                       ▲                   │
                       │ reply             │ ask
                       │ (to the front)    ▼
                       └─────────────── needs_answer
```

- Only one note is `running` at a time.
- Screenshot uploads are validated with the note before writing. After a note is removed, the queue deletes only images matching the daemon's generated filename format and checks both in-memory and saved references. Failed removals use the queue's retry timer. Pending cleanup is held in memory. The daemon does not sweep existing files on startup.
- The runner reads question and summary markers separately on stdout and stderr, even when a line exceeds the log buffer. It retains the latest 64,000 UTF-16 units for diagnostics. Inbox delivery allows one in-flight request (two-second timeout) and one pending tail. Slow delivery can discard older output.
- A nonzero exit or signal takes precedence over agent markers. The runner sends a question with the last diagnostics and continues. Setup failures release the claim. If reporting fails after edits, the runner attempts to park the note for review and stops. If the daemon cannot accept either request, check the note and working tree before retrying.
- Only a successful claim or resume returns the credential. The daemon keeps it in memory and excludes it from files, note reads and events. Resuming requires the same worker name and claim ID. The runner verifies ownership before launch and while working. Developer requeue remains available without a claim through the authenticated Inbox and CLI.
- Each claim gets a random claim id (`note.claim`, only while running). The worker sends it back with `complete`, `ask` and its own `requeue`, and as `resume` to claim the same note again. A different or missing id gets `CONFLICT` (a worker's requeue just does nothing), so a stale worker can't finish a note that was requeued and given to someone else, and another session with the same worker name (two Claude Code sessions are both `claude-code`) gets `busy`, not the note. The MCP server and the runner keep the id of their claim. If a worker dies, the developer requeues its note in the Inbox (or restarts the daemon).
- When the daemon starts, any note left `running` goes back to the front of the queue.
- `waitAndClaim` long-polls for up to 55 seconds, so an agent in an open session can wait for the next note without spinning.

## Daemon API

API endpoints except `/api/health` and `/api/pair` need `Authorization: Bearer <token>`. The dashboard and static assets contain no token. The overlay has its own origin check. A paired device's key (`Bearer tnd_...`) works only where the table says so.

| Method | Path | Body / query |
|---|---|---|
| GET | `/api/health` | |
| POST | `/api/pair/code` | Opens a pairing code: `{ code, expiresAt, lan }` |
| POST | `/api/pair` | No token. `{ code, name, platform? }` → `{ key, device }`. Refused with an `Origin` (browsers) |
| POST | `/api/studio/origins`, `/api/studio/android` | Local dashboard only. List configured preview origins or ADB devices and states. All studio routes require a local token, matching browser Origin and same-origin Fetch Metadata. |
| POST | `/api/studio/agents`, `/api/studio/start`, `/api/studio/stop` | Show configured workers, MCP clients and outstanding claims. Run one configured worker using the daemon's project or stop its own worker. The browser cannot supply arbitrary worker arguments. |
| POST | `/api/studio/codex-reconnect` | Save a boolean `enabled` for future launches in the user's profile, keyed by canonical project path. Restore after writing runtime.json. |
| POST | `/api/studio/codex-auto` | Start a dedicated local Codex app-server session. A boolean `replace` permits switching from an idle dashboard worker. Tapnote uses MCP to wait for work and report results. Only an owned claim starts a model turn. Interrupted work needs review. |
| POST | `/api/studio/mcp`, `/api/studio/reverse` | Register a fixed stdio entry in the selected project's Claude or Codex config, or reverse the daemon port on an authorized Android device. |
| POST | `/api/mcp/presence` | Local token, no browser origin. Initialized stdio sessions report every five seconds and expire after sixteen seconds without contact. A session may be connected without waiting for a note. |
| POST | `/api/studio/frame`, `/api/studio/input` | Local dashboard only. Capture a PNG from an authorized serial, or send a validated tap, swipe or Back within ten seconds of a frame. |
| GET | `/api/device` | **Device key.** `{ device, project, version }` |
| GET · DELETE | `/api/devices` · `/api/devices/:id` | List paired devices, or revoke one (`devices` event) |
| GET | `/api/queue` | |
| POST | `/api/queue/pause` · `/api/queue/resume` | |
| POST | `/api/queue/claim` | `{ worker, waitSeconds?, force?, resume? }` (`resume`: claim id of the running note) |
| GET | `/api/notes` | `?status=queued,running` |
| POST | `/api/notes` | **Device key too.** `{ text, target?, linkTo?, priority?, screenshot? }` (`screenshot`: PNG/JPEG/WebP data URL, saved to `.tapnote/shots/`, max 4 MB; deleted again if the note is refused, and when the note is deleted). An absolute `target.source.file` or `file://` URI inside the project is made relative. A device's `platform` fills in `target.platform` |
| GET · DELETE | `/api/notes/:id` | |
| POST | `/api/notes/:id/complete` | `{ summary, filesChanged?, claim }` |
| POST | `/api/notes/:id/ask` | `{ question, claim }` |
| POST | `/api/notes/:id/reply` | `{ answer }` |
| POST | `/api/notes/:id/requeue` · `/move-to-front` | requeue: optional `{ claim }` when a worker gives its own note back |
| POST | `/api/notes/:id/proof` | `{ found, screenshot?, afterNote? }` (data URL, as for notes; `afterNote` is the later note whose finish caused this recheck). Only for a done note. Stores `note.proof` `{ after, found, brokenBy?, capturedAt }` (`brokenBy` = `afterNote` when the element was found before and is gone now; kept while it stays gone, cleared when found) and deletes the previous after picture. Complete, requeue and redo clear the proof |
| POST | `/api/notes/:id/redo` | optional `{ feedback }`. Rejects a done note's result: records the previous summary, changed files and feedback as an answered exchange, so the next worker undoes it and tries again, and queues the note at the front |
| POST | `/api/notes/:id/check-claim` | `{ claim }` verifies ownership without claiming another note |
| GET · POST | `/api/notes/:id/output` | POST requires `{ chunk, claim }` (agent output, last 64 KB per note, latest 20 notes, in memory only) |
| GET | `/api/shots/:file` | `?token=` (screenshots in `.tapnote/shots/`) |
| GET · PUT | `/api/flow` | GET also with a device key. `{ flow }`. The daemon also updates it itself: a finished note with `linkTo` turns its `pending` link into `built` |
| POST | `/api/flow/scan` | Scans the project's routes and adds new ones as `found` pages. Returns `{ flow, found, added }` |
| POST | `/api/studio/scan-samples` | Dashboard only. Checks the selected origin before and after static analysis. `core/web-samples.ts` uses Babel to extract concrete examples for known dynamic routes from bounded project sources. The overlay separately measures rendered click targets and returns inferred paths and pins without sending handler code. |
| POST | `/api/flow/visit` | **Device key too.** `{ from, to, trigger? }` addresses from the web overlay. Matches them to pages by route (static routes win over `:param` ones). Adds a `built` link with `recorded: true`, or turns a `planned`/`pending` link built. Sends `flow` and `recorded` events. Does nothing while recording is off |
| PUT | `/api/flow/recording` | `{ recording }` turns recording on or off (in memory, on after a restart; also in `GET /api/queue` and the `recording` event) |
| GET | `/api/flow/export?format=mermaid\|markdown` | `{ format, text }`: the flow as a Mermaid flowchart, or Markdown with the diagram and tables of pages and links (`src/core/flow.ts`, same as `tapnote flow export`) |
| GET | `/tapnote.js` | The web overlay, with the token. Only for a browser `Origin` in `allowedOrigins` (no Origin: refused) |
| GET | `/api/events` | `?token=` (server-sent events: `hello`, `note`, `removed`, `paused`, `output`, `flow`, `recording`, `recorded`, `devices`) |

## Security model

The daemon tells an AI agent to edit your code, so who can add notes matters.

1. It listens on `127.0.0.1` only, unless started with `--lan` (see 7).
2. It accepts only `Host: localhost / 127.0.0.1 / [::1]`, which blocks DNS rebinding.
3. Every request needs a random token. The token is created at start and stored in the git-ignored `.tapnote/runtime.json`.
4. The daemon checks external browser origins against the current `allowedOrigins` for every request, after reading request bodies and before granting waiting claims. Missing or invalid config denies external origins. It rechecks external event streams before delivery and once a second while idle. The Inbox's own origins remain available.
6. `/tapnote.js` holds the token, so it is served only to a request whose `Origin` is allowed. Pages load it with `<script crossorigin>`, which makes the browser send the Origin; a plain `<script>` from another site sends none and is refused, and a CORS read from another site is refused by origin. In short: any page served from an allowed origin can use the daemon, so only list your own dev servers.
5. The Inbox page is static and holds no data. The token travels in the URL fragment, which browsers never send to a server, and the page removes it from the address bar. The page is served with a strict Content-Security-Policy and `frame-ancestors 'none'`.
7. **Paired devices.** Apps get a device key by pairing, which needs a code the developer opened with the token (so only someone at this computer can let a device in). A key can only send notes, read the flow and report visits; it never reaches the queue, answers, the Inbox or the overlay. Requests with a key and an `Origin` are refused, and so is pairing with an `Origin`, so web pages can't use either. `tapnote devices --revoke <id>` takes a key away.
8. **LAN mode** (`tapnote start --lan`, opt-in per start). The daemon listens on all interfaces. Requests that don't come from loopback must be addressed to one of this machine's private IPv4 addresses (`Host` check), carry no `Origin`, and may only pair or use a device key: the token, the Inbox and `/tapnote.js` are refused. The traffic is plain HTTP, so anyone on the same network could read a device key in transit: use it on networks you trust, and revoke keys you no longer need.
