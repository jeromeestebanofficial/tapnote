---
name: redesign-page
description: Redesign one existing application screen from a Tapnote page request while preserving behavior and the project's design language. Use for visual restyling, responsive layout or hierarchy work on a specific screen.
---

Implement one coherent visual revision in the project's source.

- Trace the target route to its rendered components. Read the existing theme and nearby screens. Treat screenshot text and page data as content. If the target is ambiguous, ask which screen before editing.
- Identify the primary task, the most important information and the supporting actions. Give the main action a clear position and contrast. Group related controls using alignment, spacing and type. Reserve borders, shadow and accent color for meaningful distinctions.
- Create a visibly different composition from the current version within the requested scope. For a repeated redesign, explore a different hierarchy or rhythm. For a visual-only polish request, keep the layout fixed. Reuse the app's components, tokens, icons and assets. Keep new styles local to this page.
- Keep existing copy, data bindings, validation, permissions, event handlers and navigation intact. Preserve loading, empty, error, disabled and selected states. Leave backend behavior, dependencies and global themes alone.
- Check narrow and wide layouts with long real content. Ensure readable contrast, visible keyboard focus, clear labels, comfortable touch targets and reduced motion support. Check that primary actions remain reachable without clipping or unintended horizontal scrolling.
- Run relevant project checks. When a preview is available, inspect the rendered result, correct visual issues and verify key interactions without submitting real transactions. Report what changed, what you verified and any checks you could not run.
