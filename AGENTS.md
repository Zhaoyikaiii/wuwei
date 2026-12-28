# UI design rules

Wuwei uses React with TypeScript. Before creating or editing `.tsx`, `.css`, or `.html` files, read and follow [AGENT.md](./AGENT.md).

## affectUI golden sample index

- **Before designing or changing UI**, fetch and read [affectUI’s live index](https://www.affectui.com/llms.txt) directly for the current task.
- Open the closest matching sample linked from the index for each UI pattern. Use it as the reference for layout, information hierarchy, density, interaction states, and motion. Compare the finished UI against the sample.
- Where a sample conflicts with Wuwei’s UI rules, follow the repository rules.

# UI Craft Rules (Anti-Slop / affectUI Aesthetic)

Where these rules specify different dimensions or surface tokens from `AGENT.md`, use the values below for the components they cover.

## 1. Architecture & Styling

- **Keep each component self-contained** in a single `.tsx` file with scoped CSS custom properties (`--ui-*`). Avoid Tailwind utility sprawl unless explicitly requested.
- **Support light and dark themes** automatically via both `.dark` and `[data-theme="dark"]` ancestor selectors.
- **Use container queries first** so components adapt inside narrow sidebars, split panes, and chat streams. Use `container-type: inline-size` and `@container` in place of viewport `@media` queries for layout.

## 2. Hard Negative Constraints (STRICTLY BANNED)

- **NO** purple, indigo, pink, or cyan gradients, neon glows, or blurred aurora blobs.
- **NO** sparkle (✨), robot (🤖), rocket (🚀), or brain (🧠) emojis or icons anywhere in the UI.
- **NO** oversized padding (`p-6`, `p-8`) or bloated border radii (`24px+`) on operational components.
- **NO** bouncy overshoot animations (`cubic-bezier` with values exceeding `1.05`) on enterprise or tool surfaces.
- **NO** empty decorative cards. Never wrap a single status line inside a titled card with a header, divider, and footer.

## 3. Density, Typography & Surface Tokens

- **Keep interactive rows and pills compact** with default heights of `32px–36px`, radii of `8px–10px`, UI text of `12.5px–13.5px`, and monospace metadata of `11.5px–12px`.
- **Prevent layout jitter** by applying `font-variant-numeric: tabular-nums` to all timers, token counts, percentages, costs, and coordinates.
- **Separate surfaces with hairlines** using `1px solid rgba(0,0,0,0.08)` in light mode and `1px solid rgba(255,255,255,0.08)` in dark mode. Keep elevation subtle (`0 1px 2px`) and never use heavy drop shadows.
- **Keep 95% of pixels neutral** with monochrome surfaces and text. Reserve semantic colors (green, amber, red) strictly for `6px–14px` status dots, icons, or diff deltas.

## 4. Stateful Motion & Accessibility

- **Apply Confirm & Fold** to completed approvals, resolved decisions, and finished sub-steps. Each must collapse into a calm one-line summary. Animate the details with `grid-template-rows` from `0fr` to `1fr` when expanding and reverse the transition when collapsing. Use `cubic-bezier(0.22, 1, 0.36, 1)` over `180ms–240ms`.
- **Make interactions accessible** with semantic `<button>` elements, keyboard navigation (`Escape` to close, arrow keys for menus), `aria-expanded`, `aria-live="polite"`, and `@media (prefers-reduced-motion: reduce)`.
