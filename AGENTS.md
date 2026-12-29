# Wuwei UI design rules

Read [AGENT.md](./AGENT.md) before editing TSX, CSS, HTML, UI TypeScript or frontend dependencies. Wuwei uses React with TypeScript.

## Editorial Ink & Precision Mono

- Fetch [Panelo](https://www.paneloui.com/components) and the [live affectUI index](https://www.affectui.com/llms.txt) for each UI task. Open the closest examples. Use Panelo for whitespace and hierarchy, affectUI for interactions and accessibility. This repository's rules take precedence.
- Keep the navigation on the ink or paper base. Inset a single workspace by 8px on the top, right and bottom. Keep inspectors within it. Put each list's `.editorial-header` in the centered 820px column, 48px from the top. Use 26px/600 with −0.025em tracking for the heading. Align filters and actions beside or below it. Omit the global top bar.
- Center conversations, workflows and settings at up to 880px. Limit note text to 720px. Use 20/28/40px insets, 32–48px between sections and 6–10px between rows. Wrap prose. Remove dashboard summaries, nested cards, grid lines, repeated separators and ornamental icons.
- Set control radii to 8–10px and overlays to 12–14px. Use 400/500 weights for ordinary text and neutral ink at 88%, 48% and 28%. Give active segments, primary actions and the composer one inset top highlight. Reserve `--wuwei-accent` for the 2×14px current navigation mark, genuinely running agent dots and the thumb of an enabled workflow switch.
- Use plain text navigation. Keep tool summaries frameless, show details on demand and collapse confirmed decisions. Compare light, dark, narrow, keyboard, touch and reduced-motion states with the examples.

## Blocking checks

Run `node viewer/scripts/ui-slop-lint.mjs` at repository root. The pre-commit hook checks the entire staged viewer and CI checks the full tree. All fourteen rules block. Never exempt components, tests or legacy styles.

- **SLOP-DEP-01** Keep Radix, vaul, cmdk, class-variance-authority and tailwind-merge out of dependencies, imports and the lockfile.
- **SLOP-TOKEN-02** Use `--aui-*`, scoped `--ui-<prefix>-*` and the two global tokens `--font-mono` and `--wuwei-accent`. Literal values belong in [tokens.css](viewer/src/styles/tokens.css).
- **SLOP-DENSITY-03** No excessive rounding, heavy shadows or backdrop blur.
- **SLOP-LAYOUT-04** Use container queries and stable numerals.
- **SLOP-BOX-05** Never nest bordered panels in framed or filled containers. Inputs and code blocks may have an edge.
- **SLOP-CHROME-06** At most one exception marker per row or heading. Omit normal status badges.
- **SLOP-COPY-07** Remove generic explanatory subtitles and descriptions.
- **SLOP-ICON-08** Omit decorative leading icons on labeled buttons and secondary items.
- **SLOP-ID-09** Render short session names and omit raw UUIDs and executable paths.
- **SLOP-PLACEHOLDER-10** Limit input and textarea hints to 16 characters per language.
- **SLOP-DIVIDER-11** No stacked horizontal divider bars, repeated status footers or floating dock rows.
- **SLOP-CANVAS-12** Place one `.app-shell` inside `.app`. Keep its `8px 8px 8px 0` margin, 12px corners, subtle 1px edge and exclusive `--aui-shadow-canvas`. Inset PDF pages on a muted mat.
- **SLOP-META-13** Use `.ui-meta` or equivalent 12px monospace with tabular figures for paths, hosts, models, progress, durations, cron, branches and MCP counts. Use [PathLabel](viewer/src/ui/path-label.tsx) for single-line list paths. Shorten the middle, retain the filename and expose the full path on hover. Preserve the original value for operations.
- **SLOP-ACTIONS-14** Put secondary list controls in `.row-actions`. Fade them in on row hover and focus within without changing row dimensions. Keep them visible on touch and skip transitions for reduced motion.

Limit note text to 720px, with 48–64px gutters on wide screens and 1.75 line height. Keep related notes at the end. Use one sidebar connection summary, collapsed Herdr lists and a two-row composer. See [AGENT.md](./AGENT.md) for details.

See the [audit and verification guide](docs/ui-slop-audit.md).
