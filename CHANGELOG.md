# Changelog

All notable changes to the npm packages (`tapnote`, `@tapnote/web`, `@tapnote/react-native`) are documented here. The Flutter package has its own [changelog](packages/tapnote_flutter/CHANGELOG.md).

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, minor versions may contain breaking changes.

## [Unreleased]

## [0.3.0] - 2026-12-17

### Added

- **Before and after** for finished web notes. Notes picked in a web app now remember the page address and window size. When a note is done, the dashboard opens that page in a hidden frame (never your Live app), finds the element again by selector or source location and photographs it. The Inbox card shows **Before** and **After** side by side, warns when the element is gone, and has **Check result** / **Check again**. The agent also sees the page address in the note. New endpoint `POST /api/notes/:id/proof`; the picture is deleted when the note runs again or is deleted.
- **Click replay** for Before and after. The web overlay remembers your clicks on the current page (up to 10, reset when the page changes), such as opening a menu, a dialog or a tab, and saves them with the note as `target.steps`. The check repeats them in the hidden frame before it looks for the element, so elements that only appear after a click are found again. The agent also sees the clicks ("To reach it on that page: tap Settings, then tap Payments"). Not for Flutter web, which draws on a canvas.
- **Element memory.** Every checked web note is now a check of its own. After a note is done and photographed, the dashboard looks again at up to 8 other checked notes. If an element that was found before is gone, that card gets a red **Broken** label naming the later note ("Gone since note #2 was done"), and a toast says so. The label clears once the element is found again. `POST /api/notes/:id/proof` takes an optional `afterNote`.
- **Dark mode** for the dashboard. It follows the system setting by default; the round button at the end of the header switches between System, Light and Dark, and the choice is remembered in this browser. Works on all views, dialogs and on small screens.
- **Draw a box or circle** to point at several elements at once. While picking (bubble, **Pick element** or Alt+Shift+T), drag instead of clicking to draw a box; hold **Shift** for a circle. The note carries the shape (`target.area`), the elements inside it (`target.elements`, up to 20, each with component, source or selector) and a screenshot of the area, and the agent gets them all. Works in Flutter web too.
- **Redo** on finished notes in the Inbox and Live app queue (replaces **Run again**). Add optional feedback; the note goes back to the front of the queue and the agent is told what it did before (summary and changed files) and to undo that before trying again. New endpoint `POST /api/notes/:id/redo`.
- **Run project** without any configuration now opens the app at its usual address, such as `http://localhost:3000` (port from the `dev` script or `vite.config`, else the Next.js or Vite default), instead of `http://127.0.0.1:<random port>`. A busy port falls back to the project's own port on `localhost`.

### Changed

- The dashboard has a new light "paper" theme: white panels on a warm background, near-black text and buttons, and a dark panel only for agent output. Brand yellow is used only for the logo and highlights. All views and dialogs keep their behaviour.
- **Redesign page** now proposes before it edits: the agent writes at least two whole-page mockups to `.tapnote/proposals/note-<id>/`, the Inbox shows them on the note (sandboxed, no scripts) with **View full page** and **Apply this design**, and the app changes only after you choose. Mockups cover the whole page, not just the attached screenshot.
- Redesign options are now draft pages built from the app's own code (a `tapnote-draft` route reusing the real components, styles and data, listed in `drafts.json`), so they look like the original app. Inbox previews them live from the dev server; static HTML mockups remain the fallback for apps that cannot render drafts. Deleting the note removes the listed draft files.
- Flutter apps get working redesign drafts too: a copy of the screen in `lib/tapnote_draft/note_<id>/`, opened with `/?tapnote-draft=note-<id>-option-N` through a few lines in the app file marked `// tapnote-draft`. Applying a draft copies its design into the real screen and deletes the drafts and the marked lines. Headless workers may now write draft files while asking.

### Fixed

- Inbox: **View full page** on a redesign option no longer shows a blank white page after another option was opened and closed.
- Google sign-in (and other popup logins) now works inside the Live app preview. The preview frame allows popups, which open as normal unsandboxed windows, plus storage access and FedCM/passkey prompts.

## [0.2.0] - 2026-12-16

### Added

- **Redesign page** in Live app and Flow queues a page-specific UI request with a style direction, optional preferences, an optional saved preview and built-in design guidance.

## [0.1.0] - 2026-12-16

First public npm release.

### Added

- `tapnote` CLI and local daemon: file-based note queue with auto-next, token-authenticated localhost API, pairing for devices and opt-in `--lan` mode.
- MCP server (`tapnote mcp`) with `next_note`, `complete_note`, `ask_question`, `get_flow` and `list_notes`, for Claude Code, Codex and any MCP client.
- Background runner (`tapnote run`) for `claude -p`, `codex exec` or a configured worker, plus Codex Auto from the dashboard.
- Dashboard with Inbox, Flow Studio (route scanning, recorded navigation, Mermaid and Markdown export), Live App Studio (web preview, Android screen and control) and Agents panel.
- `@tapnote/web`: Vite plugin, Next.js helper and Babel plugin that tags JSX with source locations.
- `@tapnote/react-native`: picker for React Native and Expo development builds.
- Scan routes detects direct JavaScript navigation handlers and finds dynamic page examples in local navigation code and Next.js static path declarations.
- `tapnote autorun on|off`: every `tapnote` start launches the project's dev server, opens Live App with the running app and adds routes found in the code to Flow. Saved per project in the user profile, never in the repository. `--no-run-project` skips it once.
- The terminal reports when a launched app is ready, or why it stopped.
- `BROWSER=none` prints the dashboard link instead of opening a browser.

### Fixed

- Flow Studio now follows real links to preview dynamic web routes, accepts trailing slashes and measures controls below the fold. Repeated buttons keep distinct pins, and parallel wires have separate labels.
- Run project now shows why a dev server stopped instead of only "Dev server exited (1)". A second Next.js dev server for the same project is explained with the running server's address and PID, and how to use it.
- On Windows, Run project did not notice a dev server already listening on all interfaces (0.0.0.0 or [::]) and started a second one. The port check now also tries to connect, so a configured origin that is already running is attached as external.
- Run project failed with "Preview port in use" on Windows when the project's temporary preview port fell inside a range reserved by Hyper-V or WSL. tapnote now moves on to the next free port.
- A failed `--run-project` launch no longer stops the daemon.

[Unreleased]: https://github.com/jeromeestebanofficial/tapnote/compare/v0.3.0...HEAD
[0.3.0]: https://www.npmjs.com/package/tapnote/v/0.3.0
[0.2.0]: https://www.npmjs.com/package/tapnote/v/0.2.0
[0.1.0]: https://www.npmjs.com/package/tapnote/v/0.1.0
