---
description: Wuwei UI design and Anti-Slop rules
globs: ["**/*.tsx", "**/*.ts", "**/*.css", "**/*.html", "viewer/package.json"]
---

# Wuwei UI design contract

Start with the content. Keep one clear reading order, quiet text navigation and generous whitespace. Remove dashboard statistics, duplicate counts, decorative cards and explanatory filler.

## Review workflow

1. Fetch [Panelo's library](https://www.paneloui.com/components) and the [live affectUI index](https://www.affectui.com/llms.txt) before UI work. Open matching samples for each pattern. Follow Panelo's spacing and quiet hover treatment and affectUI's keyboard, disclosure and progress behavior. Follow Wuwei's rules where examples differ.
2. Keep each new React component and scoped styles in one TSX file. Use a consistent short prefix. Shared design values live in [tokens.css](viewer/src/styles/tokens.css).
3. Compare light and dark themes, narrow containers, keyboard focus and reduced motion against the samples. Exercise empty, pending, failed and resolved states.
4. Run `node viewer/scripts/ui-slop-lint.mjs`, `npm --prefix viewer test` and `npm --prefix viewer run test:browser`. All fourteen checks block in pre-commit and CI. No exclusions, compatibility wrappers or baseline allowlists.

## SLOP-DEP-01 · Component ownership

Use native controls and browser APIs. Never import, re-export or declare `@radix-ui/*`, `radix-ui`, `vaul`, `cmdk`, `class-variance-authority` or `tailwind-merge`. Inspect transitive dependencies and aliases in the lockfile. Avoid shadcn scaffolding and utility sprawl.

## SLOP-TOKEN-02 · Surfaces and type

Use `var(--aui-…)` or `var(--ui-<prefix>-…)` for color, radius, shadow and easing. Define literals only in global token declarations. No raw fallbacks, legacy aliases, Tailwind palettes, gradients, glows, colored status blocks or decorative emoji. Use transparent, currentColor, inherit, zero or none for resets and preserve forced colors. Support both .dark and [data-theme="dark"] ancestors.

Use a quiet desk behind a single paper surface and a faint neutral wash on hover. Keep persistent selection visible through type. Use regular 400 and medium 500 with neutral ink at 88%, secondary information at 48% and weak hints at 28%. Keep essential text readable. Reserve the global `--wuwei-accent` for the 2×14px active navigation mark, running agent dots and enabled workflow controls. Verify live status before showing the dot. Preserve semantic errors and diff deltas.

## SLOP-DENSITY-03 · Air and hierarchy

Center conversations, workflows and settings at up to 880px. Limit note text to 720px. Use 20, 28 or 40px of interior space, 32–48px between sections, 6–10px between rows and at least 28px between Kanban lanes. Let labels and details wrap. Leave board columns transparent. Use 8–10px radii for controls and 12–14px for overlays. No heavy shadows, backdrop blur, overshoot, hover scale or marketing panels. Keep routine edits inline and use dialogs for blocking decisions.

## SLOP-LAYOUT-04 · Responsive behavior

Use container-type inline-size and @container for width changes. Keep preference, pointer and accessibility queries in @media. Give timers, timestamps, metrics, counts, percentages, usage, costs and coordinates semantic classes with font-variant-numeric tabular-nums or the global mono font directly on the class.

## SLOP-BOX-05 · Flat structure

Use space to group information. Never put bordered cards inside a bordered or filled panel. Reserve internal borders for text inputs and code. Remove list dividers, table grids, stat card grids and panel stacks. Reveal secondary actions on row hover, focus within and non-hover devices.

## SLOP-CHROME-06 · Exceptions only

Limit ordinary rows and headers to one quiet text marker or dot for an exception or blocker. Omit normal states such as Healthy, Ready and Synced. Use plain text for names, types and necessary values.

## SLOP-COPY-07 · Useful words

Remove generic “Manage your…” and “Overview of…” copy in both languages, including translated subtitle and description props. State errors, consequences, permissions and useful empty states directly.

## SLOP-ICON-08 · Labels first

Use plain text for navigation, labeled actions and secondary items. Reserve icons for named icon-only controls and meaningful disclosure affordances. Never use sparkle, robot, rocket or brain imagery.

## Motion and accessibility

Follow [Decision Inbox](https://www.affectui.com/components/decision-inbox) and [Tool Call Card](https://www.affectui.com/components/tool-call-card). Show tool names and real elapsed time as muted text. Reveal arguments and results on demand. Use a faint approval row with the question and two text actions. Fold receipts and completed details via grid-template-rows from 1fr to 0fr over 180–240ms with var(--aui-ease). Reverse on expansion. Use 100–150ms hover transitions. Respect prefers-reduced-motion.

Use semantic buttons, visible keyboard focus, Escape, arrow navigation in menus, aria-expanded and polite live regions. Restore focus on close and contain focus in modal dialogs.

## SLOP-ID-09, SLOP-PLACEHOLDER-10 and SLOP-DIVIDER-11

Show short process or directory names in session lists and detail headings. Keep raw IDs and executable paths out of visible labels. Limit input and textarea placeholders to 16 characters in every language. Never stack horizontal divider bars or fixed docks. Keep the connection summary once at the foot of navigation.

Use 36–40px navigation rows and 24px group gaps. Center note text within 720px with 48–64px gutters where space permits and line height 1.75. Show plain relations after the text. Use a single two-row composer with 16px by 20px padding, 12px corners, an add menu, model and send. Collapse Herdr lists by default.

## SLOP-CANVAS-12 · Inset workspace

Keep navigation on `.app` with `--aui-shell`. Give its single `.app-shell` a margin of `8px 8px 8px 0`, 12px corners, `--aui-surface`, a 1px `--aui-shell-edge` and the exclusive `--aui-shadow-canvas`. Keep inspectors inside the canvas. Frame PDF pages with a muted inset mat, a soft edge and a small shadow.

Put `.editorial-header` inside the centered 820px list column with 48px of space above. Set the h1 to 26px, weight 600, letter spacing −0.025em. Keep filters and actions in the same flow. Omit full-width header bars and rules. Apply `--aui-shadow-specular` to primary actions, active segments and the composer. Dock attachments at the start of the composer with a document symbol, a single-line label up to 280px and a named close control.

## SLOP-META-13 · Engineering metadata

Use `.ui-meta` or equivalent 12px `var(--aui-font-mono)` with tabular figures for paths, hosts, progress, durations, cron, Git branches, MCP counts and models. The global `--font-mono` defines the fallback stack. In lists use [PathLabel](viewer/src/ui/path-label.tsx) to keep paths on one line. Retain the first and last two segments when space permits. Expose the original path in the title and keep it intact for search, copy and navigation.

## SLOP-ACTIONS-14 · Secondary actions

Place move, dismiss and other secondary list actions in `.row-actions`. Reserve their space. Fade them in on hover and focus within for a fine pointer. Keep all controls keyboard accessible and fully visible on touch. Remove motion when requested.
