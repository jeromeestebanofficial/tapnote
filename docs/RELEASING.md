# Releasing

Releases are published from GitHub Actions ([release.yml](../.github/workflows/release.yml)) when a version tag is pushed. The workflow runs the full CI first, then publishes. npm releases carry [provenance](https://docs.npmjs.com/generating-provenance-statements), so users can verify each tarball was built from this repository.

| Tag | Publishes |
|---|---|
| `v1.2.3` | Every npm package whose version is not on npm yet (`tapnote`, `@tapnote/web`, `@tapnote/react-native`) and a GitHub release |
| `tapnote_flutter-v1.2.3` | `tapnote_flutter` to pub.dev |

## One-time setup

1. **npm**
   - Create the `tapnote` organization on npm (free) so the `@tapnote` scope exists: <https://www.npmjs.com/org/create>.
   - Create a granular access token with read and write access to the packages (`tapnote`, `@tapnote/*`) and add it as the `NPM_TOKEN` secret of a GitHub environment named `npm` (Settings → Environments). Add required reviewers to that environment if you want to approve each release.
   - Optional, after the first release: configure [trusted publishing](https://docs.npmjs.com/trusted-publishers) for each package and delete the token.
2. **pub.dev**
   - Publish the first version by hand (`flutter pub publish` in `packages/tapnote_flutter`). pub.dev only allows automated publishing for a package that exists.
   - On pub.dev → `tapnote_flutter` → Admin → Automated publishing, enable GitHub Actions for this repository with the tag pattern `tapnote_flutter-v{{version}}` and environment `pub.dev`. Create that environment on GitHub too.
3. **GitHub**: protect `main` (require the CI checks) and protect tags matching `v*` and `tapnote_flutter-v*`.

## Release an npm version

1. Make sure `main` is green.
2. Bump the version in each package that changed (`packages/*/package.json`). Keep `tapnote` at the release version, because the tag must match it.
3. Move the **Unreleased** notes in [CHANGELOG.md](../CHANGELOG.md) under the new version with today's date and update the compare links.
4. Check the packages locally:

   ```bash
   pnpm check        # lint, typecheck, build, test
   pnpm pack:check   # pack, inspect and install the real tarballs
   ```

5. Commit, then tag and push:

   ```bash
   git commit -am "release: v1.2.3"
   git tag v1.2.3
   git push origin main v1.2.3
   ```

## Release the Flutter package

1. Bump `version` in `packages/tapnote_flutter/pubspec.yaml` and add an entry to its `CHANGELOG.md`.
2. Check it: `flutter analyze && flutter test && flutter pub publish --dry-run` in `packages/tapnote_flutter`.
3. Commit, then `git tag tapnote_flutter-v1.2.3 && git push origin main tapnote_flutter-v1.2.3`.

## If a release goes wrong

npm versions cannot be reused once published. Fix forward with a patch release. Within 72 hours a broken version can be removed with `npm unpublish <pkg>@<version>`, but prefer `npm deprecate <pkg>@<version> "<reason>"`.
