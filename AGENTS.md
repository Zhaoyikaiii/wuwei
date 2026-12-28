# Wuwei UI design rules

Read [AGENT.md](./AGENT.md) before editing TSX, CSS, HTML, UI TypeScript or frontend dependencies. Wuwei uses React with TypeScript.

## Simple, restrained, airy

- Fetch [Panelo](https://www.paneloui.com/components) and the [live affectUI index](https://www.affectui.com/llms.txt) for each UI task. Open the closest examples. Use Panelo for whitespace and hierarchy, affectUI for interactions and accessibility. This repository's rules take precedence.
- Center conversations, workflows and settings at up to 880px. Limit note text to 720px. Use 20/28/40px insets, 32–48px between sections and 6–10px between rows. Let content wrap. Remove dashboard summaries, nested cards, grid lines, repeated separators and ornamental icons.
- Use one canvas and one faint hover or floating surface. Set control radii to 8–10px, overlays to 12–14px. Use 400/500 weights and neutral ink at 88%, 48% and 28%. Use tabular figures.
- Use plain text navigation. Show secondary row actions on hover, focus within and touch. Keep tool summaries frameless, show details on demand and collapse confirmed decisions. Compare light, dark, narrow, keyboard and reduced-motion states with the examples.

## Blocking checks

Run `node viewer/scripts/ui-slop-lint.mjs` at repository root. The pre-commit hook checks the entire staged viewer and CI checks the full tree. All eleven rules block. Never exempt components, tests or legacy styles.

- **SLOP-DEP-01** Keep Radix, vaul, cmdk, class-variance-authority and tailwind-merge out of dependencies, imports and the lockfile.
- **SLOP-TOKEN-02** Use only `--aui-*` and scoped `--ui-<prefix>-*` for visual values. Literal values belong in [tokens.css](viewer/src/styles/tokens.css).
- **SLOP-DENSITY-03** No excessive rounding, heavy shadows or backdrop blur.
- **SLOP-LAYOUT-04** Use container queries and stable numerals.
- **SLOP-BOX-05** Never nest bordered panels in framed or filled containers. Inputs and code blocks may have an edge.
- **SLOP-CHROME-06** At most one exception marker per row or heading. Omit normal status badges.
- **SLOP-COPY-07** Remove generic explanatory subtitles and descriptions.
- **SLOP-ICON-08** Omit decorative leading icons on labeled buttons and secondary items.
- **SLOP-ID-09** Render short session names and omit raw UUIDs and executable paths.
- **SLOP-PLACEHOLDER-10** Limit input and textarea hints to 16 characters per language.
- **SLOP-DIVIDER-11** No stacked horizontal divider bars, repeated status footers or floating dock rows.

Limit note text to 720px, with 48–64px gutters on wide screens and 1.75 line height. Keep related notes at the end. Use one sidebar connection summary, collapsed Herdr lists and a two-row composer. See [AGENT.md](./AGENT.md) for details.

See the [audit and verification guide](docs/ui-slop-audit.md).
