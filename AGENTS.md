# UI design rules

Wuwei uses React with TypeScript. Before creating or editing `.tsx`, `.css`, `.html`, UI-related `.ts` or frontend dependencies, read and follow [AGENT.md](./AGENT.md).

## affectUI golden sample index

- **Before designing or changing UI**, fetch and read [affectUI’s live index](https://www.affectui.com/llms.txt) directly for the current task.
- Open the closest matching sample linked from the index for each UI pattern. Use it as the reference for layout, information hierarchy, density, interaction states, and motion. Compare the finished UI against the sample.
- Where a sample conflicts with Wuwei’s UI rules, follow the repository rules.
- Compare light and dark themes, narrow containers, keyboard focus and reduced motion against the chosen samples before handing off.

## Mandatory Anti-Slop checks

- **SLOP-DEP-01** — Never declare or import `@radix-ui/*`, `radix-ui`, `vaul`, `cmdk` or `class-variance-authority`. Rewrite required behavior as a dependency-free single-file component. Inspect the lockfile for indirect dependencies. Avoid shadcn scaffolding and `tailwind-merge`.
- **SLOP-TOKEN-02** — Every color, radius, shadow and easing must reference `--aui-*` or `--ui-<prefix>-*`. Literal values belong only in token declarations in [tokens.css](viewer/src/styles/tokens.css). Remove legacy aliases and raw fallbacks. Ban default Tailwind colors and gradients.
- **SLOP-DENSITY-03** — Ban oversized radii, heavy shadows and backdrop blur, including `rounded-2xl`, `rounded-3xl`, `shadow-2xl` and `backdrop-blur-xl`. Keep routine edits inline, reserve dialogs for blocking tasks and use flat rows for long lists.
- **SLOP-LAYOUT-04** — Use `@container` for component width breakpoints. Ban viewport width media queries including range syntax. Numeric classes for timers, metrics, counts and token consumption must declare `font-variant-numeric: tabular-nums` or use `var(--aui-font-mono)`.

Run `node viewer/scripts/ui-slop-lint.mjs` from the repository root. The default exit code for violations is 1. Fix new findings before submission. In phase one, the Git hook scans the staged viewer snapshot and CI uploads a full JSON report with `--report-only`. Remove the flag in both [.githooks/pre-commit](.githooks/pre-commit) and [ci.yml](.github/workflows/ci.yml) after cleanup. Never exempt existing components, vendor samples or legacy CSS. See the [audit and migration checklist](docs/ui-slop-audit.md).

# UI Craft Rules (Anti-Slop / affectUI Aesthetic)

## 1. Architecture & Styling

- **Keep each component self-contained** in a single `.tsx` file with scoped CSS custom properties (`--ui-<prefix>-*`). Avoid Tailwind utility sprawl.
- **Support light and dark themes** automatically via both `.dark` and `[data-theme="dark"]` ancestor selectors.
- **Use container queries first** so components adapt inside narrow sidebars, split panes, and chat streams. Use `container-type: inline-size` and `@container` in place of viewport `@media` queries for layout.

## 2. Hard Negative Constraints (STRICTLY BANNED)

- **NO** purple, indigo, pink, or cyan gradients, neon glows, or blurred aurora blobs.
- **NO** sparkle (✨), robot (🤖), rocket (🚀), or brain (🧠) emojis or icons anywhere in the UI.
- **NO** oversized padding (`p-6`, `p-8`) or bloated border radii (`16px+`) on operational components.
- **NO** bouncy overshoot animations (`cubic-bezier` with values exceeding `1.05`) on enterprise or tool surfaces.
- **NO** empty decorative cards. Never wrap a single status line inside a titled card with a header, divider, and footer.

## 3. Density, Typography & Surface Tokens

- **Keep interactive rows and pills compact** with default heights of `32px–36px`, radii of `8px–10px`, UI text of `12.5px–13.5px`, and monospace metadata of `11.5px–12px`.
- **Prevent layout jitter** with tabular numerals or the mono token for all timers, counts, percentages, costs and coordinates.
- **Separate surfaces with hairlines** using 1px borders and a token for black at 8% opacity in light mode and white at 8% in dark mode. Keep elevation subtle (`0 1px 2px`) and never use heavy drop shadows.
- **Keep 95% of pixels neutral** with monochrome surfaces and text. Reserve semantic colors (green, amber, red) strictly for `6px–14px` status dots, icons, or diff deltas.

## 4. Stateful Motion & Accessibility

- **Apply Confirm & Fold** to completed approvals, resolved decisions, and finished sub-steps. Each must collapse into a calm one-line summary. Animate the details with `grid-template-rows` from `0fr` to `1fr` when expanding and reverse the transition when collapsing. Use `var(--aui-ease)` over `180ms–240ms`. Keep the curve `cubic-bezier(0.22, 1, 0.36, 1)` in the global token file.
- **Make interactions accessible** with semantic `<button>` elements, keyboard navigation (`Escape` to close, arrow keys for menus), `aria-expanded`, `aria-live="polite"`, and `@media (prefers-reduced-motion: reduce)`.
