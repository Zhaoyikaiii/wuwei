---
description: UI Aesthetic & Anti-AI-Slop Design System Rules
globs: ["**/*.tsx", "**/*.ts", "**/*.css", "**/*.html", "viewer/package.json"]
---

# Wuwei UI design contract

Use desktop productivity tools as the density reference. Prioritize legible content, a consistent left edge and quiet separation between regions. These requirements apply to CSS, styles embedded in React components, inline styles, SVG and UI constants in TypeScript.

## Review workflow

1. Before designing or changing UI, fetch the [live affectUI index](https://www.affectui.com/llms.txt) for the current task. Open the closest sample it links for each pattern. Use the samples to check layout, hierarchy, density, interaction states and motion. Wuwei rules take precedence.
2. Keep a component and its styles together in a single `.tsx` file. Scope selectors and `--ui-<prefix>-<name>` variables to that component. Use the same short prefix throughout. Global design tokens belong in [tokens.css](viewer/src/styles/tokens.css).
3. Compare the finished UI with those samples in light and dark themes, narrow containers and reduced motion. Exercise keyboard navigation, focus return, empty, pending, error and resolved states where applicable.
4. Run `node viewer/scripts/ui-slop-lint.mjs` at the repository root. Resolve each new diagnostic using its `file`, `line`, `column` and `fix`. Review the visual and keyboard behavior even when the scan is clean.

## SLOP-DEP-01 · Component ownership

Use React, native controls and browser APIs. Do not import, re-export or declare `@radix-ui/*`, the `radix-ui` umbrella, `vaul`, `cmdk` or `class-variance-authority`. This includes aliases, type imports, dynamic imports and subpaths. Implement any needed behavior locally in one dependency-free component. Avoid shadcn scaffolding and class merging packages such as `tailwind-merge`. Review the lockfile for indirect dependencies when adding packages.

## SLOP-TOKEN-02 · Color and surface tokens

- Reference colors, radii, whole shadows and easing curves through `var(--aui-…)` or `var(--ui-<prefix>-…)`. Define literal design values only in global token declarations in `viewer/src/styles/tokens.css`. No legacy aliases, bare values inside `var()` fallbacks, default Tailwind palettes or gradient utilities. Supply an explicit easing token for each transition or animation.
- Keep 95% of the interface neutral. Use a recessed canvas or sidebar, a clear workspace and a lightly elevated popover layer. Use subtle neutral fills for selection. Reserve green, amber and red for 6–14px status marks, icons and diff deltas. Avoid pure black and white pairs.
- Provide both `.dark` and `[data-theme="dark"]` ancestor selectors. Preserve system colors in forced-color mode. Use `transparent`, `currentColor`, `inherit`, zero or `none` for transparent paint, inherited values and resets.
- No purple, indigo, pink or cyan gradients, aurora blobs, neon glows, rainbow badges or decorative icons on every heading. Never use sparkle, robot, rocket or brain imagery.

## SLOP-DENSITY-03 · Hierarchy and geometry

- Use alignment, whitespace on a 4px/8px scale and 1px hairlines at 8% neutral contrast. Limit elevation to a subtle 0 1px 2px shadow. No large shadows, backdrop blur, oversized radii, oversized padding or hover scaling.
- Keep interactive rows and pills 32–36px high, radii 8–10px, UI text 12.5–13.5px and monospace metadata 11.5–12px. Use weights 400, 500 and 600 and three contrast levels for primary, secondary and muted text. Set heading tracking between `-0.025em` and `-0.015em`, use balanced wrapping where appropriate and align controls on a shared grid.
- Use [Dialog](https://www.affectui.com/components/dialog) for a blocking task or irreversible decision. Keep short edits by their trigger with [Popover](https://www.affectui.com/components/popover). Use a menu for actions. Restore focus on close.
- Use [Card](https://www.affectui.com/components/card) for a self-contained entity. Keep long lists as rows separated by hairlines. Ban nested cards, single-status cards with headers and footers, and marketing hero layouts in workspaces.

## SLOP-LAYOUT-04 · Responsive behavior and numeric stability

- Set `container-type: inline-size` on the owner and query the available space with `@container`. Never use viewport width queries for component layout, including range syntax. Keep preference, pointer and accessibility queries in `@media`.
- Give numeric elements descriptive classes such as `run-timer`, `request-count`, `token-usage` or `metric-value`. Declare `font-variant-numeric: tabular-nums` or `font-family: var(--aui-font-mono)` directly on the numeric class. Cover timers, timestamps, metrics, counts, percentages, latency, token usage, costs and coordinates. Use the mono token for IDs, paths and keybindings.

## Motion and accessibility

Follow [Decision Inbox](https://www.affectui.com/components/decision-inbox) and [Tool Call Card](https://www.affectui.com/components/tool-call-card) for Confirm & Fold. Collapse resolved approvals, decisions and completed steps into one readable summary. Animate details with `grid-template-rows` between `0fr` and `1fr` over 180–240ms using `var(--aui-ease)`. Use 100–150ms for hover transitions. No bouncy overshoot. Respect `@media (prefers-reduced-motion: reduce)`.

Use semantic buttons, visible keyboard focus, Escape to close, arrow keys for menus, `aria-expanded` on disclosure controls and `aria-live="polite"` for status changes. Keep focus inside modal dialogs until dismissal.

## Enforcement

The [phase-one audit](docs/ui-slop-audit.md) records the baseline and limits of static analysis. The CLI emits deterministic JSON and exits 1 for violations. The staged hook and CI currently pass `--report-only` for the full baseline. Errors reading or parsing inputs still fail the check. Remove that flag in both places after cleanup. Never suppress findings with file exclusions, inline exceptions, compatibility layers or a frozen allowlist.
