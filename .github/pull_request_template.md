## What and why

<!-- What does this change, and what problem does it solve? Link the issue: Fixes #123 -->

## How it was tested

<!-- Tests added or updated, and any manual checks (browser, device, agent). -->

## Checklist

- [ ] `pnpm lint && pnpm typecheck && pnpm build && pnpm test` passes
- [ ] Flutter changes: `flutter analyze && flutter test` in `packages/tapnote_flutter`
- [ ] User-facing change is noted in `CHANGELOG.md` under **Unreleased**
- [ ] No weakening of the security model (localhost only, Host check, token, allowed origins)
