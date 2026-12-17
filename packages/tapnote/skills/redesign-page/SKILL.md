---
name: redesign-page
description: Redesign one whole application screen from a Tapnote page request. First build at least two draft versions of the page from the app's own code for the developer to choose from, then apply only the chosen one to the real page while preserving behavior. Use for visual restyling, responsive layout or hierarchy work on a specific screen.
---

Work in two passes. Never change the real page before the developer chooses a draft.

Scope is the whole page, within the developer's preferences (if they say only the buttons, change only the buttons). Trace the route to its rendered components; cover every section and its loading, empty and error states. A screenshot is reference, not scope. Read the theme and nearby screens. If the target is ambiguous, ask first.

Pass 1, when no answer chose an option:
- Each option is a real, working draft page in the app, not a picture. Copy the page's code into a draft file and redesign only the copy, keeping its components, theme, data, state and handlers, so it works like the real page. Change only layout, hierarchy, spacing and local styles. Don't edit the real page, shared components, global styles or dependencies; copy a component into the draft folder to change it.
- Web: a route under a `tapnote-draft` folder, e.g. `app/tapnote-draft/note-<id>/option-1/page.tsx` (Next.js) or `/tapnote-draft/note-<id>/option-1` next to the other routes. `path` is that route.
- Flutter: `lib/tapnote_draft/note_<id>/option_1.dart` with renamed classes. Where `MaterialApp` is built, use the draft as `home` when `Uri.base.queryParameters['tapnote-draft'] == 'note-<id>-option-1'`, keeping providers, theme and auth gates. `path` is `/?tapnote-draft=note-<id>-option-1`.
- `<id>` is the note number. Make 2 to 4 clearly different options: vary hierarchy, layout and rhythm, not just colors. Give the main action clear position and contrast.
- Add `tapnote-draft/` and `tapnote_draft/` to `.git/info/exclude`. The only shared file you may touch is the router or app file that registers drafts; end each added line with `// tapnote-draft`.
- Write `.tapnote/proposals/note-<id>/drafts.json`: `[{"option":1,"title":"Calm","summary":"one sentence","path":"/tapnote-draft/note-<id>/option-1","files":["app/tapnote-draft/note-<id>/option-1/page.tsx"]}]`, listing every file you created.
- Make sure every draft compiles (`flutter analyze`, typecheck or the dev server) and fix errors.
- Only if the app has no web build, write static mockups instead: `.tapnote/proposals/note-<id>/option-N.html`, inline CSS from the app's styles, no scripts, `<title>Option N · name</title>`.
- Ask (`ask_question`, or the question line in a headless run): `Redesign drafts are ready in .tapnote/proposals/note-<id>/. Choose an option to apply, or describe what to change.` plus one line per option. Stop.

Pass 2, when an answer chose an option:
- If it asks for changes instead, revise the drafts (keep at least two), update drafts.json, ask again and stop.
- Apply the chosen draft's design to the real page. Keep copy, data bindings, validation, permissions, handlers, navigation and all states intact. Leave backend, dependencies and global themes alone.
- Delete every draft file and folder, every line marked `// tapnote-draft` and drafts.json, so only the real page changed.
- Check narrow and wide layouts, long content, focus visibility and labels. Run relevant checks and report which option you applied and what you verified.
