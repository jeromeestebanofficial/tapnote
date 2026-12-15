# Contributing to tapnote

Thanks for helping. Here's how to get set up.

## Setup

```bash
git clone https://github.com/<your-username>/tapnote.git
cd tapnote
pnpm install
pnpm build
pnpm test
```

You need Node.js 22+ and pnpm (the version is pinned in `packageManager`; run `corepack enable` to use it). The Flutter package needs Flutter 3.24+: run `flutter analyze && flutter test` in `packages/tapnote_flutter`.

## Everyday commands

| Command | What it does |
|---|---|
| `pnpm test` | Run all tests (Vitest) |
| `pnpm typecheck` | Type-check every package |
| `pnpm lint` | Lint and format check (Biome) |
| `pnpm format` | Fix formatting |
| `pnpm build` | Build every package |
| `pnpm check` | All of the above, as CI runs them |
| `pnpm pack:check` | Pack the npm packages, inspect the tarballs and install them in a scratch project |

To try your local build in another project:

```bash
cd ../some-app
node ../tapnote/packages/tapnote/dist/cli.js init
node ../tapnote/packages/tapnote/dist/cli.js
```

## Guidelines

- Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. The daemon is the only process that changes the queue.
- Every behaviour change comes with a test.
- Keep user-facing messages short, specific and actionable: say what happened and what to do next.
- Don't add dependencies lightly. tapnote runs inside other people's projects.
- Security matters: the daemon tells an AI agent to edit code. Never weaken the host, token or origin checks.

## Pull requests

1. Open an issue first for anything larger than a small fix.
2. Keep PRs focused on one change.
3. Make sure `pnpm check` passes.
4. Add a line to `CHANGELOG.md` under **Unreleased** for any user-facing change.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE), and to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Releasing

Maintainers: see [docs/RELEASING.md](docs/RELEASING.md).
