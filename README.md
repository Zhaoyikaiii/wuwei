# Wuwei

[简体中文](README.zh-CN.md) · [Download the desktop app](https://github.com/Zhaoyikaiii/wuwei/releases/latest) · [Quick start](#quick-start) · [Reference](docs/reference.md)

**Wuwei is a local-first knowledge workspace for Markdown, PDFs and AI agents.** Read a paper, draft a note and explore related ideas on the same infinite canvas.

Open an existing Markdown folder or Obsidian vault without importing anything. Or try the built-in CS329Z demo to read a lecture alongside the course outline.

![The CS329Z course outline and the illustrated Agent Architecture lecture side by side on Wuwei’s infinite canvas](docs/images/wuwei-canvas-dark.jpg)

- **Infinite canvas.** Keep the outline in view as you follow links to lectures and related notes. [Columns](#read-two-notes-side-by-side) adjust as you open and close cards.
- **PDF excerpts.** Choose a paragraph in your note, then [select passages in a paper](#collect-passages-from-a-pdf). Wuwei inserts them in order with links back to the original pages.
- **Local Markdown.** Your notes stay in their original folder, so you can keep using your favorite editor. Wuwei stores its search index outside the vault and can rebuild it from your files.
- **AI agents.** Connect Codex or Claude Code through [MCP](docs/reference.md#mcp). In the demo, ask your agent, “Which lectures haven’t I started yet? Check the 待开始讲次 shared view.”

## Quick Start

The installation scripts download and launch the latest desktop release from GitHub. You don't need Go, Node.js or Rust. This guide covers `main`. Check the [release notes](https://github.com/Zhaoyikaiii/wuwei/releases) for features in published builds.

**macOS (Apple silicon) and Linux (x64)**

```sh
curl -fsSL https://raw.githubusercontent.com/Zhaoyikaiii/wuwei/main/scripts/install.sh | sh
```

**Windows (PowerShell, x64)**

```powershell
irm https://raw.githubusercontent.com/Zhaoyikaiii/wuwei/main/scripts/install.ps1 | iex
```

**Homebrew (Apple silicon)** — Install and launch Wuwei with the [Homebrew cask](https://github.com/Zhaoyikaiii/homebrew-wuwei/blob/main/Casks/wuwei.rb).

```sh
brew install --cask Zhaoyikaiii/wuwei/wuwei && open -a Wuwei
```

If you installed Wuwei with Homebrew, run this command to upgrade.

```sh
brew upgrade --cask Zhaoyikaiii/wuwei/wuwei
```

For a manual install, download the `wuwei-desktop-` archive for your system from [GitHub Releases](https://github.com/Zhaoyikaiii/wuwei/releases/latest) and extract it.

### Read two notes side by side

1. Choose **Try the CS329Z demo** on the welcome screen, or **Open a Markdown or Obsidian folder…** to work with your own files.
2. In the demo, select **Quick views → 待开始讲次** (lectures to start). Open **Agent Architecture** and **History of Agents**.
3. Click **Tile cards** below the canvas, or press `Space`, `f`, then `m` on the canvas. Choose **Columns** from the adjacent menu to keep the layout updated as you open and close cards.

## Collect passages from a PDF

1. Drop a PDF onto the canvas or follow a link to one in your vault, such as `[Paper](paper.pdf#page=3)`. Open the destination note alongside the PDF.
2. In the note, choose **Edit**, click a blank line or paragraph, then choose **Collect PDF selections here** in its toolbar. Each time you select text or draw a box in the PDF, Wuwei inserts an excerpt and a source link into the note.
3. With the PDF focused, press `⌘Z` or `Ctrl+Z` to undo one excerpt at a time, or `Esc` to stop. Wuwei flags duplicate selections from the same location. Open **Excerpts** in the PDF toolbar to search and jump back to a note.

The [PDF reader](docs/reference.md#pdf-contents-and-search) opens password-free PDFs up to 128 MiB. Dropping a file copies it to the attachment folder, with a limit of 32 MiB per file. A box selection embeds a PNG, any available text and a link to the original area. Use **More PDF actions** to open a second view. On desktop, you can also recognize scanned text locally or convert a formula to LaTeX with a vision-capable auxiliary model.

**Save important OCR corrections in a note.** The [OCR text layer](docs/reference.md#recognize-scanned-text-and-formulas) lives only in the local index. Replacing the PDF or clearing the index cache removes it.

## Working with your notes

- **Writing and tabs.** Existing notes open in **Read** mode. Choose **Edit** to change a paragraph in place or **Source** to edit the full Markdown file. Turn on typewriter scrolling to center the current line. Choose **Set as tab area** to keep [multiple tab areas](docs/reference.md#tabbed-reading-container) in one group.
- **Search and shared views.** Press `⌘K` or `Ctrl+K` to [find notes, PDF names and text across the vault, annotations, terminals and groups](docs/reference.md#search-the-workspace). [Save as shared view](docs/reference.md#save-and-share-a-view) stores note filters in `.wuwei/views.yaml`.
- **Resume your work.** Save a layout snapshot or [sync groups, tasks and reading positions](docs/reference.md#switching-devices-and-closing-a-vault) through Git. Terminal sessions stay on their host machines. Check their status in the [Herdr inbox](docs/reference.md#herdr-inbox).
- **Follow a task.** Open the [personal assistant](docs/reference.md#personal-assistant) from a [Kanban card](docs/reference.md#kanban-in-quick-views), assign work in [Project overview](docs/reference.md#project-overview) and follow live tool calls in the [mobile Herdr console](docs/reference.md#mobile-herdr-console).
- **Translation and summaries.** On desktop, translate selections or [whole PDF pages](docs/reference.md#translate-pdf-pages). Configure **Settings → Auxiliary model** per vault for polishing and summaries. Check the receiving service before sending text. MyMemory may retain text, so only send public content.
- **AI clients.** Under **Settings → Agent → MCP**, choose a machine and client, then click **Connect Wuwei**. You can also [configure MCP manually](docs/reference.md#mcp) to query shared views and check edits against `schema.yaml`.

Explore the [CS329Z course](examples/CS329Z/README.md), [projects and tasks](examples/Workspace/README.md) and [research](examples/research) sample vaults for more examples.

![Quick views and the schema properties for lecture progress, mastery and review in light mode](docs/images/wuwei-schema-light.jpg)

## Build from Source & Development

Install the Go version in [go.mod](go.mod), Node.js 24, [just](https://github.com/casey/just) and rustup. The PDF reader uses Rust and WebAssembly. The commands below select the [CI toolchain](.github/workflows/ci.yml) for this shell. Run them from the repository root.

```sh
rustup toolchain install 1.100.1
export RUSTUP_TOOLCHAIN=1.100.1
just setup
just web examples/CS329Z
```

Open the [local web viewer](http://127.0.0.1:5173/). To [build and launch the desktop app](docs/reference.md#build-the-desktop-app), put Go's binary directory on your `PATH` and replace the last line with `just run`. In PowerShell, use `$env:RUSTUP_TOOLCHAIN = "1.100.1"` in place of `export`.

Desktop releases include `wuwei-hostd`. To build it with embedded Herdr from source, install Zig 0.16.0 and run `just build-hostd-release` after `just setup`. To run on other machines, [connect hostd over WebSocket](docs/reference.md#connect-a-machine-over-websocket).

Run `just fmt` to format Go code, `just lint` for static checks, `just lint-complexity` for advisory warnings and `just test` for tests. Run the [browser regression suite](viewer/README.md#前端检查) separately.
