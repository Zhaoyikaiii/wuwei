# Wuwei reference

[Home](../README.md) · [简体中文](reference.zh-CN.md) · [Desktop app](#desktop-app) · [Quick start](#getting-started) · [Shared views](#shared-views) · [Search](#search-and-retrieval) · [HTTP API](#http-api) · [MCP](#mcp)

**Search local Markdown notes and follow the links between them.** Wuwei builds a SQLite index you can recreate from your files. Read and edit notes on the canvas, browse project tasks in the sidebar, or ask an AI assistant to query the same shared view over MCP.

![The CS329Z course outline and an illustrated lecture side by side on Wuwei’s dark canvas](images/wuwei-canvas-dark.jpg)

[Download the desktop app](https://github.com/Zhaoyikaiii/wuwei/releases) or try [following the prerequisites in the CS329Z demo](#getting-started) in [Wuwei Viewer](../viewer/README.md).

## Desktop app

Extract the [desktop archive for your system](../README.md#quick-start) and launch Wuwei. When no vault is open, the welcome screen offers these choices.

- **Open a Markdown or Obsidian folder…** opens your existing files in place. No import or schema is required.
- **New vault** lets you choose [Personal notes](../examples/Personal/README.md), [Projects and tasks](../examples/Workspace/README.md), [Research and experiments](../examples/research) or [CS329Z course](../examples/CS329Z/README.md). Enter a **Vault name**, click **Choose location and create…** and select a parent folder.
- **Try the CS329Z demo** creates a copy of the course in `Wuwei/CS329Z` under your user configuration directory. Reopening the demo keeps your edits. Choose **CS329Z course** under **New vault** for a fresh copy elsewhere.
- **Recent** lists previously opened vaults. Removing an entry keeps the files on disk.

To switch vaults, open **Settings → Vault** (`⌘O` on macOS or `Ctrl+O` on Windows/Linux). You'll find the same choices there.

Choose **Use system language** (the default), **简体中文** or **English** from the **Language** menu in **Settings → Appearance** or on the welcome screen before opening a vault. The change takes effect immediately. The desktop app and browser each remember your choice locally. Note content and custom names stay unchanged.

### Read and write on the canvas

Open **Quick views** at the lower left and choose a quick view to see matching notes in the sidebar. Press `⌘K` (`Ctrl+K` on Windows/Linux) to search by text, property or folder (**Entities**) or follow a hierarchy or relation from a note (**Relations**). Follow a link, backlink, or **Related notes → Relation query** result to open the next note on the canvas. The standalone app embeds Wuwei Viewer and calls the Go index directly.

Existing notes open in **Read** mode. Click or select text without changing the layout. Click the copy button at the top right of a code block to copy the entire block. You can also hover over the block or select part of it and press `⌘⇧C` (`Ctrl+Shift+C` on Windows/Linux). The standard copy shortcut copies only the selection.

New notes open in **Edit** mode. In an existing note, choose **Edit** and click a paragraph to edit it in place. Click an empty line between paragraphs to insert a new paragraph, or click below the last paragraph to continue writing. Leaving the empty line without typing keeps the file unchanged.

Live preview reveals the Markdown for bold, italic, strikethrough, inline code and links as the caret or selection reaches them. In lists, only the current or selected lines show their markers. You can check off other tasks without moving the caret. Press `Enter` to continue a list or quote. A new bullet task starts unchecked. Press `Enter` on an empty list item to move up a level or return to the body text.

Use the up and down arrow keys to move between paragraphs. Press `Esc` to stop editing. Reopening the note restores your reading position. In **Edit** mode, focus the note body and press `Enter` to resume at the last caret position.

- Type `/` on an empty line and use the arrow keys and `Enter` to insert a heading, list, quote, code block, table or divider. Use `/meeting`, `/journal` or `/review` for a dated template.
- Select text within one paragraph to toggle bold, italics, strikethrough or inline code, or insert a link. Paste an HTTP or HTTPS URL over a selection to use that text as the link label. Brackets, quotes and backticks close automatically.
- Press `Tab` to nest a list item and its children under the previous item, or `Shift + Tab` to move them up one level. Drag the handle along the left edge of a block to move a paragraph, heading or list. Click a wikilink to open its target.
- Click a rendered table cell to edit its contents, rows or columns. Click a local embedded image to drag its resize handle, adjust alignment or add a caption. Choose **Apply** to update the Markdown or **Cancel** to discard the changes. Wuwei stores layout in the image label, such as `![[river.png|Morning|center|360]]`. The image file stays unchanged. Other Markdown readers may treat the layout as plain label text.
- By default, editing keeps the page in place until the caret approaches an edge. Use the crosshair button to enable **Typewriter scrolling** to center the current line. Live preview, source and focus writing share this setting. You can still scroll freely to reread text. The `/` menu opens above or below the line to fit the window, even with centering off.
- Click the expand icon for **Focus writing**, where you can also turn on paragraph highlighting. Both views share a draft. Reading time excludes frontmatter and assumes 400 CJK characters or 220 other words per minute.
- Click the clock to compare a saved **Note version** with the current text. Local history keeps up to 15 versions per note and 100 versions or about 16 MiB per vault. Restoring backs up the current version and checks the disk revision before writing.

Use **Source** to edit the entire note. The **Properties** tab edits frontmatter. Both editors and the property form share autosave, local draft recovery, and disk conflict handling. Double-click the card header to expand it for longer writing sessions. Reading cards also render KaTeX formulas, syntax-highlighted code blocks, Mermaid diagrams, callouts, interactive task checkboxes, clickable `#tags`, note/heading embeds, and local image or PDF assets.

Press `⌘N` (`Ctrl+N` on Windows/Linux) or double-click blank canvas space to start writing Markdown. In the [Projects and tasks template](../examples/Workspace/README.md), open the example project and choose **Related notes → ＋ New task**. Enter a name and Wuwei fills in the project link and the initial `todo` status.

Choose **Related notes → ＋ Link new note** to create a linked note with a choice of relation and direction. Right-click notes to move, archive or trash them. Settings include schema management and local BGE model selection.

### Tile cards

Click the tile button on the bottom toolbar or press `SPC f m` to arrange visible notes, PDFs and terminals together. A tab group occupies one tile. Resizing a card locks its tile size. Click the lock in its title bar to release it.

Use the arrow next to the tile button to choose **Columns**, **Rows** or **Grid** for this group. Cards reflow when you open, close, minimize or restore them and when you resize the window. Columns respect locked widths and rows respect locked heights. The last remaining card fills the canvas and releases its size lock. Choose **Free layout** to stop automatic tiling and keep the current positions.

### Search the workspace

Press `Ctrl+K` or `⌘K` and enter a keyword in Entities using full-text or hybrid search. Choose notes, PDF, highlights and comments, terminals or groups. Use the arrow keys and Enter to open a result. Expanding the query filters switches to note search.

When you open a vault, Wuwei indexes PDF paths and page text locally in batches, skipping ignored paths and symbolic links. Search includes unopened PDFs. A text result opens the matching page. Scans need a text layer. After adding or replacing files outside Wuwei, choose **PDF → Refresh PDF index**. Interrupted jobs resume from the last saved page.

Annotation results cover documents recorded on this device, including quotes, comments and replies, excluding trash. Terminal results match card titles, machines, programs and directories in this group. Terminal output stays out of search.

### PDF contents and search

Drop one or more PDFs on the canvas or choose **Import PDF**. Wuwei copies each file to the attachment folder, adds a number if the name is taken, and opens a card. The upload limit is 32 MiB per file. You can place larger files directly in the vault. The reader supports password-free PDFs up to 128 MiB.

Choose **More PDF actions → Open another view in a new card** to compare pages in the same group. Each card remembers its own page, scroll position and zoom. Views share bookmarks, annotations and excerpts. **Create a PDF reading note** starts a draft with a link to the current page.

Hover over the icons for Contents, Area and Excerpts to see their labels and the excerpt count. The list icon opens a floating panel. Switching between chapters, thumbnails, bookmarks, notes and search keeps the PDF at its current width. Expand bookmarks, filter headings or jump to a section. The reader uses the exact position when the bookmark specifies one and marks the current section as you scroll.

Click the magnifier or press `Ctrl+F` / `⌘F` to search this PDF locally. Results are grouped by page. Click a result to visit its first match, then use `Enter` and `Shift+Enter` to move between matches. `Esc` closes the panel and clears the temporary highlight. Searches do not create annotations. PDFs without bookmarks remain searchable if they have a text layer.

Back and Forward restore jumps within the card, including positions on one page. Ordinary scrolling adds no entries. The contents panel also provides the following views.

- Pages renders thumbnails on demand. Click one to jump.
- Bookmarks saves positions locally by vault and PDF path. Bookmarks support names, groups and deletion.
- Notes groups highlights, comments, excerpts and note links with `#page=` by section. Select a mark to revisit the PDF or a citation to open its note. Links without coordinates use the first heading on their page when available.

Open a note and PDF side by side. Choose **Edit** in the note, click a blank line or paragraph, then choose the quote icon (Collect PDF selections here) in the note toolbar. A line marks the insertion point after the current block or at the end if there is no caret. Drag over text or draw an area in the PDF. Each release inserts the next excerpt with a source link. Press Esc in the PDF or click × beside the destination name to stop. Collection also stops when you switch groups, hide the destination note or hide the last PDF.

Click Undo in the confirmation or press Ctrl+Z (⌘Z on macOS) in the PDF to remove one excerpt at a time. To move the insertion point, click another paragraph or blank line in the note and choose the pointer icon beside the quote icon. Moving the insertion point or stopping collection keeps existing excerpts and clears the undo history. If the note changes independently, the next undo or insertion stops collection to protect those edits.

During collection, Wuwei skips an excerpt already in the destination note if its PDF, page range, coordinates and text match. Choose Show existing excerpt to find it or Append anyway to keep a copy. You can also keep selecting other passages.

After inserting a linked PDF excerpt, choose View note to jump to the new paragraph. The quote icon in the PDF toolbar opens a list you can search by excerpt text, note title or path. Choose This page to include only excerpts that cover the current page. Click a result to open the note at that paragraph or press Enter to open the first result. The target icon on the right takes you back to the passage in the PDF.

With **Area**, draw a rectangle on one page. Wuwei appends the selection to the default note or opens the note picker if needed. The Markdown excerpt embeds a PNG from the attachment folder, any available text and a link back to the original area, even in plain text mode. Undo keeps the image file available to any other notes that use it.

### Recognize scanned text and formulas

On desktop, open **More PDF actions** and choose **Recognize page text** or **Select text or a formula to recognize**. The default **Local OCR** uses Vision on macOS. On other platforms, install Tesseract on the command path with English language data and optionally `chi_sim` for simplified Chinese.

For a full page without native text, review the local OCR output and choose **Save text layer**. Keep the same number of lines so the reader can estimate word positions within each line. You can then search, select or translate the text, or choose **Remove local layer**. Wuwei stores this layer in the local index and leaves the original PDF intact. Replacing the file or clearing the index cache removes the layer. Save important corrections in a note.

**Model OCR** and **Formula to LaTeX** require a vision-capable auxiliary model in Settings. Check the preview, endpoint and model before clicking **Send image and recognize**. Only that action sends the preview image. Review, edit and copy the result or append it to a note. Formulas are inserted as Markdown math blocks with source links.

### Translate PDF pages

In the desktop PDF toolbar, choose **More PDF actions → Translate page** and check the service and languages. Opening the panel extracts text locally. Scanned pages require a text layer. Wide cards show the translation on the right and narrow cards below the PDF. **Translate this page** sends just the current page. **Translate as I read** waits until you stay on a page for about 750 ms before sending it. It pauses on inactive cards and never prefetches later pages. Use **Stop translating** in the panel header, change service or language, or close the panel to end continuous translation.

Pages are sent in sequence to the selected service in chunks of up to 16,000 characters for the model or 500 UTF-8 bytes for MyMemory. Check your provider’s charges and quota. Only send public text to MyMemory, which may retain it. **Retry** resumes at the first unfinished chunk. The panel holds up to 16 results in memory by page, languages and service. Closing the panel clears them. Nothing is written to the PDF or notes.

### Translate, polish and summarize with an auxiliary model

On the desktop canvas, select text in a PDF, note, code block or source editor. Click the **Translate** icon next to the quotation marks in the bottom toolbar to send the selection immediately. Selecting text alone sends nothing. The bubble shows progress and the translation. Press `Esc`, click the icon again or click outside to dismiss it and cancel pending requests.

Choose a provider and target language under **Settings → Auxiliary model → Translate selection** or use the gear beside a translation. For MyMemory, also choose the source language. Wuwei saves these preferences on this device for each vault. It defaults to the configured model, or MyMemory when no model is configured. Hover over the icon to check the destination and languages. Only send public text to MyMemory.

Select up to 16,000 characters. Wuwei splits long selections into requests that fit the provider’s limit. The bottom toolbar uses only the chosen service. **Retry** resumes with the first unfinished part.

- **Google Translate** opens in your browser from the note’s **Translate, polish and summarize** panel. The selection (up to 5,000 characters) appears in the URL and may remain in browser history. Paste the translation back into Wuwei to use the result.
- **MyMemory** returns translations to Wuwei. Select the source language and send up to 500 UTF-8 bytes per request. The [anonymous quota](https://mymemory.translated.net/doc/usagelimits.php) is 5,000 characters per day. Only send public text because the service may retain it long term.
- **Side by side** shows the source and translation together. Save the translation as a comment on a PDF or note, then open the margin notes and select **Side by side** to see the pair while reading. Switching views makes no translation request.
- **Fallback** in the note’s **Translate, polish and summarize** panel is available when the model is configured and the selection fits the MyMemory limit. Opt in for one request to retry once with the other provider on failure. Google Translate only opens on click. Polishing and summarizing use the configured model exclusively.

In **Settings → Auxiliary model** on desktop, enter the base URL of an OpenAI-compatible Chat Completions service (for example, `https://api.openai.com/v1`) and the API key. Wuwei automatically requests /models at that address. Choose a chat model from the list. A single result is selected if the field is empty. Refresh the list or enter a custom model ID as needed. Re-enter the key after changing the service address. Remote services require HTTPS. Local loopback services can use HTTP. **Test connection** sends a fixed test message and may incur provider charges. Click **Save** to apply the configuration.

Select text in a note, the source editor or focus mode and click **Translate, polish and summarize** in the toolbar. You can also type directly in the bubble. Choose an action and, for translations, a target language. Review the text, destination and model, then click the action button to send up to 16,000 characters. Preview or copy the result. With a selection in the editor, choose **Replace selection** to apply the result in one undoable edit. If you edit the input in the bubble, you can only copy the result.

After using the bottom toolbar to translate a selection in a PDF or rendered note, review the result and choose **Add note** to edit and save an annotation, or **Append to note** to select a destination and section. Keeping the source link saves the original quote and its citation above the result. Plain text mode appends only the result.

Wuwei calls the auxiliary model directly without starting an agent. Each vault has its own configuration. **Save** encrypts the API key, base URL and model name together in `.wuwei/auxiliary/model.enc` inside the current vault. Wuwei adds Git ignore rules for this file and temporary files. The system credential manager stores the decryption key by vault path on this device. Keep a copy of the original API key so that you can configure it again after moving the vault or switching computers.

Choose **Copy previous settings to this vault** to import an older desktop configuration. The original credential remains in system storage. Leave the key blank to keep it when changing models. Changing the base URL requires re-entering the key. Choose **Remove** and confirm to delete the encrypted file and its local decryption key for this vault only.

### Tabbed Reading Container

Choose **Set as tab area** in a note card's header. A group can have multiple tab areas. A new note opened from a link inside a tab area opens there. Otherwise Wuwei prefers the most recently used visible tab area. If the note is already open, Wuwei focuses its existing card or tab.

- Click a tab in the top bar to switch notes, or use the left and right arrow keys with a tab focused. Click **+** to search for another note.
- Click **×** to close a tab. With two or more tabs, use the detach button on a tab to open it as a separate card.
- **Gather other unpinned cards** brings the group's other visible, unpinned note cards into the tab bar. Pinned and minimized cards stay where they are.
- **Unset tab area** stops routing new notes to that card. Existing tabs stay together.

### Keyboard Navigation and Neovim Motions

Wuwei provides a customizable Neovim-style keybinding system with a live **which-key** HUD and an interactive tutorial (`g ?`). Open **Settings → Keybindings** (`SPC u k`) to customize any binding or change the leader key (default: `Space` / `SPC`).

Use the magnifier at the bottom of Settings to find a page. When recording a shortcut, restoring a single default or changing the leader, Wuwei lists exact matches and prefix conflicts. Choose **Replace bindings** to clear the listed shortcuts, or press Esc to cancel. **Undo** restores the previous shortcut configuration.

- **Find and jump.** Press `SPC SPC` to browse the active quick view (use `Tab` / `Shift+Tab` to switch views or all notes, `↑`/`↓` to select, `Enter` to open, or type to fuzzy-filter by name), `SPC /` for vault-wide full-text grep, `SPC f f` (or `⌘K` / `Ctrl+K`) for search and commands, `g r` for the current note's relation tree, `g v` for the quick view tree, `SPC w l` for the workspace note list, and `g SPC` to follow the focused link or node.
- **Read and edit.** Scroll with `j`/`k`, jump with `gg`/`G` and `[[`/`]]`, search within the active note using `/` / `?` (`n` / `N` for matches), and press `i` to toggle source editing.
- **Cards, Dock, and workspace groups.** Move spatially across note cards and canvas terminals with `Shift+Arrow` (or `h`/`l` between adjacent cards/tabs), cycle open notes and terminals with `Ctrl+Tab` or `Alt+Tab`, tile visible cards and canvas terminals with `SPC f m`, toggle fullscreen with `Ctrl+Enter` (`⌘Enter`), resize with `Ctrl++`/`Ctrl+-`, minimize/restore via the Dock with `Ctrl+↓`/`Ctrl+↑` (`g m` focuses the Dock), close with `Ctrl+W` (`SPC b d`), and switch workspace groups with `Alt+1`–`9`.
- **Paths and schema map.** Use bottom-left breadcrumbs or `SPC y p` (copy absolute path), `SPC y r` (copy relative path), and `SPC f o` (reveal in Finder / Explorer). Press `SPC s m` to open the non-modal visual Schema ER diagram and rule inspector—even vaults without `schema.yaml` display an inferred folder graph.

### Personal assistant

Press `⌘⇧Y` or `Ctrl+Shift+Y` on the canvas to ask about the current note or selection. Open **Today’s briefing** to review task updates, or use `@` to draft a message for a Herdr session. Check the recipient and text before sending. The web viewer also offers a full-screen chat at `/personal`.

### Kanban in Quick Views

Click the board icon on the canvas toolbar or press `G B`. Wuwei opens the board pinned to this workgroup, then falls back to the first configured board, a task view without a status filter, or the first view with an enum property.

Use the board icon beside a Quick View to explore its results on the canvas. Choose an enum property for the columns. A view filtered by status initially keeps that filter. **All statuses** temporarily clears only the status condition. Search and parent filters narrow the board locally.

Open a card to read the original note. Drag it or use its menu to change the selected property in Markdown. The board checks the note's schema, transitions, current value and pending drafts before saving. The plus button in a column preselects its value for a new note in a single-entity view.

**Use board for this view** saves the layout in the shared view configuration. A view can specify `layout: kanban`, `group_by: status` and optional `card_fields: [belongs_to, priority]`. Pinning remembers one board per workgroup on this device. Closing a pinned board removes the pin.

On desktop or in the web viewer, click the chat icon on a card to draft a question about its note. Choose a Herdr session with `@` to send only the message text. You can opt in to logging progress in the note. For `task` cards grouped by `status`, a second checkbox allows transitions to `in_progress` and `blocked` subject to the schema. Moving the task manually takes precedence. Mark completion yourself. **Stop tracking** leaves the last update in place and keeps the session running.

Open **Today’s briefing** in the assistant to see tracked tasks and notes marked `blocked` or `in_progress`. The first visit shows all tasks. Later visits highlight changes since you last opened the list on this device. Switch to **All** to see the rest. A background refresh leaves the comparison unchanged. The briefing uses the local index and tracking records without calling a model or reading terminal output.

**Review request** rechecks the session and opens its terminal in the Herdr app on the computer running Wuwei. Decide there whether to grant permission. Return to Wuwei to resume the briefing. Open a task to inspect or copy the selected session’s **Review report**. It summarizes the turn, file changes, test commands and open issues from recent structured events. Missing records are marked explicitly. **Accept and finish** rechecks all linked sessions and keeps the task in place if the report changes.

### Project overview

Open **Project overview** from the canvas or assistant. Filter tasks by project, inspect prerequisites and see each linked session. Plan locally or send the goal to the configured helper model. Edit titles, instructions and prerequisites before creating notes. **Assign** lets you choose a different idle Herdr session per task. Review the instructions and status sync option before confirming delivery. The assignment view shows delivery and tracking results for each task. If delivery succeeded but tracking failed, check the receipt before taking further action. A handoff keeps the original session linked. Wuwei rechecks the source when you confirm and again when the queue processes the handoff. If the source session or its report changed, review the updated handoff before sending. All linked sessions must pass review.

While the window is open, reminders cover completion, pending review, unexpected exits, permission prompts, blocks lasting 30 minutes and prerequisites becoming ready. Starting a dependent task requires confirmation. Use the clock to snooze a task. Reminder history and snooze times are local to each device and vault. **Report** combines task updates, current outstanding work and timestamped activity from the latest session turns for today or the week starting Monday.

On a phone, open `/?view=tasks` on your existing web viewer to manage tasks. **View terminal** opens an interactive session already bound to this vault. Check the live prompt and enter your choice yourself. Closing the view detaches it and leaves the session running. The desktop assistant uses the in-process MyGo bridge and requires no separate web server.

### Herdr inbox

Click **Herdr inbox** at the bottom of the canvas or press `SPC w i`. If you have unread notifications, the badge shows their count and the inbox opens with **Unread** selected. If all notifications are read but some sessions need attention, the badge shows the session count and the inbox opens the **To do** list. Otherwise, it opens on notification history.

- The **Notifications** tab keeps the latest 100 entries for the current vault on this device. Entries include titles and status changes. Terminal output stays out of the log. **Mark all read** applies only to the filtered results. Select a group to mute it on this device.
- The **session list** lets you search across groups by title or directory and filter by machine, group or status. **Done** marks a completed turn. Normal exits appear under **Other** and failures under **To do**. Running time starts when Wuwei first observes the turn.
- Select a terminal in the **command palette** to highlight its row in the inbox. Choose **Open** to switch to its group and focus the terminal. For sessions linked to another vault, switch to that vault first. **Usage** shows provider metrics when available.

Herdr reports which group owns each terminal. Sessions can share a directory without being linked. In the session list, set the group filter to **Available to link**, select a row and choose a destination group. Then choose **Link only** or **Link & open**. To bring an existing terminal into the current group, use **Workspace terminals → Manage terminals → Other / Unlinked**. To resume a previous Codex or Claude session, choose **Workspace terminals → Resume**.

Each session identifies its local or remote machine. The machine filter shows connection states. Selecting a machine also shows its host name when available. Linking a session leaves its process on the original machine. Clients reconnect automatically. Once the machine reappears, open a session that is still running.

After an attachment fails, terminal cards try to reconnect up to five times while the same terminal remains live on the matching machine, address and group. Retries stop for authentication or permission failures and finished processes. Reconnection never replays commands or starts a new process.

### Performance

Open **Settings → Vault → Performance**. Timings start at page load or when a vault switch is detected. The index, interactive canvas, first graph frame and workspace check can overlap. Git pull duration covers the successful sync request at open. A dash indicates a pending or unavailable measurement. Native startup before page load is excluded.

Choose **Sample for 10 seconds** and continuously pan or zoom with the panel open. P95 gives the interval at or below which 95% of page frames arrived. Slow frames take at least 50 ms. Collapse the panel to cancel sampling. Refresh to update mounted note and terminal renderer counts and the estimated JS heap when available. The heap covers page scripts only.

Cards are interactive during graph layout. Distant notes load on approach and retain their reading positions. After about a minute off screen, terminals following output without a selection release the screen subscription and renderer while the Herdr session continues.

### Group usage and session digests

Open **Herdr inbox → Usage → Group usage** and select a group in the current vault. Wuwei counts Codex and Claude Code sessions still listed by Herdr and explicitly linked to that group. Each machine counts a given client and session ID once. Totals cover the full session, including usage before linking. Unavailable sessions show a reason and are excluded from the total.

Preview a summary from the group menu or its task list. Choose the option to extract highlights from linked sessions. Wuwei uses keywords to group recent assistant replies into progress, risks and next steps. It combines duplicate excerpts and labels their sources. Review the wording and any sensitive details, select the points to add to the draft and edit before saving. Only saving writes a note. Archiving alone never extracts highlights.

Both actions require Python 3 and readable CLI logs on the machine running the session. Usage queries return no conversation text. When you request highlights, remote machines return only excerpts and totals. Wuwei makes no model calls and excludes unsaved excerpts from workspace sync.

### Workspace history and snapshots

Click the clock in the group bar or press `SPC w h` to browse recent, edited and closed notes in this vault. Press `SPC w u` to reopen the last closed note. Edited notes come from local version history.

Right-click a group tab for its actions, or right-click the clock for the current group. Double-click a tab for settings. Closing unpinned cards keeps pinned notes, files and terminals. Quick snapshots use the group name and time. For a background group whose terminals have yet to load, quick snapshots save only the note layout.

Archiving hides the tab and retains the cards and tasks without creating a note or closing terminals. Archiving the last open group creates a blank group. Restore or permanently delete groups under **Archived**. The latest 20 archived groups are retained. Expiration removes the oldest group and its snapshots. Note files remain intact.

**Create from this template** copies the layout and resets tasks. **Summarize and archive** opens an editable draft with note links, tasks and observed session titles. Check it for private information, optionally link a task and save to archive. Cancel to keep the group open. The most recently deleted group and its snapshots can be recovered under **Archived** on this device. A Git checkout in launch settings serves as the fallback working directory. Vault sync only acts on the vault.

Use **Snapshots** to save the current group's cards, tabs, camera, terminal layout and launch target. Each group holds up to 12 snapshots plus one automatic backup before a restore. Restoring skips notes missing from the index and leaves their content untouched. Local snapshots omit terminal input, session credentials and the YOLO switch.

### Switching devices and closing a vault

Opening or switching to a vault at a Git repository root triggers a fast-forward-only pull from the tracked upstream. Retry from the status bar if local changes or divergence block the update. Branches without an upstream skip the pull.

**Sync workspace automatically** is on by default. Opening or closing cards and switching groups saves to `.wuwei/workspace.json` immediately. Moving cards, adjusting the view and scrolling save after a short pause. Closing the last card saves an empty group. Note files and named snapshots remain intact.

With the same vault on the same server, foreground clients check the layout every four seconds and on returning to the page. Remote updates wait for unsaved drafts. On a phone, tap **Notes** or open `/?view=notes` to see the current group, active note and open cards. Tap a note to read it. Going back leaves it open. The close button beside the note closes the card across devices.

Under **Workspace history → Devices**, disable automatic sync for this device or browser tab, choose **Save to vault** to save once, or **Pull and refresh** to reload the shared groups, active card, reading positions and camera. Local recovery snapshots keep the previous layout. If the file is missing, Wuwei uses the local workspace. When leaving a page, the browser attempts to save pending changes. Large layouts or offline requests may not finish in time.

For separate vault copies, include `.wuwei/workspace.json` in your Git sync scope. Workspace sync does not commit or push. Once the file reaches the local copy, Wuwei picks up the new layout.

The file includes the selected group, open and archived groups, archive times, relative note paths, pins, geometry, tabs, links, active cards, camera, reading positions, named snapshots and task lists. Use a named snapshot to preserve earlier layouts. Wuwei applies the theme, reading preferences and shortcuts when they are included in the file. Keep secrets out of names and task text. Note bodies stay in their original files. Private note paths, terminals, launch profiles, drafts and recent activity stay local. Update all devices before sharing layouts.

Transient network failures on open trigger retries after 15, 30 and 60 seconds. A failed offline push can resume on the next open only for the recorded commit. The status bar shows outgoing and incoming counts. Resolve diverged branches, staged changes and conflicts in the Git panel.

Under `SPC g c`, enable **Commit and push on desktop close or vault switch**. Idle and periodic sync enable it by default. Local-only mode disables it. Normal desktop close waits for saves, commits scoped files and pushes all pending branch commits to the upstream. Failed pushes leave local commits intact. Resolve existing staged changes or conflicts first. Forced termination, power loss and closing a browser tab cannot guarantee a sync.

To default to pushing on close in one clone, run `git config --local branch.main.wuweiPushOnClose origin/main` with the intended branch and upstream. An explicit checkbox choice takes precedence.

### Continuing work and reviewing the vault

- In the terminal picker, open **Resume** and select an online WS client and directory. Check the remote process before rebinding. Default groups match by directory, other groups by group ID. Rebinding revokes the previous workspace grant. Use the target CLI history for a finished Codex or Claude process.
- Under **Workspace history → Tasks**, track goals, check off steps, inspect live terminals and linked task notes, preview a summary, lock or unlock the list.
- In vault settings, check for broken links, cycles, duplicates, isolated notes and notes unchanged for 90 days. Optional background review waits 30 seconds after opening or indexing. Schema validation runs separately. Copy the review prompt for an agent to check AGENTS.md or preview a checklist before saving.

### Terminals, Git, and Agent Tools

Choose **Resume** in the terminal picker. Check the machine and directory, then choose Codex or Claude. Leave the ID blank to open the native `codex resume` or `claude --resume` picker, or supply a full session UUID. Reconnect to a live terminal first. After a process exits, available conversations depend on the CLI history for that account on the target machine.

- **Workspace and canvas terminals.** Press `Ctrl+/` to toggle the current vault and workspace terminal, `SPC g t` to open a shell, or `SPC t c` to place the terminal onto the infinite canvas so it tiles alongside notes with `SPC f m`. Press `Ctrl+\` to switch focus between the canvas and sidebar/terminal, `Shift+Arrow` to escape terminal focus in any direction, `Ctrl+Enter` for fullscreen, and `Ctrl++`/`Ctrl+-` to zoom terminal font size.
- **Built-in Git workflow.** Inspect working-tree changes in a split Bezier diff view with `SPC g d` (respecting `.gitignore`), review and commit with `SPC g c`, pull and reindex with `SPC g p`, and push with `SPC g P`.
- **Sync commit scope.** Open `SPC g c` and expand **Sync commit scope**. Enter one case-sensitive repository path per line. For example, include `notes/`, exclude `notes/private/`, set a file size limit and save. A blank include list matches all non-ignored changes. Exclusions take precedence. Files over 10 MiB trigger a notice. The default has no size limit. Wuwei saves the scope locally per vault, branch and upstream.
- **Sync and manual commits.** Local idle commits, scheduled sync and Sync now use this scope. For a manual commit, adjust the checkboxes and press `Ctrl+Enter`. The scope controls which files enter new commits. Pull, merge and push still operate on the entire branch, including previously committed content.
- **Agent launcher and quota.** Press `g a` to focus or launch the workspace AI agent, and `SPC g u` to check remaining quota and reset windows across installed AI clients (Antigravity, Codex, Claude, Gemini). When workspace access is enabled, `wuwei-hostd` injects a workspace context hook for Claude Code and strips workspace credentials automatically when access is turned off.

Open [Workflows and the Workflow Designer](#entity-workflows) or Herdr terminals from the sidebar. View connected clients under **Settings → Machines & terminals** and skills under **Settings → Agent → Skill**.

### Connect a machine over WebSocket

Run Wuwei on the server that holds the vault. Each execution machine runs one `wuwei-hostd` user service with embedded Herdr. It initiates one outbound WebSocket connection for terminal I/O, tool activity, file operations and MCP requests. The client requires no inbound ports.

Upgrade Wuwei and `wuwei-hostd` together. The server uses the v2 loopback API for its local daemon. Other machines connect only over WebSocket.

1. Start the server with `wuwei -root /srv/notes -data /srv/wuwei -port 4317`. Keep the admin UI on a trusted network. Proxy `wss://notes.example/api/hostd/ws` to `http://127.0.0.1:4317/api/hostd/ws`, preserving the WebSocket upgrade and Authorization headers.
2. In **Settings → Machines & terminals → Devices → Add device**, choose the connection and the new device’s operating system. On mobile, tap the online count to open **Devices**. Download the signed release and transfer the ZIP securely. Use the Linux build for WSL and the Windows build for native Windows.
3. Enter a unique machine name and local MCP port, then select **Generate install command**. Run the command in the extracted folder. A code works once for five minutes. Issuing a new code for the same name invalidates the previous one. To keep the code out of shell history, run the following command, paste the code and press Enter. In PowerShell use `.\wuwei-hostd.exe`.

```sh
./wuwei-hostd install --server wss://notes.example/api/hostd/ws --pair -
./wuwei-hostd doctor
```

#### Direct connections

A client outside the private network needs only the WSS endpoint. Restrict the public proxy to the device WebSocket path and reject all other paths. Keep the UI, installers, MCP and pairing code issuance on the private network.

For a publicly trusted TLS certificate, put `{"server":"wss://notes.example/api/hostd/ws"}` in the server’s `<data>/hostd-direct.json`. For a direct IP connection with a private CA, see the [dedicated Caddy configuration](../examples/hostd-direct.Caddyfile). Set the public IP, bind address and local Wuwei port. Use a dedicated state directory. The server certificate must cover the IP used by clients. Save the public CA root as `<data>/hostd-direct.pem` and configure `{"server":"wss://192.0.2.1/api/hostd/ws","ca":true}` with the real address. Keep private keys on the TLS host.

**Direct to server** adds `--ca wuwei-hostd-ca.pem` when configured. The ZIP contains the public root, which the client trusts only for pairing, connections and upgrades with this server. The archive contains no pairing codes or device credentials.

#### Installation and management

Put the binary in a stable, user-writable directory such as `~/.local/bin` on macOS or Linux. The installer puts a supervisor copy in `.wuwei-hostd-supervisor/` next to the executable, registers it and starts the user service. Running install again refreshes the supervisor and reuses the pairing. It uses launchd on macOS, a systemd user unit on Linux and systemd-enabled WSL, and a per-user logon task on Windows. Install only on clients. Wuwei manages the server's local daemon.

| Client command | Purpose |
| --- | --- |
| `wuwei-hostd status` | Inspect the service manager, process, WS, Herdr and local MCP listener. |
| `wuwei-hostd doctor` | Check connectivity, Herdr response, MCP listener, device credential, release key and tools in the current environment. Exits with code 1 when core connectivity fails. |
| `wuwei-hostd logs --lines 40` | Read recent connection and update events. The service retains up to 200 entries without terminal contents, commands or tokens. |
| `wuwei-hostd start`, `stop`, `restart` | Control the WS connector. Existing Herdr terminals keep running. |
| `wuwei-hostd uninstall` | Remove the user service and local device credential. Also revoke access on the server when retiring a device. |

Installation needs a fixed local MCP port. Settings and events live under `~/.config/wuwei/` on macOS and Linux or `%LOCALAPPDATA%\Wuwei` on Windows. Protect `hostd-service.json`, which holds the device credential. Use `pair` in place of `install` to pair separately, then run `wuwei-hostd install` to reuse the pairing. For foreground debugging use `connect-ws`. Avoid reusing the name or port of a running service.

The server stores device profiles and credential digests in `hostd-identities.json`. Editing display names, groups or notes preserves terminal addresses. Disabling a device disconnects it and blocks upgrades. The client retries automatically after re-enabling. Revoked devices must pair again. Devices report CPU, memory, disk, disconnects, Herdr terminals and agent process counts about every ten seconds. When a version cannot be inferred from installation metadata, the UI shows installation status.

Open **Settings → Machines & terminals** to see the server and its WebSocket clients. The live total includes unbound terminals. The vault count only includes live terminals in the current vault. Select a machine to see its sessions or its MCP port to configure that machine. On mobile, tap the online count to see machines and filter sessions.

Expand the hostd row to see when the connection started, when the server last received a message, and the Herdr version. **Diagnostics and logs** shows tools available to the service, uptime and the last 60 events. After you confirm **Restart hostd**, the server waits for a fresh connection and a heartbeat. The server measures the WebSocket round trip on connection and sends a heartbeat every 20 seconds. Times use the browser’s time zone.

The server stores device metadata and the target version in `hostd-devices.json` in the data directory, shared across vaults. It saves on connection and disconnection and about once a minute while clients are online. After a restart, recorded clients appear offline until they reconnect. Removing an offline record leaves the device’s files and access unchanged. The device reappears when it reconnects with the same name.

**Target hostd version** defaults to the version bundled at server build time. Enter a full version such as `0.2.0` or switch back to the bundled version. Saving the target does not start an update. When a signed build is available, select **Update to** on the online client and check the machine, version and digest. The client downloads and verifies the build. WS and MCP disconnect briefly while Herdr terminals continue running. The server confirms the new version and a heartbeat after reconnection before reporting success.

When at least two clients have signed updates available, select the devices in the batch dialog. The server processes its in-memory queue one device at a time, even after the page closes. A device that reconnects while queued needs fresh confirmation. Failed updates can be retried individually and do not stop the queue. The UI tracks queueing, download progress, verification and reconnection.

#### Agent processes and metric trends

With hostd 0.1.8 or later, peers that negotiate `host.metrics.v2` show recognized Codex, Claude Code, Antigravity and Gemini CLI processes under **Devices → Agent processes**, including independently started processes. Basic samples contain the kind, PID, start time, uptime, CPU and resident memory. CPU is a percentage of total machine capacity. Only the identified process contributes resource usage. A wrapper that directly launches the same native CLI counts once. Up to 64 processes appear in descending CPU and memory order. A terminal number appears when a live terminal matches the PID and start time of the process or an ancestor. Older peers continue to exchange machine summaries.

**Optional details**　Each new pairing starts with details off. Choose **Include projects and session usage** under **Agent telemetry** when adding a device or run `wuwei-hostd install --agent-details` on a paired machine. Turn it off locally with `wuwei-hostd install --agent-details=false`. The option works with `install`, `pair` and `connect-ws`. Reusing a pairing retains the local choice. It is independent of `--collect-only`.

When enabled, the process list can include the working directory name, nearest Git repository directory name and linked workgroup ID. Usage comes from local Codex and Claude JSONL logs explicitly linked to live terminals. The reader prefers an `alma.session` label. When the label is absent, a local Hook can supply a `session_id` and agent kind, for example through `wuwei-hostd hook PreToolUse --agent-kind codex`. This requires a unique matching process of the same kind. Hook associations expire after 15 minutes without a matching Hook. They live in memory and require a new Hook after a disconnect.

Resuming a session in several terminals counts it once. Usage refreshes at most once every 30 seconds, for up to 64 sessions, 32 MiB per file and 64 MiB per pass. The UI shows the recorded model, cumulative tokens and latest task duration where available. Ambiguous, inaccessible, oversized or missing data is omitted. Metrics exclude full paths, command arguments, session IDs, prompts and conversation text. The server retains only the latest detailed sample while connected.

**Metric trends**　Expand the chart and choose one or 24 hours. Tap the chart or use the arrow keys to inspect a sample. The server keeps the last machine summary per minute for the most recent 1,440 minutes in `hostd-metrics.sqlite`, keyed by device ID. Summaries include agent process and queue counts. Writes normally run every ten seconds. A sudden shutdown can lose an uncommitted batch. History remains available offline and gaps stay blank. Revoking the device clears its history.

#### Usage and cost estimates across devices

Open **Devices → Agent overview** to rank processes by CPU or memory. Searching by device, group or note filters the overview too. It includes only online devices with process samples from the past 35 seconds.

With details enabled, project rankings sum cumulative tokens for active sessions. Matching Git repository directory names form one group across devices. When the repository is unknown, matching working directory names form a separate group. Each device deduplicates its own sessions. Usage appears under **Unassigned** if the process list was truncated, the terminal has no unique process of the right kind or the project name is missing. Sessions leave the ranking when they end. These totals cover only currently active sessions and cannot reconcile a billing period.

Starting with hostd 0.1.9, a session can report ordinary input, cache reads, cache writes and output when all four counts add up to the total and belong to a single model. Ordinary input excludes cached tokens. Output counts reasoning tokens once. Choose **Set model rates** and enter USD per million tokens. Leave unknown rates blank and enter 0 for free usage. Rates stay in the current browser or desktop client. Estimates skip sessions with mixed models, incomplete counts or a missing rate for a category in use. The page shows how many sessions contributed to the estimate. History stores only machine summaries.

#### Device alerts and recoveries

Edit rules under **Devices → Alerts and recoveries**. All devices and vaults on this server share `hostd-monitor.json` in the server data directory. Defaults flag CPU or memory usage at 90% or higher, free disk space at 5% or lower, at least 6,144 unacknowledged events or 60 seconds offline. The server also reports increases in dropped events between valid samples from the same worker run.

The server checks connection changes and repeats the check every ten seconds. It starts the offline timer when it first observes a disconnect on a device seen online since startup. A sustained breach generates one alert. A reconnect or a reading back within range generates a recovery. Live resource alerts disappear on disconnect or after 35 seconds without a sample. Missing readings cannot trigger recovery. Trends apply the current rules to show the latest alert of each kind in the selected period.

The server keeps the latest 100 changes in memory until restart. Revoking access clears that device's changes. Browser notifications start off. In a secure browser context that supports notifications, enable device notifications and grant permission to receive new changes while the page is running. Notifications omit device and project names. Select one to open the alert history.

#### 72-hour stability check

Run this on the machine hosting the Wuwei HTTP server once all devices are online and reporting. Adjust the port and device count and use a new output path.

```sh
python3 scripts/hostd-soak.py --port 4317 --duration 72h --interval 30s --expect 3 --output ./hostd-soak.json
```

The script polls only the loopback interface. `--expect` requires the exact online count throughout the run. To track selected devices, replace it with repeated `--device NAME` options. Each device needs at least 99% fresh coverage with no offline polls, reconnects, worker resets or new drops. The queue must remain available, peak below 6,144 events and finish empty. The default limits are 5% mean CPU per hostd process and 64 MiB growth between the first and last windows of mean resident memory. Adjust them with `--max-cpu` and `--max-growth-mib`. These checks are independent of the alert rules. The report contains anonymous statistics and failure codes. Runs shorter than 72 hours are marked `trial`. Only a passing run of at least 72 hours sets `accepted_72h` to true.

#### Collection only and offline delivery

New pairings allow both collection and execution by default. With hostd 0.1.7 or later, select **Collection only** when adding a device or run the following commands on that machine. Omit `--server` and `--pair` to use an existing pairing.

```sh
./wuwei-hostd install --server wss://notes.example/api/hostd/ws --pair - --collect-only
./wuwei-hostd doctor
```

`install`, `pair` and `connect-ws` accept this option and retain the local setting when omitted. Run `wuwei-hostd install --collect-only=false` on the client to restore remote execution. Collection only reports machine metrics, Herdr terminal status and Hook event summaries. Remote access is limited to diagnostics and service logs. Terminal operations, file and configuration management, MCP forwarding, remote restarts and remote upgrades are disabled. The MCP port serves only local health checks. Run `wuwei-hostd upgrade` locally to update.

If Herdr is unavailable or a local port is busy, hostd retries while continuing to report machine metrics over WS. **Devices → Runtime details** shows the latest sample, pending events, failures and dropped events. The counters reset when the worker restarts. Pending events survive. Check the Hook listener and queue under **Diagnostics and logs**. If hostd cannot open the queue file, fix the file or permissions and restart hostd.

**Hook setup**　Configure the agent to pipe JSON to a command such as `wuwei-hostd hook PreToolUse`. Terminals started through the new WS client inherit a local Hook URL and token that survive hostd restarts. In a locally started terminal or one created before the upgrade, use `wuwei-hostd hook PreToolUse --collector` to select the current user's paired collector. If `HC_TERMINAL_ID` is missing, supply the actual Herdr terminal ID with an option such as `--agent-id t9`. Protect `hostd-hook-<device-id>.json` in the settings directory.

**Delivery guarantees**　A successful Hook response means the client committed the summary to `hostd-outbox-<device-id>.sqlite3`. The limit is 8,192 pending events per device and 1 KiB per summary. New Hooks receive HTTP 503 if the queue is full or a write fails. A server supporting `host.event.v2` confirms each write after commit and deduplicates retries by device, stream and sequence. The server keeps the most recent 512 summaries across all devices in `hostd-events.sqlite`. Delivery to older servers is best effort. The client removes each event after the WS write completes.

Both event databases retain summaries such as timestamps, terminal IDs, status, recognized tool names and execution phases. They exclude commands, directories, conversation text and tool inputs and outputs. In normal mode a live connection can still carry full events. After a disconnect, hostd replays summaries and sends the latest machine sample. It never retries unfinished control commands automatically.

#### Publish and upgrade hostd

1. Generate an Ed25519 signing key once in a private directory on the build machine. Keep the private key out of source control and release directories. Use a trusted channel to provision its `.pub` file at `<data>/hostd-releases/release.pub` on the server and as `wuwei-hostd.pub` beside each client executable.
2. Build the version in `hostd/Cargo.toml` for each platform. Use the release names such as `wuwei-hostd-darwin-arm64`, `wuwei-hostd-linux-x86_64` or `wuwei-hostd-windows-x86_64.exe`. WSL uses the Linux build. Sign the binaries and place them with their generated `.json` files in the server’s `<data>/hostd-releases/<version>/` directory. Use a new version number for each release.

```sh
# Generate once in an existing private directory
go run ./cmd/hostd-release -init -key ~/.config/wuwei/hostd-release.key
# Sign all platform binaries in the build directory
go run ./cmd/hostd-release -key ~/.config/wuwei/hostd-release.key -dir ./dist-hostd
```

After pairing, run `wuwei-hostd upgrade --check` to check the signed target or `wuwei-hostd upgrade` to install it. Both commands use the saved credential.

Upgrades use the existing WS endpoint over WSS or loopback. The client rejects downgrades, platform mismatches, invalid signatures and SHA-256 mismatches. It runs the new binary with `--version` before replacement. The running connector verifies the signed installation receipt after a CLI upgrade and reconnects. A stopped service checks the new version on its next start.

Starting with hostd 0.1.5, a separate supervisor manages the WS worker. Web and CLI upgrades temporarily save the previous executable and an update record. The new worker has 35 seconds to bind MCP, verify Herdr and complete the WS heartbeat handshake. A successful start clears the backup. If startup fails, the worker exits early or the deadline expires, the supervisor stops only the trial worker, checks the backup digest, restores the previous executable and reconnects. The server matches the rollback to the release digest. See **Diagnostics and logs** for events. A network outage can trigger rollback and delay its report until connectivity returns.

Starting with 0.1.7, the trial also checks the Hook listener and local event queue. Collection only checks the local health port in place of MCP. If the previous hostd predates 0.1.5, run `wuwei-hostd install` once from the installation directory after upgrading to register the independent supervisor for recovery across reboots. Foreground `connect-ws` supervises the worker for the lifetime of the command.

On Windows, hostd 0.1.6 registers a native background launcher for the current user's **Wuwei Hostd WS** login task. It starts without opening a PowerShell or console window. A confirmed service upgrade from 0.1.5 updates the existing task for its next launch. Check **Diagnostics and logs** for the result. To apply the change immediately or repair registration, run `.\wuwei-hostd.exe install` in the installation directory. This reuses your pairing. Manual commands such as `status` and `logs` still print to your terminal.

Terminal addresses look like `devbox/t13`. After a disconnect, check the result of any pending command before retrying. The client MCP endpoint listens on `127.0.0.1:4318` by default. Choose another fixed port with `--mcp-port 4319`. In foreground mode, `--mcp-port 0` selects a free port. Tool history, session reports and configuration file management require Python 3 on the client.

### Open the server in a desktop window

Serve the viewer and API from the same HTTPS origin on a private network with access to the vault. Run `just client` and install the app for your platform from `build/client`. Put the server origin, for example `https://notes.example`, on its own line in the file for your operating system. Reopen the app to change servers.

- macOS uses `~/Library/Application Support/Wuwei/server.txt`.
- Windows uses `%APPDATA%\Wuwei\server.txt`.
- Linux uses `$XDG_CONFIG_HOME/Wuwei/server.txt`, usually `~/.config/Wuwei/server.txt`.

The window loads the server's web viewer. The server manages the notes and index. The window starts no local services and needs no hostd credentials. Each machine runs `hostd` independently, so closing the window leaves the WebSocket connection and the local MCP endpoint available.

#### Sign in through Tailscale Serve

On a personal server, [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve#identity-headers) can identify the device owner so the browser and desktop window open Wuwei without a second login. **Every untagged device owned by the configured account can access the workspace**, including old and future devices allowed by your tailnet policy. Tagged devices and other accounts receive HTTP 403.

The [Caddy configuration](../examples/wuwei-tailnet-web.Caddyfile) trusts identity headers from Serve over a private Unix socket. Keep the socket private and use Serve only. The [systemd service](../examples/wuwei-tailnet-web.service) runs separately from public HTTPS, hostd and MCP.

For a first installation on Linux, check that Serve port 8443 is free and the built viewer is readable at `/var/www/wuwei`. Tested with Tailscale 1.106.6, Caddy 2.11.9 and systemd 255. Run from the repository root.

```sh
sudo tailscale serve status
sudo install -Dm600 examples/wuwei-tailnet-web.Caddyfile /etc/caddy/wuwei-tailnet-web.Caddyfile
sudo install -m644 examples/wuwei-tailnet-web.service /etc/systemd/system/
sudoedit /etc/caddy/wuwei-tailnet-web.Caddyfile /etc/systemd/system/wuwei-tailnet-web.service
```

In the installed Caddyfile, replace `owner@example.invalid` with the exact Tailscale login and both occurrences of `notes.example.invalid` with the server's full Serve hostname. Keep `:8443`. In the unit, check both paths to `/usr/bin/caddy`. If the Wuwei HTTP API uses a different loopback port from 4317, add `Environment=WUWEI_PORT=…` under `[Service]` with the API port.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now wuwei-tailnet-web.service
sudo tailscale serve --bg --https=8443 unix:/run/wuwei-tailnet-web/http.sock
```

From an eligible device, open the printed HTTPS URL and check that `/api/status` returns HTTP 200. Back up `server.txt`, put the new origin in it and reopen the client. To remove this entry, restore the previous address and run the following commands on the server.

```sh
sudo tailscale serve --https=8443 off
sudo systemctl disable --now wuwei-tailnet-web.service
```

### Connect an AI client

Open a vault and go to **Settings → Agent → MCP**. Select the server or an online WS client, choose Codex, Claude Code, Antigravity or Cursor, then click **Connect Wuwei**. See [manual MCP configuration](#mcp) for other clients. The local app built with `just desktop` accepts the `mcp` subcommand and shares the `Wuwei/desktop` cache.

### Build the desktop app

To build from source, install the Go version specified in [go.mod](../go.mod), Node.js 24, [Rust 1.100.1](../README.md#build-from-source--development) and [just](https://github.com/casey/just). Run these commands from the repository root. `just setup` installs the MyGo CLI version specified in `go.mod`. Make sure Go's executable installation directory (`GOBIN`, which defaults to `GOPATH/bin`) is on your `PATH`.

```sh
just setup
just desktop
```

Desktop release bundles include `wuwei-hostd`. To build and test embedded Herdr from source, install Zig 0.16.0, run `just build-hostd-release` and then `just test-hostd`. Set `WUWEI_HOSTD_BIN` to the absolute path of your local binary to select it explicitly.

On macOS or Linux, run `just test-ws` to test terminal I/O, MCP forwarding and reconnection with an isolated Herdr instance.

For development, run `just setup` once, then use `just dev` to build the desktop frontend and launch the development app.

On Apple silicon the output is `build/darwin-arm64/Wuwei.app`. MyGo generates TypeScript bindings from the [desktop entry point](../cmd/desktop/main.go) and embeds `viewer/dist-desktop`. The app keeps per-vault indexes in `Wuwei/desktop` under the user cache directory. It stores up to ten recent folders and the optional model path in `Wuwei/desktop.json` under the user configuration directory. Canvas layouts and reading paths stay local to each vault. The executable accepts `-root` and `-model` on launch.

## Web viewer

Run these commands from the repository root to open the CS329Z demo vault in the browser. Skip `just setup` if you have already run it for this clone.

```sh
just setup
just web examples/CS329Z
```

Open [the local viewer](http://127.0.0.1:5173/). The start command launches the HTTP API and viewer together. See the [Viewer guide](../viewer/README.md) for controls, port overrides, and separate startup on Windows.

### Mobile Herdr console

Open a vault in a web viewer your phone can already reach. The phone layout opens automatically at widths up to 640 px. Use `/?view=herdr` or `/?view=mobile` to open it at any width, or `/?view=inbox` for alerts. `just web` listens on loopback by default. These links do not enable remote access.

In **Sessions**, select a machine and tap **New session**, or start one from the list of online machines. Enter an absolute working directory on the target machine or choose one from its sessions. For example, enter `cd ~/work` as the first command and tap **Start and run** to continue in that directory. Leave the command blank and tap **Open terminal** for an interactive shell. The session stays open when you return to the list.

Tap **Working directory** to browse folders on the selected machine. Type a prefix to narrow the list, tap a folder to descend, use the up arrow to move to its parent, or tap `~` to return home. Tap the path to fill in the current absolute directory. Suggestions list up to 32 folders at one level. Type `.` to include dot folders. Remote suggestions require hostd 0.1.4 or later. You can still type a full path when suggestions are unavailable.

Open a shell, tap the terminal and type at the cursor. Press Return to run the command. The shortcut row provides Esc, Tab, Ctrl+C and the arrow keys. Input goes directly to the selected terminal and stays out of chat history. The terminal resizes to fit the available space on your phone.

When Wuwei detects a foreground agent such as Codex or Claude in that shell, it opens **Activity**. Send messages, follow replies and expand tool calls there. Switch to **Terminal** for a read-only view of the output. When the agent exits back to the shell, direct input resumes. Chat drafts stay in the conversation.

If delivery is uncertain, check the terminal before retrying. Tool details for Codex, Claude Code and agy require Python 3 and readable CLI logs on the session host.

## Getting started

The [Stanford CS329Z · Engineering AI Agents demo](../examples/CS329Z/README.md) includes 15 Markdown notes, 176 figures and [six shared learning views](../examples/CS329Z/.wuwei/views.yaml). On desktop, choose **Try the CS329Z demo** and wait for indexing to finish.

On desktop or in the web viewer, press `⌘K` (`Ctrl+K` on Windows/Linux) and search for `CS329Z 学习首页`. Open the home page and follow [01 · Agent Architecture](../examples/CS329Z/lectures/01.Agent-Architecture.md). On its card, choose **Related notes → Direct links → Backlinks** and open [04 · 工具调用与 MCP](../examples/CS329Z/lectures/04.Tool-Use-and-MCP.md). Lecture 04 lists lecture 01 as a prerequisite in `depends_on`. Press `0` to see all three cards.

In a fresh copy, open **Quick views → 待开始讲次** (not started) to see all 11 lectures at 0%. In the **Properties** tab of lecture 01, set `study_status` to `in_progress`. The lecture now appears under **正在学习** (in progress). Check `needs_review` to include it in **待复习与薄弱点** (needs review) as well. Use the [progress dashboard](../examples/CS329Z/learning/Progress.md) to record where to resume.

### Try the HTTP API (optional)

To try full-text search through the HTTP API without an embedding model, use the Go version in [go.mod](../go.mod) and run these commands from the repository root.

```sh
CGO_ENABLED=0 go build -o bin/wuwei .
./bin/wuwei -root examples/CS329Z
```

On Windows, build with `go build -o bin/wuwei.exe .` and run `.\bin\wuwei.exe -root examples\CS329Z`. Replace `examples/CS329Z` with your own Markdown folder when ready. The server listens on `127.0.0.1:4317` by default.

After opening a vault, check `GET /api/status` for `indexing: false` and an empty or absent `error`. All POST, PUT and DELETE requests require `X-Wuwei-Request: 1`.

```sh
curl -s http://127.0.0.1:4317/api/status
curl -s http://127.0.0.1:4317/api/query \
  -H 'X-Wuwei-Request: 1' \
  -H 'Content-Type: application/json' \
  -d '{"mode":"keyword","q":"CS329Z 学习首页"}'
```

The first result is the course home page, [README.md](../examples/CS329Z/README.md).

When starting the [web viewer](#web-viewer) and API separately, add `-viewer-origin http://127.0.0.1:5173` to the server command to allow requests from the viewer.

Wuwei identifies notes by vault-relative path and takes the title from the first level-one heading or the filename stem. The index can be rebuilt. It lives in the user's cache directory by default. Use `-data` to choose another location outside the vault. To select a vault at runtime, omit `-root` and pass an absolute local path in the `root` field of `POST /api/library`.

[Worked example](#worked-example) · [schema.yaml reference](#schemayaml-reference) · [Agent workflow](#agent-workflow)

## Shared views

Open the [Workspace example](../examples/Workspace/README.md), select **Quick views → 进行中的任务** (tasks in progress). The list below shows [设计开箱即用的快捷视图](../examples/Workspace/projects/wuwei-onboarding/tasks/design-quick-views.md). Switching views leaves the open cards on your canvas in place.

| Where you open a view | What you see |
| --- | --- |
| Sidebar **Quick views** | The default is **All**. Choose **Last 3 days** or **Last 7 days** to filter by local calendar day. |
| Search (`⌘K` or `Ctrl+K`) | Select a shared view to load its filters and refine the query. |
| MCP `query_vault` and HTTP `POST /api/query` | The saved filters and the scope of your request apply. A [project query](#query-a-shared-view-by-project) can still match older tasks when the sidebar shows only three days. |

If the vault root is a Git repository, Wuwei uses local commit history to date changes to tracked notes. Moves and renames that preserve the content keep the previous update date. Wuwei uses filesystem modification times for uncommitted changes, untracked files and vaults without available Git history.

### Save and share a view

1. Press `⌘K` (`Ctrl+K` on Windows/Linux). In **Entities**, open **Filters**, or choose **Relations**. Set your search conditions. If you include search text, select **Full text** to enable sharing.
2. Enter a **View name** and click **Save as shared view**. Wuwei writes the query directly to [`.wuwei/views.yaml`](../examples/Workspace/.wuwei/views.yaml) in the vault. **Save locally** keeps a query on this client only.
3. To edit a view, select it in search, change the filters and click **Update shared view**. Use a new name to keep both versions.
4. To remove a view, go to **Settings → Vault → Vault schema → Quick views**. Click the trash icon beside its name, then **Delete** to confirm. The notes stay in the vault.

The file is plain YAML. You can track it in Git, share it with the vault or edit it by hand. If it already contains `views:`, append only the list item. To migrate older views, move the entire `views:` section from `schema.yaml` to this file.

For example, a vault using the [task rules below](#schemayaml-reference) can add a pending tasks view.

```yaml
views:
  - name: 待处理任务
    entity: task
    where:
      status: todo
    ancestors: true
```

Once saved, an MCP client can pass `{"view":"待处理任务"}` to `query_vault`. Editing views does not require reindexing. **Quick views** shows view configuration errors. Run `wuwei lint --views --strict` from the vault root to check both notes and views.

## Entity workflows

Click **Workflows** at the lower left of the canvas to open the status sidebar. Click **Workflow Designer** at the top of the sidebar to edit workflows. A count at the top right of the icon shows running workflows. Amber and red dots below it indicate pending approvals and unresolved failures. Hover for counts by status. The sidebar lists progress and schedules. Select a run to inspect it. Try [Workspace](../examples/Workspace/.wuwei/workflows.yaml), select the first rule and click **Simulate → Run test**. The highlighted branches plan a task and an agent prompt. To try the cascade in a copy of the sample, change both project tasks to `done`. The last task archives its project, which emits a review prompt.

Click or drag blocks onto the canvas. Drag an output port to an input port to change the connection, or choose **Previous step** in the inspector. Drag the background to pan. Use **Auto-layout** or **Fit to view** to arrange the graph. Select a node or wire to delete it. Click the workflow name to edit its settings. **YAML** edits the whole file. **Save** validates it against the active vault and checks for concurrent changes.

```yaml
max_depth: 5
workflows:
  - id: finish-project
    name: Archive completed projects
    enabled: true
    mode: auto
    trigger: {type: transition, entity: task, field: status, to: done}
    guard: {type: all_siblings, relation: belongs_to, entity: task, value: done}
    actions:
      - {type: set_property, via: belongs_to, target_entity: project, field: status, value: archived}
```

- Each rule has a unique `id`, optional `name` and `description`, one trigger, an optional guard and actions. Enabled defaults to true. Use `mode: preview` to record plans without applying actions. The default mode is `auto`.
- `transition` watches a scalar property (default `status`). Omit `from` or `to` for a wildcard. Unchanged values never fire. `created` takes only an entity. Moving, renaming, or archiving a note gives it a new path and can trigger `created` workflows. The first index establishes the baseline. Subsequent accepted scans include external edits. Draft lint and rejected files produce no events.
- Guards compare `field` (default `status`) to `value`. Use `property` for the trigger, `all_related` for outgoing links or `all_siblings` for notes sharing a single outgoing parent. Aggregates require a nonempty set. Siblings default to the trigger entity. Set `entity` to filter the related notes.
- Actions target the trigger by default. Use `via` to follow exactly one outgoing relation and optionally require a `target_entity`. `scaffold` creates a note of `entity` with an outgoing `relation` to the target. Set optional `folder`, `title` and initial `properties`. An existing destination causes a failure. `set_property` writes a scalar `field` and `value` with the current content hash. Both use validated writes. Scalar values use strings, and Wuwei converts them using the schema.
- `agent_prompt` records a `prompt` for a person or agent. Titles and prompts expand `{{title}}`, `{{path}}`, `{{entity}}`, `{{status}}` and `{{target}}`. Treat prompts as vault content. The optional `exec` action is disabled unless the operator sets `WUWEI_WORKFLOW_EXEC` to the exact absolute `command` path. Use a trusted executable outside the vault. It receives one JSON change on stdin, takes no arguments and times out after five seconds.
- Optional `ui.positions` maps node IDs to `{x, y}`. Use `trigger`, `guard`, and action IDs (default `action-1`, `action-2`, …). Without `ui.edges`, all actions branch from the guard or trigger in list order. Explicit `{from, to}` connections form a tree with one input per action. A failed action skips its descendants. Independent branches continue. Committed writes are never rolled back by a later failure.
- Cascades share a `causation_id`. The engine processes depths 0 through 4 by default, suppresses repeated rule/path/transitions and limits each cause to 256 actions. Set vault-wide `max_depth` between 1 and 32.
- Recent activity keeps the last 50 complete traces in memory per open vault. Within a trace, each step has an `id` and its `parent_id` links to the step that triggered it. Select a step to find its action on the canvas. HTTP and MCP writes can return `workflow_actions`. Re-read a note before editing again if a workflow also changed it.

## Worked example

Copy the [example schema](../examples/agent-workflow/schema.yaml) to the vault root. Create the files below and give `Roadmap.md`, `Cache.md`, and `Legacy.md` a level-one heading matching their filename stem.

```text
vault/
├── schema.yaml
├── Navigation.md
├── Roadmap.md
├── Cache.md
├── Legacy.md
└── projects/
    └── Index.md
```

**`Navigation.md`**

```markdown
---
entity: moc
---
# Navigation

- [[Roadmap]]
  - Backend
    - [[/projects/Index.md]]
```

**`projects/Index.md`**

```markdown
---
tags: [work/backend]
tree_scope: project:roadmap
parent: "[[Roadmap]]"
supersedes: "[[Legacy]]"
---
# Index

depends_on:: [[Cache]]

The index uses a cache for repeated reads.
```

```mermaid
flowchart LR
    Nav["Navigation.md"] -->|links_to| Road["Roadmap.md"]
    Nav -->|links_to| Idx["projects/Index.md"]
    Idx -->|"parent · moc:Navigation.md"| Road
    Idx -->|"parent · project:roadmap"| Road
    Idx -->|depends_on| Cache["Cache.md"]
    Idx -->|supersedes| Old["Legacy.md"]
```

Both `parent` edges point from the child to its parent. The outline declaration belongs to `Navigation.md` and the property declaration belongs to `projects/Index.md`. Their scopes let a query select either tree. The inline property produces a `depends_on` edge. `Legacy.md` stays in the graph and is excluded from retrieval results by default.

## schema.yaml reference

The built-in rules support plain Markdown, wiki links and search. To filter tasks by status, create `schema.yaml` at the vault root with just these rules.

```yaml
entities:
  - entity: task
    properties:
      status: {type: enum, values: [todo, done], default: todo}
```

Wuwei classifies notes with `kind: task` in frontmatter as tasks and fills in `status: todo` when creating a task. Plugin fields can stay in your notes. Only `lint.enforce: true` checks for unknown keys.

To reuse a query that filters tasks by status, save a [shared view](#shared-views) in `.wuwei/views.yaml` at the vault root.

One `schema.yaml` at the vault root can cover the whole vault. Use `match.path` for directory-specific rules. Once Wuwei has confirmed that there are no local schemas, subsequent syncs reread the root file and skip schema discovery when directory change timestamps are available and unchanged.

Subdirectories can also contain local `schema.yaml` files that add or override `entities`, `properties`, `relations`, `hierarchies`, `keys`, and `guidelines` for notes under that directory (deeper directories take precedence, and `match.path` is relative to the local directory, defaulting to `<dir>/**`). Wuwei's [defaults](../internal/index/default.yaml) cover ignored directories (including `.wuwei/**`), metadata keys, and the folder hierarchy.

| Field | Behavior |
| --- | --- |
| `entities` | Ordered rules with `entity`, optional `description`, and optional `match` conditions. A root rule without `match` matches frontmatter `kind` equal to the entity name. The first complete match wins. Unmatched notes use `note`. |
| `relations` | Each `name` is also the frontmatter or inline property key. The declaring note points to the linked note. |
| `guidelines` | Optional text for conventions such as updating a state edge or including an entity filter in queries. Use `description` on an entity or relation to explain when to use it. |
| `properties` | Declares typed, queryable scalar frontmatter fields and automatically allows their names. |
| `constraints` | Match field values with `when`, then use `require` for nonempty fields or `forbid` for prohibited fields. Root, directory and entity rules can declare constraints. Local constraints apply alongside parent rules in that directory and its descendants. |
| `keys` | Adds allowed property keys to `entity`, `title`, `aliases`, `tags`, `tree_scope`, `created_at`, and `archived_at`. Match keys, required keys, and relation names are allowed automatically. |
| `ignore.paths` | Adds vault-relative globs. Wuwei skips these paths during indexing, watching, and live grep. |
| `hierarchies` | Defaults to `folder_tree` with `source: filesystem_path`. Each `indented_list` rule can specify `only_in_entities`. An empty list disables folder scopes and outline extraction. |
| `supersession_relation` | Optional name of a declared relation whose targets count as superseded for retrieval and stale-link diagnostics. |
| `lint.enforce` | Defaults to false. When enabled, Wuwei validates note creation, edits and moves before writing, and validates filesystem changes before publishing an index revision. |

Use `match.path` for a vault-relative glob, `filename_regex` for a Go regular expression on the filename, `tag_prefix` for a tag prefix (matching both frontmatter `tags` and inline `#tags` in the note body), or `frontmatter: {key: ..., equals: ...}` for a scalar property. Frontmatter keys are case-insensitive and values match exactly. `required_keys` must have nonempty frontmatter values. `required_headings` lists headings that must appear in the note body (and are scaffolded as `## <Heading>`). Entities can also declare entity-scoped `properties` (with types compatible across the vault). `protected_blocks` maps block names to fixed Markdown text.

A relation's `from` and `to` each accept one entity or a list. Omit a side to allow any entity. Set `is_hierarchy: true` to use the edge in hierarchy queries, and `acyclic: true` to report cycles in `relation_cycles`. Lint checks all hierarchy edges together within each `tree_scope`, including outline edges. An explicit `acyclic: true` adds a vault-wide check for that relation across scopes. Relations sharing an `exclusive_group` allow at most one outgoing property link from a given note across the group.

Wuwei reclassifies notes and updates links on the next scan after a schema change. Cache version 6 rebuilds from Markdown in a new SQLite file and leaves older caches in place. Rebuild vectors for semantic retrieval.

### Entity naming and directory layout

Use `match` to identify an entity and `naming` to validate its name. Matching on `kind` keeps a misspelled entry file subject to the rule.

```yaml
entities:
  - entity: task
    match: {path: "sprints/**", frontmatter: {key: kind, equals: task}}
    naming:
      filename: README.md
      parent_dir_regex: '^[0-9]{2}\.[a-z][a-zA-Z0-9]*$'
      unique_parent_prefix_regex: '^[0-9]{2}\.'
    layout:
      directories: "sprints/*/*"
      optional_files: [00.problem.md, 01.cause.md]
      allowed_directories: [evidence]
      allow_extra_files: false
```

- Choose an exact `naming.filename` or a Go `naming.filename_regex` including the extension. The parent expression tests the immediate directory name. Nonempty prefixes matched at the start must be unique among sibling directories.
- A `layout` requires a fixed `naming.filename`. The optional `directories` glob is relative to the schema directory. Every matching directory containing visible Markdown, even in a descendant, needs an entry classified by this rule. Without the glob, only folders with a matched entry are checked.
- `optional_files` lists other permitted note names beside the entry. Additional files are forbidden by default. Set `allow_extra_files: true` to allow other filenames. The first subdirectory must still appear in `allowed_directories`. Wuwei checks visible Markdown paths and skips empty folders and non-note assets.
- Optionally set the entity's `paths_since` to a full Git commit ID available locally. Paths already present at that commit keep their names and reserve their prefixes. Entry, property and link checks still apply. New paths are checked even in old directories. Without this option no Git history is required.

Declare rules in the root or directory schema. An optional `.wuwei/schema.yaml` may contain only `entities`. It matches from the vault root, after directory rules and before root rules. The first matching rule defines the entire entity. Older clients skip this supplementary file.

Inspect rules with `wuwei schema prompt --entity task`. Use `wuwei lint` or `lint_vault` for diagnostics. With `lint.enforce` enabled, create the entry and its stage notes together in `batch_edit` to validate the combined result.

### Typed properties and queries

Use `properties` for scalar YAML frontmatter fields. The following excerpt comes from the [research vault](../examples/research/schema.yaml).

```yaml
properties:
  status: {type: enum, values: [draft, active, completed], default: draft}
  priority: {type: integer, min: 1, max: 5}
  confidence: {type: number, min: 0, max: 1}
```

- Supported types are `string`, `enum` with distinct string `values`, `boolean`, `integer`, `number`, `date` (YYYY-MM-DD) and `datetime` (RFC 3339 with a time zone). Wuwei compares timestamps in UTC. Numeric bounds are inclusive. Use finite numbers and integers with absolute value below 2⁵³. Leave numbers and booleans unquoted in frontmatter.
- Names are case-insensitive. Reserve `entity`, `tags`, `tree_scope` and relation names for their existing purposes. Declare mandatory fields in the entity's `required_keys`. Typed fields belong in frontmatter. Inline fields remain available for relations.
- `wuwei new` and `scaffold_note` write configured defaults for omitted fields and convert string arguments to the declared scalar types. Opening an existing note, indexing or submitting a raw create/edit never inserts defaults. With enforcement off, invalid values still produce lint findings and are omitted from the indexed `properties` returned by note reads.
- `where` matches all conditions against indexed properties in every retrieval mode and in context requests. Scalar equality is shorthand for `eq`. All types support `eq` and `ne`. Numbers and dates also accept `gt`, `gte`, `lt` and `lte`. A missing value fails every comparison, including `ne`. Unknown fields, invalid operands and unsupported operators return HTTP 400 or an MCP error. Filters select primary hits. Related context may include other notes.

Run `wuwei lint --root examples/research` and open the example with `wuwei -root examples/research`. Send this request to `POST /api/query` or `query_vault` to find `experiments/Cache.md`. For the same experiment grouped by subject, use `topics/Caching.md` and `tree_scope: "subjects"`.

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["projects/Wuwei.md"],
    "direction": "descendants",
    "tree_scope": "projects"
  },
  "include_entities": ["experiment"],
  "where": {
    "status": "active",
    "priority": {"gte": 3},
    "confidence": {"gte": 0.8}
  }
}
```

### Schema commands

```sh
wuwei schema prompt --entity agent_session --relations parent,depends_on
wuwei new --entity agent_session --parent '[[/sessions/release/Orchestrator.md]]' sessions/release/Research.md
wuwei lint
wuwei lint --strict --views
wuwei doctor --strict
wuwei lint --since HEAD
wuwei version
```

In Git repositories, `--since` compares vault-wide diagnostics at a commit with the current files, including new notes and broken references from unchanged notes. It compares occurrence counts by path, field, rule source, code, message, and severity, ignoring line shifts. Record the base commit before editing when auto-commit is enabled. `--strict` fails on warnings too. `--views` also validates the current shared views and fails on invalid configuration. Check assets and directories separately from note links. `wuwei version` prints build information and the Git revision when available.

Commands use the current directory as the vault root. Pass `--root DIR` to use another vault. The prompt includes match conditions, descriptions, guidelines, and up to two generated examples that pass lint as sample notes. Use `--set KEY=VALUE` to supply fields when scaffolding. `--parent` applies when the entity has one outgoing hierarchy relation. Use the relation property directly when several can apply.

`wuwei lint` checks properties, required fields, required headings and protected blocks, unresolved wikilinks and local Markdown links, heading `#fragment` anchors, endpoints, exclusive groups, cycles, and stale links to superseded notes. Each issue includes its file and line. `wuwei doctor` lists isolated notes. Use `lint_vault` to preview drafts through MCP. When enforcement is enabled, rejected API writes return structured issues immediately. External changes also pass through indexing checks. Rejected files retain their last accepted versions in the index.

Set `unique: true` to enforce uniqueness for a property. Enum properties can declare `transitions`. For example, `{draft: [active], active: [done], done: []}` requires an active step before completion and makes done a terminal state. Unlisted starting states allow any next value. With enforcement enabled, Wuwei checks external changes against the last accepted state. Initial indexing has no previous state to compare.

### From Markdown to graph edges

```mermaid
flowchart TD
    Files["Vault Markdown files"] --> Ignore{"Path excluded?"}
    Rules["Built-in rules and schema.yaml"] --> Ignore
    Ignore -->|Yes| Skip["Skip file or directory"]
    Ignore -->|No| Parse["Read front matter and parse the Markdown AST"]
    Rules --> Parse
    Parse --> Node["Classify the note and extract search text"]
    Parse --> Links["Extract body, property, and outline links"]
    Links --> Resolve{"Can Wuwei resolve both endpoints?"}
    Resolve -->|Yes| Link["Keep the resolved endpoints"]
    Resolve -->|No| Issue["Keep the raw reference and status"]
    Node --> Store["Commit the SQLite index"]
    Link --> Store
    Issue --> Store
    Store --> Graph["Publish the graph from resolved links"]
```

| Declaration | Extraction and direction |
| --- | --- |
| Body link | An internal Markdown link, reference-style link, Wiki link, or Wiki embed produces `source → target` with relation `links_to`. Links inside code examples are skipped. |
| Front matter property | A value that consists of one complete Wiki link, such as `parent: "[[Roadmap]]"`, produces a property edge from the current note to the linked note. A list can hold multiple link values. |
| Inline property | A relation at the start of a paragraph line or list item applies to consecutive Wiki links separated by spaces, tabs, commas, `，` or `、`. In `depends_on:: [[Cache]]、[[Queue]] see [[Guide]]`, only the first two links are dependencies. In prose, use brackets as in `Ask [owner:: [[Lee]]]`. Each bracketed field is validated separately. An unbracketed mid-line link such as `Wait on depends_on:: [[Cache]]` stays a `links_to` edge. |
| Indented outline | In a note selected by an outline rule, the first internal body link in each list item represents that item. A linked item points to the nearest linked ancestor item with a `parent` edge. Text-only grouping items pass through to the nearest linked ancestor. Each edge carries the rule name in `hierarchy` and `moc:<declaring-path>` in `tree_scope`. The top-level link still produces its regular body link. |

Frontmatter and inline relations inherit the note's top-level `tree_scope` by default. Set `tree_scope` on a relation in `relations` to override it for that relation. Outline edges retain a scope per declaring file. With the default `lint.enforce: false`, the index accepts a property key without a declared relation as a lowercased, non-hierarchical relation. With `lint.enforce: true`, `wuwei lint` reports unknown keys and those errors block publication of the index revision.

For Wiki links, a bare name resolves by filename stem, then title, then frontmatter `aliases`. A partial path such as `[[sub/Note]]` resolves by vault-relative path first, then by unique path suffix. For a specific target, use a vault-root path such as `[[/projects/Index.md]]`. Missing or ambiguous targets remain visible in note details and diagnostics. Graph responses contain resolved edges between distinct notes. Repeated declarations of the same edge share one graph edge, while note details retain declarations by `origin`. For an outline edge, `origin` can be a different file from both endpoints.

## Agent workflow

The [example schema](../examples/agent-workflow/schema.yaml) defines the orchestrator and session entities and enables outline extraction for the orchestrator.

Extend the example vault with these files under `sessions/release/`. Give `Findings.md` the heading `# Findings`.

**`sessions/release/Orchestrator.md`**

```markdown
---
entity: agent_orchestrator
---
# Release orchestration

- [[/sessions/release/Orchestrator.md]]
  - [[/sessions/release/Research.md]]
  - [[/sessions/release/Review.md]]
```

**`sessions/release/Research.md`**

```markdown
---
entity: agent_session
tree_scope: session:release
parent: "[[/sessions/release/Orchestrator.md]]"
reads_from: "[[/projects/Index.md]]"
produces: "[[/sessions/release/Findings.md]]"
hands_off_to: "[[/sessions/release/Review.md]]"
---
# Research
```

**`sessions/release/Review.md`**

```markdown
---
entity: agent_session
tree_scope: session:release
parent: "[[/sessions/release/Orchestrator.md]]"
depends_on: "[[/sessions/release/Research.md]]"
reads_from: "[[/sessions/release/Findings.md]]"
reviews: "[[/projects/Index.md]]"
distills_to: "[[/Cache.md]]"
---
# Review
```

The two child notes declare their parent in `session:release`. The outline declares the same relationships in `moc:sessions/release/Orchestrator.md`, with `hierarchy: agent_swarm`. Its top-level self-link anchors the child list under `Orchestrator.md`. Note details retain that `links_to` declaration. Graph responses omit self-edges, and `hierarchy_cycles` and `relation_cycles` skip this ordinary link. Select one scope when traversing the hierarchy. For example, the following query lists the two agent sessions under the orchestrator.

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["sessions/release/Orchestrator.md"],
    "direction": "descendants",
    "tree_scope": "session:release",
    "include_relations": ["parent"]
  }
}
```

### Relation cycle checks

`diagnose_vault` and `GET /api/diagnose` check each relation marked `acyclic: true` independently, following its declared direction across the vault. Each cyclic component contributes a closed `paths` witness and its `relation`. With enforcement disabled, adding a `hands_off_to` link from Review back to Research produces this finding after indexing. With enforcement enabled, lint rejects the cycle before publication.

```json
{
  "relation_cycles": {
    "total": 1,
    "items": [
      {
        "relation": "hands_off_to",
        "paths": ["sessions/release/Research.md", "sessions/release/Review.md", "sessions/release/Research.md"]
      }
    ]
  }
}
```

## Search and retrieval

`POST /api/query` and MCP `query_vault` accept the same query fields. The HTTP request body limit is 64 KiB. Choose a mode for how to find matches. Use `scope` and note filters to control where to look.

### Query a shared view by project

Connect an MCP client to [Workspace](../examples/Workspace) and ask “Which tasks are in progress for the sample project? Check the original notes.” The client can use the following steps.

1. Call `describe_schema` with `{}`. Under `Saved Views`, find **进行中的任务** and check that it selects `task` notes with `status: in_progress`.
2. Call `query_vault` with the project directory. The `scope.folder` filter includes subdirectories and accepts an optional trailing slash.

   ```json
   {
     "view": "进行中的任务",
     "scope": {"folder": "projects/wuwei-onboarding/"}
   }
   ```

3. Read the matches from `items` and pass each `path` to `read_note`. The sample returns [one task in progress](../examples/Workspace/projects/wuwei-onboarding/tasks/design-quick-views.md). These calls leave the task status unchanged.

If you only know the project name, look it up with `{"mode":"keyword","q":"知识库上手体验","include_entities":["project"]}`. Pass the returned path in `scope.anchors` to follow the project hierarchy, including tasks stored in other directories.

```json
{
  "view": "进行中的任务",
  "scope": {"anchors": ["projects/wuwei-onboarding/README.md"]}
}
```

Wuwei reads the named view from `.wuwei/views.yaml` at query time. Views with `q` use `keyword`. Other views use `graph_only`. Pass the exact `view` name with optional `scope`, `limit` and `enrich`. Omit `mode`, `q` and other filters. Unknown names and conflicting scope fields return errors.

### Search modes

Ordinary queries also accept `mode: "text"` and report `keyword` in the response.

| Mode | Use it for | Data and matching |
| --- | --- | --- |
| `keyword` | A known term, identifier, or phrase | Matches a case-insensitive literal substring in the indexed path, title or content. For queries of at least three Unicode characters, Wuwei uses an in-memory trigram index to narrow the candidates and verifies the full phrase. Shorter queries use a direct substring scan. Title matches rank first. |
| `semantic` | A concept expressed in different words | Embeds the query with the local model. Each note is ranked by the cosine similarity of its best indexed chunk. HTTP returns `409` when the model or vectors are unavailable. |
| `hybrid` (default) | A mix of exact terms and conceptual matches | Combines keyword and semantic ranks by reciprocal rank fusion. Uses keyword results alone when the model or vectors are unavailable. |
| `grep` | Current text, exact case, or a regular expression | Returns the first matching line per UTF-8 Markdown file. Matching is case-sensitive. Set `regex: true` for a Go regular expression. Live searches skip files with invalid UTF-8 or lines over 1 MiB. Without scope, entity, property or tag filters, new files can match before indexing. With `lint.enforce` enabled, grep searches the last accepted snapshot. |
| `graph_only` | A set of notes selected through relationships, directory scope, or filters | Lists eligible indexed notes without text matching, ordered by distance and then path. `q` may be omitted. |

Semantic search works with partial vector coverage and considers indexed chunks that already have vectors for the current model. Set the model with `-model`, `WUWEI_MODEL_DIR`, or the default local model directory. The BAAI/bge-small-zh-v1.5 ONNX export has been verified. Use `POST /api/vectors` to build missing vectors or start with `-auto-vectors` to build them after indexing. See `vectors.indexed/total` in `GET /api/status`.

### How a query is evaluated

```mermaid
flowchart TD
    Query["Query request"] --> View["Load saved filters if view is set"]
    View --> Scope["Resolve graph and directory scope"]
    Scope --> Candidates["Filter by entity, properties, tags and supersession"]
    Candidates --> Mode{"Retrieval mode"}
    Mode -->|keyword| Text["In-memory substring search"]
    Mode -->|semantic| Vec["Chunk similarity"]
    Mode -->|hybrid| Fusion["Fuse text and vector ranks"]
    Mode -->|grep| Disk["Scan files on disk"]
    Mode -->|graph_only| Graph["List candidate notes"]
    Text --> Rank["Score, sort, and apply limit"]
    Vec --> Rank
    Fusion --> Rank
    Disk --> Rank
    Graph --> Rank
    Rank --> Enrich["Optionally add ancestors, related notes, and evidence"]
    Enrich --> Result["Return mode and items"]
```

### Scope and filters

With no scope, the query starts from the whole vault. For graph traversal, `scope.anchors` contains vault-relative note paths such as `Roadmap.md`. With multiple anchors, `combine: "union"` selects notes reached from any anchor and is the default. `combine: "intersect"` requires a note to be reached from all anchors. Either mode uses the shortest resulting distance.

| `scope.direction` | Traversal |
| --- | --- |
| `self` (default for ordinary queries) | Select the anchor notes at depth 0. |
| `ancestors` | Follow outgoing hierarchy edges from child to parent. |
| `descendants` | Follow incoming hierarchy edges from parent to child. This is the default for a shared view with anchors and no direction or relation. |
| `siblings` | Find children of the same immediate parent. Siblings have depth 2. |
| `outgoing` | Follow outgoing graph edges from the anchor, one hop by default. |
| `incoming` | Follow incoming graph edges pointing to the anchor, one hop by default. |
| `neighbors` | Follow incoming or outgoing graph edges, one hop by default. |

The six traversal directions omit the anchors by default. Set `include_self: true` to include them. `max_depth` caps the distance. With `0` or an omitted cap, ancestor and descendant traversal can explore the full reachable tree, while `outgoing`, `incoming`, and `neighbors` use a one-hop default. A `max_depth` of 1 excludes siblings.

- **Tree and edge selection.** `tree_scope` selects edges from one logical tree, such as `moc:Navigation.md`. `include_relations` and `exclude_relations` use canonical relation names. `include_hierarchies` and `exclude_hierarchies` use hierarchy rule names, such as `moc_outline`. `is_hierarchy` selects hierarchical edges with `true` and ordinary edges with `false`. Each inclusion list matches any of its names. Different filters are combined, and exclusions take precedence. Ancestor, descendant, and sibling traversal always requires hierarchy edges.
- **Directory selection.** With an enabled `filesystem_path` rule, use `folder`, for example `"scope":{"folder":"projects"}`. It can also narrow a graph scope. To traverse a named directory hierarchy, set `tree_scope` to its rule name, pass directory paths in `anchors`, and select `descendants`. Notes directly in an anchored directory have depth 1. Use `.` for the vault root.
- **Note filters.** `include_entities` matches any listed entity, `exclude_entities` removes listed entities, and `tags` requires every supplied tag. Targets of the configured supersession relation are excluded by default. Set `include_superseded: true` to include them. Scope, entity, and tag filters select from indexed paths, including when used with `grep`.

The graph APIs accept the edge filters as repeated query parameters for lists, such as `GET /api/graph?center=Roadmap.md&include_relations=parent`. A centered graph applies the filters during traversal and edge selection. A whole-vault graph keeps all nodes and filters the returned edges. MCP `inspect_graph` takes the edge filters at the top level.

### Query examples

Search the outline descendants of `Roadmap.md` for `cache`, keeping only notes tagged `work/backend`. With the example vault, this returns `projects/Index.md` at depth 1. The `related` field includes `Cache.md` and the `depends_on` declaration as evidence.

```json
{
  "q": "cache",
  "mode": "keyword",
  "scope": {
    "anchors": ["Roadmap.md"],
    "direction": "descendants",
    "tree_scope": "moc:Navigation.md"
  },
  "tags": ["work/backend"],
  "enrich": {"ancestors": true, "related": 1, "relations": ["depends_on"]}
}
```

List the children of `Roadmap.md` using the front matter relationships in `project:roadmap`.

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["Roadmap.md"],
    "direction": "descendants",
    "tree_scope": "project:roadmap",
    "include_relations": ["parent"],
    "max_depth": 1
  }
}
```

List the files directly under `projects` using the filesystem hierarchy.

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["projects"],
    "direction": "descendants",
    "tree_scope": "folder_tree",
    "max_depth": 1
  }
}
```

List notes that `projects/Index.md` depends on (directional relation traversal, up to two hops):

```json
{
  "mode": "graph_only",
  "scope": {
    "anchors": ["projects/Index.md"],
    "direction": "outgoing",
    "include_relations": ["depends_on"],
    "max_depth": 2
  }
}
```

Use `"direction": "incoming"` to find notes that depend on a given target instead.

Find the current line declaring a dependency on `Cache` with `{"mode":"grep","q":"depends_on:: [[Cache]]"}`.

### Ranking and related context

The response is `{mode, items}` plus optional `fallback` (when a multi-term `keyword` query finds no all-term match and falls back to highest-scoring partial matches), `entity_counts` (for scoped queries), and `property_counts` (for scoped or entity-filtered queries), which count eligible notes in scope before `where` filters are applied. An item includes path, title, score, depth, and `total_lines`, plus `snippet`, `line`, `heading_path`, `section_start`/`section_end`, `match_count`, and per-section `matches` where applicable so callers can read only the relevant slice with `read_note`. `limit` defaults to 25 and accepts 1–100. Ties are resolved by path. Text retrieval takes a `q` of 1–1,000 Unicode characters.

- `keyword` splits whitespace-separated queries into multi-term AND terms (preserving double-quoted exact phrases), weights frontmatter `aliases` at title tier alongside the note title, sums per-term BM25 scores, falls back to partial-term coverage when AND returns zero hits, and scores final results by the reciprocal of rank starting at 1. `hybrid` adds `1 / (60 + rank)` for each ranking in which a note appears. `semantic` starts from the best chunk's cosine similarity. `grep` and `graph_only` start at 1.
- For a scoped query, the depth factor is `1 + 1/(1+depth)`. Positive scores are multiplied by it, negative scores are divided by it, and zero remains zero. Scores compare results within a request.
- `enrich.ancestors: true` adds up to six levels of logical ancestors, following the query's tree scope and edge filters. `enrich.related` walks one or two hops from each returned note and adds up to 50 related notes per item. It reuses the edge filters, can be narrowed by `enrich.relations`, and can cross the original tree scope and candidate set. It skips superseded notes by default. `via` identifies the previous hop, and `evidence` records the declaring file, relation, scope, and source excerpt. An evidence direction of `out` points from `via` to the related note, and `in` points back to `via`.

Use `POST /api/context` or MCP `pack_context` to turn a query into a Markdown context bundle. Pass a `query` and an optional `max_chars`, which defaults to 6,000 and accepts 1–50,000 Unicode characters. The bundle includes results, ancestors, and related evidence, with repeated excerpts deduplicated. Related traversal defaults to one hop and honors an explicit two-hop setting. The response includes `context`, `characters`, and `truncated`.

## HTTP API

URL-encode query parameters such as paths. A request that encounters a SQLite lock conflict can return `503` with `Retry-After: 1`.

| Method and path | Purpose |
| --- | --- |
| `POST /api/library` | Open a vault and begin indexing. Pass an absolute `root` path. Returns `202`. |
| `GET /api/status` | Read the active vault, index status, revision, errors, and vector coverage. `watchError` reports file watcher errors. |
| `GET /api/events` | Subscribe to index updates and `agent` events over SSE. |
| `GET /api/mcp/status` | Show server MCP status, online clients, offline records and version settings. |
| `GET /api/hostd/installers` | List signed platforms, version and direct connection settings. |
| `GET /api/hostd/download/{platform}` | Download the current ZIP with the executable, public key and optional CA certificate. |
| `POST /api/hostd/pair` | Supply a unique `name` to issue a single-use code valid for five minutes. |
| `POST /api/hostd/service` | Supply `name`, `connected_ms` and an `action` of `doctor`, `logs` or `restart`. |
| `POST /api/hostd/upgrade` | Send a `devices` array with `name`, `connected_ms`, `version` and `sha256` for each client. Track progress in `GET /api/mcp/status`. |
| `POST /api/hostd/devices` | Supply `device_id` and `action=profile` to edit `label/group/note`, or `disable/enable/revoke` to manage access. Set the target with `action=version` and `version` (empty to reset), or remove an offline record with `action=forget`, `name` and `last_seen_ms`. |
| `POST /api/mcp/probe` | Check the Wuwei entry for `client` on `machine`. Pass an empty machine name for the server. Returns only the status and leaves configuration untouched. |
| `POST /api/mcp/install` | Write the Wuwei MCP entry for the selected application and machine. |
| `POST /api/agent/skills` | List, preview, install, sync, remove or restore skills for a `machine` and `client`. Use an empty machine name for the server. Sync requires the source and both revisions. |
| `GET /api/agent/capabilities?kind=mcp`, `GET /api/agent/capabilities?kind=skill` | List local server or skill names by agent. |
| `GET /api/agent/providers`, `GET /api/agent/proxy`, `GET /api/agent/config` | Inspect local agents, proxy details and settings. Use `POST /api/agent/config` to save settings. |
| `POST /api/agent/start`, `prompt`, `cancel`, `close` | Start a session, send a prompt, cancel a turn or close the session. All paths use the `/api/agent/` prefix. A prompt returns `202`. Match streamed events by `card_id` and `turn_id`. |
| `POST /api/agent/policy`, `POST /api/agent/permission` | Set a session’s permission policy or answer an ACP permission request. |
| `GET /api/agent/herdr`, `POST /api/agent/herdr/focus` | List live terminals, focus or peek at a terminal. Pass its address as `terminal` to the start endpoint to attach. |
| `GET /api/agent/herdr/inbox` | List terminals across machines. Keep the selected row for streaming and input. |
| `GET /api/personal/config` | Read Personal Bot settings. Each entry in `local_bot_clis` reports whether the server can find that CLI executable. This check does not verify sign-in. |
| `GET /api/personal/execution?id=…&replies=1` | Read session activity. With `replies=1`, `replies` includes recent assistant text from the host and up to 12 public progress updates from a verified Codex session when available. `tools` lists up to 40 recent calls with status, timing and redacted argument and output previews. `tools_issue` explains unavailable details (`unidentified`, `ambiguous`, `missing` or `reader`). |
| `GET /api/agent/herdr/watch` | Pass the inbox row’s `terminal.address` as `terminal`, `terminal.pid` as `pid` and the row’s `created_ms`. Use zero for missing numbers. This read-only SSE stream sends JSON frames with `cols` and `rows`, then Base64 `data`. On `ended` or disconnect, close the stream and refresh the row before reconnecting. |
| `POST /api/agent/herdr/shell` | Connect to an inbox shell using `terminal`, `instance` (`pid`, `created_ms`, `turn`, `group_id`, `vault`) and a unique `watch_id`. Pass `action: "open"` with `cols` and `rows`. Use sequential `read` requests for output. Send `input` (Base64 `data`) and `resize` in order. The `close` action only detaches this viewer. |
| `POST /api/agent/herdr/keys` | For inbox input, send the `terminal` address and an `instance` snapshot (`pid`, `created_ms`, `turn`, `status`, `group_id`, `vault`, `kind`, `message`). Supply either nonblank `text` (pasted as written and submitted with Enter, requires `instance`) or a `keys` array such as `["esc"]`. If the instance or prompt has changed, refresh and review it before retrying. |
| `POST /api/agent/herdr/watch` | Send `card_id`, `generation`, a unique `watch_id`, and `action`. Use `open`, sequential `read` calls, then `close`. Initialize the terminal using `cols` and `rows`. Decode each `data` field from Base64 and write the bytes in order. Continue on empty frames until `ended`. The shared event stream carries session status only. The default is read-only. If the size frame includes `can_control: true`, call `open` with a new ID, `control: true`, `cols`, and `rows` for interactive access to the same terminal. During an interactive attach, send `input` (Base64 `data`, up to 32 KiB decoded per call) and `resize` (`cols`, `rows`) in order. Closing the connection leaves the terminal running. |
| `POST /api/reindex` | Reconcile the vault with the filesystem. Returns `202`. |
| `GET /api/graph` | Read all graph nodes and matching directed edges. With `center`, returns a bounded subgraph. `hops` accepts 0–6, and `limit` accepts 1–5,000 nodes including the center. |
| `GET /api/neighbors?path=...` | Page through one-hop neighbors. `direction` accepts `in`, `out`, or `both`. `total` counts distinct neighbor notes. |
| `GET /api/ancestors?path=...` | Read logical ancestors up to six levels away, farthest first. Use `scope` to select a tree. Omitting it traverses across trees. |
| `GET /api/parent-cycle` | Find a cycle in the selected tree. `cycle` repeats the starting path at the end, or is empty. Omit `path` to check the entire tree. Omit `scope` to check unscoped edges. |
| `GET /api/note?path=...` | Read the indexed body, `content_hash`, headings and line numbers, and link declarations. Optional `section`, `fragment`, `from_line`, and `to_line` slice the returned content while preserving the full-note `content_hash`. |
| `GET /api/workflows` | Read rules, raw `yaml`, `content_hash`, configuration `error` and `recent` activity. |
| `PUT /api/workflows` | Save JSON containing `yaml` or a `workflows` list with optional `max_depth`. Supply `expected_hash` for conflict detection. |
| `POST /api/workflows/simulate` | Plan a single event with e.g. `{"entity":"task","from":"todo","to":"done"}`. Supply `path` to use actual relations, `properties` for mock values or `yaml` to try an unsaved configuration. Returns `matched` and `actions` without executing commands, writing notes or simulating downstream commits. |
| `POST /api/note` | Edit an existing note guarded by `expected_hash`. |
| `POST /api/note/create` | Create a note at an unused vault-relative path. Returns `201`. |
| `POST /api/note/archive` | Move a note to an unused vault-relative path guarded by `expected_hash`. |
| `POST /api/canvas/view-paths` | Return all matching vault-relative paths for the sidebar to sort and page. The request contains the active vault `root` and a `note` object. |
| `POST /api/canvas/*` | Other canvas operations check the active vault `root`. Edit and create notes (`edit`, `create`, `new`), inspect vault and note rules (`workspace`, `schema`, `explain`), check drafts (`lint`) or read and upload attachments (`asset`, `upload`). |
| `POST /api/query` | Run a [shared view](#query-a-shared-view-by-project) by name or search by text, vectors, graph or live file matching. |
| `POST /api/context` | Pack search results and evidence into Markdown. |
| `GET /api/diagnose?limit=100` | Report link issues, hierarchy and acyclic relation cycles, isolated notes, and stale links at a given `graph_revision`. |
| `POST /api/vectors` | Build missing vectors asynchronously. An interrupted build can be resumed. |

For `POST /api/canvas/view-paths`, use the `root` returned by `GET /api/status`. A sample request is `{"root":"/path/to/Workspace","note":{"name":"进行中的任务","recent_days":3}}`. The allowed values for `recent_days` are `3`, `7` and `0`. Omit it or pass `0` for all dates. For a view that depends on the active note, pass its vault-relative path in `note.active_note`.

### Index events

`GET /api/events` sends a `status` snapshot on connection and reconnection. An `index` event follows a successful SQLite commit and in-memory graph update. An `index_error` event reports a failed retry. Switching vaults closes the old stream.

An event includes the vault `root`, per-open scan `revision`, persistent `graph_revision`, `indexing` status, and up to 1,024 committed `paths`. Changes to nodes, edges, or directory scopes set `topology_changed`. Refresh the full view when `paths_incomplete` is true, which can indicate that the list exceeded the cap or that another process updated the cache.

### Note writes

Read `content_hash` from the note API and pass it as `expected_hash` when editing or archiving. An edit requires `path` and either complete UTF-8 Markdown in `content`, or `old_text` and `new_text`. The old text must occur exactly once. An empty replacement deletes that passage. A successful edit returns `path`, `content_hash`, and `updated`. A hash mismatch returns `409` with the current hash. A full-replacement conflict also returns `current_content` and `difference` beginning at `start_line`.

Wuwei checks the live hash before staging an edit and again before replacing the file. Wuwei processes sharing a cache serialize replacements and archive operations. An independent filesystem writer can still race the final check.

Creation takes `path` and `content`. Archiving takes the source `path`, `destination`, and `expected_hash`, and returns `path`, `source_path`, and `content_hash`. Both operations check the destination path and ignore rules, create missing parent directories, and return `409` if the destination exists. When the filesystem rejects hard links, creation can fall back to exclusive creation, during which other readers may see a partial write. Archiving requires hard links and creates the destination before removing the source, so an interruption can leave both paths. Use SSE to observe the index update after a write.

## MCP

On desktop, [choose a machine and client](#connect-an-ai-client). **Connect Wuwei** writes a `wuwei` entry for the dynamic HTTP service to the client's configuration. Check the target machine and open vault first. For remote access, make sure the client hostd is online.

For an existing entry, **Test connection** checks the MCP handshake. If the address or credentials no longer match, check the client connection and click **Repair connection**. Wuwei verifies the new connection, backs up the configuration and updates the entry. You can enable automatic repair per machine and client.

The desktop app includes the MCP server. For command-line setup, run the command for your client with absolute paths to the executable and vault. On macOS, the executable is inside the app at `Wuwei.app/Contents/MacOS/Wuwei`.

```sh
claude mcp add wuwei -- "/path/to/wuwei" mcp -root "/path/to/notes"
codex mcp add wuwei -- "/path/to/wuwei" mcp -root "/path/to/notes"
```

To configure stdio MCP manually, substitute the absolute paths to your executable and vault in the examples below. `wuwei mcp` also accepts `-data`, `-model`, and `-auto-vectors`.

For **Codex**, add this table to `~/.codex/config.toml`.

```toml
[mcp_servers.wuwei]
command = "/path/to/wuwei"
args = ["mcp", "-root", "/path/to/notes"]
```

For **Claude Code**, use `~/.claude.json` or your project’s `.mcp.json`. For **Cursor**, use `~/.cursor/mcp.json` or your project’s `.cursor/mcp.json`. Other clients that support `mcpServers` can use the same JSON. If the file already contains `mcpServers`, merge just the `wuwei` entry.

```json
{
  "mcpServers": {
    "wuwei": {
      "command": "/path/to/wuwei",
      "args": ["mcp", "-root", "/path/to/notes"]
    }
  }
}
```

To test vault-wide access, open a new client session and ask the assistant to read the vault rules with `describe_schema`, then call `query_vault` with `{"mode":"graph_only","limit":5}` to list note titles and paths.

| Tool | Purpose |
| --- | --- |
| `describe_schema` | Call with `{}` before the first query or write to see the vault rules, frontmatter examples, folders and shared views. Use `entity` or `relations` to inspect specific rules. |
| `query_vault` | Query with the same fields as `POST /api/query`. See [how to query a shared view by project](#query-a-shared-view-by-project). |
| `read_note` | Read an indexed note and its full-note `content_hash` by path. Pass optional `section`, `fragment` (heading text, slug, or `Parent > Child` path), or 1-based `from_line`/`to_line` to read only a slice of a large note (`truncated`, `total_lines`, `from_line`, `to_line`, `heading_path`). |
| `inspect_graph` | Read a bounded subgraph using `center`, optional `hops`, `limit`, and edge filters. |
| `lint_vault` | Check live Markdown or preview a draft in memory using the same rules as `wuwei lint`. |
| `scaffold_note` | Validate and create a schema-based note with its entity metadata and protected blocks. |
| `create_related_note` | Check the source hash and create a note linked in either direction. |
| `create_note` | Create a note using the same fields as `POST /api/note/create`. |
| `edit_note` | Edit a note using the same fields as `POST /api/note`. |
| `batch_edit` | Combine `create` and `edit` in `operations`. Each path may appear once. Edits require `expected_hash`. Strict vaults validate the combined draft before publishing files. |
| `move_note` | Rename or move a note guarded by `expected_hash`, updating wikilinks, relation properties, and relative Markdown links across the vault. |
| `archive_note` | Move a note using the same fields as `POST /api/note/archive` without rewriting incoming links. |
| `pack_context` | Pack context using the same fields as `POST /api/context`. |
| `diagnose_vault` | Report missing, ambiguous, invalid, or out-of-vault links and unresolved heading anchors, along with hierarchy and acyclic relation cycles, isolated notes, and links to superseded notes. Each group includes a `total` and up to `limit` items. `limit` defaults to 100 and accepts 1–1,000. |

Call `scaffold_note` with `path` and optional `entity`, `title`, `parent`, and string-valued `properties`. It uses the same scaffold as `wuwei new` and returns `path`, `content_hash`, and `updated` after creating the note. Lint failures for the new note return structured `issues` before it is written.

Use the `content_hash` from `read_note` as `expected_hash` for `create_related_note`. For example, `{"source":"Plan.md","expected_hash":"<content_hash>","path":"Summary.md","relation":"links_to","reverse":true,"body":"Summary text"}` appends a link to the source at the end of the new note. Set `reverse` to `false` to append the link to the source instead. You can also use a declared relation and supply optional `entity` and string-valued `properties`. If the source changed, read and review it again before retrying.

Call `lint_vault` with `{}` for the whole vault or with `path` for diagnostics attributed to an existing file. Add `content` to check a new or replacement Markdown draft before calling `create_note` or `edit_note`. Draft checks return vault-wide findings because the draft can affect links declared in other notes. Each issue includes `path`, `line`, `code`, `message`, and `warning`. Lint reads files directly and works even after an indexing failure. MCP initialization includes a compact schema summary. Call `describe_schema` before the first query or write to get the full contract. With `lint.enforce: true`, `create_note`, `edit_note` and `archive_note` validate changes before writing and return structured `issues` on rejection. Equivalent HTTP writes return 422.

Strict mode simulates each archive in memory and validates the resulting vault. A move that breaks or redirects a previously resolved note reference, including a Markdown link or embed, is rejected. Wuwei leaves references untouched. Where possible, switch to a unique filename link that resolves before and after the move.

If an external edit fails lint, MCP `read_note` can return the last indexed note with an `index_warning`. Check live files with `lint_vault`. Repair through `edit_note` with the usual disk hash and whole-vault validation. For a full replacement conflict, review `current_content` and `content_hash` and merge the changes before retrying. If initial indexing failed with no accepted snapshot, fix the files on disk first.

For a multi-note preview, pass `drafts` to `lint_vault` as a map from vault-relative paths to complete Markdown strings. Set `incremental: true` to see findings in modified notes and new cross-file regressions. Diagnostics can include `field`, `actual`, `expected`, `rule_source`, and `suggestions`. Subscribe to `wuwei://diagnostics` or `wuwei://diagnostics/Plan.md` and read the resource again after each notification.

In strict mode, unrelated rejected disk changes can remain while Wuwei validates checked writes against the last accepted snapshot. Wuwei publishes those writes only if the schema is unchanged and the combined snapshot passes validation. `read_note` continues to report an `index_warning`. If a batch fails, Wuwei attempts rollback. It preserves files saved or replaced by another editor and reports the backup path when available.

WS status shows whether hostd is connected. Select a machine and application under **Settings → Agent → MCP** and click **Test connection**. The web viewer and its desktop window compare the saved Wuwei endpoint and credentials before attempting an MCP handshake on that machine’s loopback port. This check skips custom endpoints and stdio commands, leaves configuration untouched and calls no tools.

The local desktop app also manages the configuration. **Configuration matches** means the saved endpoint and credentials match the desktop app. **Test connection** performs an MCP handshake without calling tools. For mismatched settings, **Repair connection** backs up the configuration, updates the selected client's Wuwei endpoint and credentials, and tests the connection. Start a new client session after verification. Repair skips disabled servers, custom endpoints and stdio configurations.

Enable **Auto-repair** separately for each remote machine and client. Wuwei checks the saved configuration when hostd connects and when MCP settings show a mismatch. It verifies the new endpoint and credentials before backing up and updating the existing entry, then tests the saved configuration.

Desktop sessions using dynamic HTTP MCP continue reading and subscribing to the active vault after a switch. Reconnect and call `describe_schema` before writing, even after switching back. The configuration copied from Settings grants vault-wide access. Keep it out of workspace clients.

#### Settings → MCP

Select all supported agents to change Wuwei workspace access. The default allows card metadata and note bodies. Metadata only removes `read_note` on the server and keeps `inspect_workspace` and the workspace resource. Off withholds workspace credentials and prompt context. Independent workflows do not receive workspace credentials.

Select external servers for Codex, Claude Code or Antigravity with **Use only selected**. An empty selection excludes all user-configured servers. For Codex, optionally enter a comma-separated allowlist of tool names per server. Existing tool restrictions still apply. The list shows local server names without launching servers. Remote sessions resolve names on the execution host. Claude Code and Antigravity use temporary files for selected server definitions. Select only trusted servers.

#### Settings → Agent → Skill

Open **Skill** beside a device in **Machines & terminals**. On a phone, tap the online count first. Pick a destination and either Codex or Claude Code. **Installed** shows user skills with a short revision computed from the complete file tree. **Check versions** reads declared versions and checks entry files. Select a name to preview `SKILL.md`. Use **Install** beside `wuwei-skill` for the bundled guide.

Choose a source under **Compare & sync**. Open a skill present on both devices to compare entry files and see which other files changed. Select one or more items, review the source, destination and revisions and confirm. The server relays transfers between two clients without installing the skill on the server. A batch stops at the first error and reports how many items succeeded. Updating, removing or restoring a skill backs up the current target directory. **Version history** can restore a backup. Restoring consumes the selected version.

Management covers `.codex/skills`, `.agents/skills` and `.claude/skills` under the user's home directory. Transfers skip `.git` and reject symbolic links, special files and directories over 16 MiB or 2,048 files. Each WS message, including encoded files and metadata, must fit within 4 MiB. Only sync skills from trusted sources.

#### Settings → Agent → Loading rules → Skill

For Codex and Claude Code, choose **Use only selected**, **Disable selected** or **Disable all**. Discovery looks for direct child directories containing `SKILL.md` in the Codex home skills folder, user and repository `.agents/skills` and Claude user and project skills folders. Launchers repeat discovery on the execution host in the working directory. Built-ins, plugin skills and other directories are outside this scan. Disable all also turns off Claude Code slash commands.

#### Apply and remove overrides

On the MCP or Skill page, edit or select a source configuration and choose **Apply to…**. Each row represents global settings or a group in this vault. Each column represents defaults or a single agent. **Select groups** leaves the global row unchecked. Explicit settings on this page replace the corresponding options at each selected target. Workspace access only applies to defaults. Tool allowlists only apply to Codex. Unsaved edits can be applied without saving the source unless you select **Also save changes to the source**.

Each copy is independent. Expand **Configured targets**, choose a target and confirm **Delete configuration** to remove just that page’s override. New sessions inherit parent settings or defaults. Server definitions, skill files and other overrides remain intact.

Global settings apply first, followed by agent, group, then agent within group. Workflow nodes can override the agent's global settings separately on this device, keyed by vault path, workflow ID, node ID and agent. These settings stay out of YAML. Open a new terminal to apply changes. Custom Codex filters require Python 3.11 or later. These settings control Wuwei launchers and workspace access. Filesystem access, other clients, plugins and project-specific tools are outside their scope.

#### Context and PDF navigation for group terminals

Desktop workspace sessions with content access can use a loaded, non-minimized PDF in this group by its exact `path`.

- Use `read_pdf_chapter` for the current section or specify `chapter`. Each call reads up to five pages. Pass `next_page` as `from_page` to continue. Without an outline it reads the current page. A text layer is required.
- `navigate_pdf` moves the card to one destination. Supply a 1-based `page`, a unique `chapter` title or a text `query` for the first match. Use Back in the card toolbar to return.

Run `codex`, `claude` or `agy` in a new Herdr workspace shell to connect to `wuwei_workspace`. The launchers require Python 3.8 or later on the execution host (`python.exe` on Windows, `python3` on macOS and Linux). Normal CLI sign-in and trust prompts still apply.

- Codex uses per-process configuration with `WUWEI_MCP_URL` and `WUWEI_MCP_TOKEN`. The launcher disables recognized user entries for the full vault, including `wuwei` and `theforest`. Avoid separate tools with vault access and keep the server name `wuwei_workspace` free.
- Claude Code uses strict per-session MCP configuration. Antigravity CLI uses an embedded server, a temporary home and a stdio bridge. It reuses existing Antigravity application directories. Other global settings in the regular home directory may be unavailable.
- Only the new shell's PATH is changed. Absolute paths, aliases or resetting PATH can bypass the launchers. No workspace token is written to arguments or MCP files.
- Remote terminals reach workspace MCP through their local hostd. Requests and subscription notifications share the WebSocket connection. Workspace credentials are bound to the terminal’s machine and workspace.

- Call `inspect_workspace` before each turn. It returns the original group's ID and name, active note, cards, hashes, group terminals and version. PDF cards include the current page in `pdf_page`, starting at 1. Changing the foreground group leaves the binding intact.
- Subscribe to `wuwei://workspace` and fetch the resource again after an update. Compare `version` and each card's `content_hash`. Use `read_note` with the exact path to fetch changed bodies. Clients without subscriptions must refresh explicitly. Reads use saved, indexed content and fail if indexing fails.
- Pinned and minimized cards remain open. Closing a card removes access on the next sync. A note open in two groups is shared. This endpoint exposes no backlink traversal, global queries or writes.
- A PowerShell script can fetch the snapshot with `Invoke-RestMethod -Uri $env:WUWEI_CONTEXT_URL -Headers @{Authorization="Bearer $env:WUWEI_MCP_TOKEN"}`. The UI renews the snapshot every 30 seconds. Reads pause after two minutes without a sync.
- Deleting a group, unbinding, ending the terminal, switching vaults or exiting Wuwei invalidates the binding. Start a fresh shell in the destination group. Existing and externally attached processes keep their original environment. The scope covers Wuwei-issued context only. It cannot erase prior messages, change OS file permissions or constrain independently configured tools or vault-wide scheduled workflows.

## Index operation and development

- Wuwei watches the vault using fsnotify on Linux and macOS, and recursive `ReadDirectoryChangesW` on Windows. Watch events are batched. Ordinary edits are reconciled by path and content hash. Directory structure changes and event overflows trigger a full reconciliation. On Linux and macOS, `SIGTERM` initiates a graceful shutdown.
- Notes, links, chunks, and vectors share a versioned SQLite cache. Wuwei uses WAL, one writer connection, and up to four reader connections, with a target page cache of about 4 MiB per connection. On startup Wuwei loads path order, graph edges, tags and typed properties from SQLite into memory. It publishes updates only after a successful commit. A new cache format rebuilds from Markdown. To retain vector data, use SQLite's online backup API while Wuwei is running or copy the cache after a clean shutdown and WAL checkpoint.
- The database baseline is in [001_base.sql](../internal/dbsql/sql/migrations/001_base.sql). SQLite queries and Go row mappings live in [internal/dbsql](../internal/dbsql). [graph.go](../internal/index/graph.go) builds the in-memory keyword index and [query.go](../internal/index/query.go) verifies and ranks matches. Use `CGO_ENABLED=0` with the target `GOOS` and `GOARCH` for cross-compilation.
- Each open vault has 4,096 cache slots for eligible keyword and graph queries. Reuse requires matching filters, limits and index revision. Wuwei caches up to 64 query embeddings and ranks current chunks on each vector search. [Live grep](../internal/index/grep.go) checks file size, modification time and metadata change time before reusing text. It rereads files when the change time is unavailable.
- Run `go test ./...` for backend tests. If the local embedding model is installed, set `WUWEI_TEST_BGE_DIR` and run `go test -count=1 ./internal/semantic` to exercise real inference.
- Run `go test ./internal/index -run '^$' -bench '^BenchmarkQuery$' -benchmem -benchtime=600ms -count=3` to benchmark [retrieval](../internal/index/benchmark_test.go) over 10,000 generated notes. Timings cover `Store.Query` after indexing. The two `Repeated` cases include cache hits. `Unique` rotates identifiers and `Scoped` varies both the phrase and the folder. The benchmark excludes network overhead and model inference.
- Run `go test ./internal/index -run '^$' -bench '^BenchmarkEditAndQuery$' -benchtime=11x -benchmem` to measure a single body edit in a vault of 50,000 notes. The benchmark reports mean times in microseconds for incremental sync, the first keyword query and the first live grep after each edit.
