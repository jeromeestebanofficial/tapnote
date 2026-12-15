# Instructions for AI coding agents

- If `docs/HANDOFF.md` exists (it is local to the maintainer's machine and git-ignored), read it first: it has the plan, what is done and the next step. Update it after every step you finish.
- Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing code, and [CONTRIBUTING.md](CONTRIBUTING.md) for the guidelines.
- Monorepo with pnpm. Main package: `packages/tapnote` (CLI, daemon, MCP server, runner, web UI). Adapters: `packages/adapter-web`, `packages/adapter-react-native`, `packages/tapnote_flutter`.
- Check your work from the repo root with `pnpm check` (lint, typecheck, build, test). For the Flutter package run `flutter analyze && flutter test` in `packages/tapnote_flutter`.
- Never weaken the security model in [SECURITY.md](SECURITY.md): localhost only, Host check, token on every API call, allowed browser origins.
- Don't commit, push or publish without the maintainer's OK.
