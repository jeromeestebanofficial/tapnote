# Changelog

All notable changes to the npm packages (`tapnote`, `@tapnote/web`, `@tapnote/react-native`) are documented here. The Flutter package has its own [changelog](packages/tapnote_flutter/CHANGELOG.md).

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, minor versions may contain breaking changes.

## [Unreleased]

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

[Unreleased]: https://github.com/jeromeestebanofficial/tapnote/compare/v0.2.0...HEAD
[0.2.0]: https://www.npmjs.com/package/tapnote/v/0.2.0
[0.1.0]: https://www.npmjs.com/package/tapnote/v/0.1.0
