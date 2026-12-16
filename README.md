# Travel Hub

A read-only, offline-first, zero-dependency PWA that renders Markdown trip itineraries (`plan.md`) and caches referenced PDF attachments locally in the browser.

**Live app:** <https://shuang-liu.github.io/travel-hub/>

This repository holds only the **public UI shell** — no trip data, no backend, no build step, no analytics, and no third-party scripts, fonts, or CDNs. Any GitHub repository (or static directory) that follows the [Data Repository Protocol](#data-repository-protocol) below can be viewed in Travel Hub, with all edits happening in Git.

## Features

- **Itinerary:** collapsible day cards (collapsed by default, with **Expand all** / **Collapse all**), optional multi-leg filter pills and dividers, structured pass rows, `🧺 Laundry` / `🧺 Tight` header badges, and a timeline with `★` priority highlights.
- **Checklist:** grouped `- [ ]` / `- [x]` items rendered as display-only status marks (read-only).
- **Notes:** an overview card from leading `>` blockquotes plus all remaining `##` sections.
- **Sync & offline export:** sync from GitHub, switch trips and branches, inspect last-synced `branch · sha · time`, open a local `.md` file, download the active `.md`, or **Export Offline .html** (bundles the shell, active `plan.md`, and cached PDFs as base64 into one standalone file, without your token).
- **Inline helpers:** backtick `` `tokens` `` become tap/click-to-copy chips (`Enter`/`Space` accessible); `./attachments/<file>.pdf` links open cached PDFs in a new tab (or download via `data:` URI from a `null`-origin standalone export); `tel:` links render as phone pills.
- **Search & themes:** live case-insensitive search across Itinerary, Checklist, and Notes (press `/` to focus); **Light** (warm paper), **Auto** (follows system), and **Dark** themes.
- **Bilingual parsing:** English UI with parser support for both English and Chinese section headings, pass labels, and time markers.
- **Branch preview:** lists up to 100 branches (`main` first, then alphabetical) plus **Other branch / ref…** for tags, commit SHAs, or repos with more than 100 branches. Any non-`main` branch shows a preview banner with **Switch to main**.

## Quick start

1. **Create a data repo** following the [Data Repository Protocol](#data-repository-protocol) (start from [`TEMPLATE.md`](./TEMPLATE.md)).
2. **Create a read-only token** (for private repos): a GitHub **fine-grained personal access token** scoped strictly to your data repo with **`Contents: Read-only`** (also covers listing branches). Do not use a write token or grant access to this UI repo. *(Public repos work without a token for manual **Pull** and **Save & Refresh Lists**; automatic sync and branch auto-refresh require both a repo and a token.)*
3. **Connect in Travel Hub:** open <https://shuang-liu.github.io/travel-hub/> (or your own static host).
   - **iPhone / iPad:** tap **Share → Add to Home Screen** *first*, then launch the installed app before entering settings — Safari tabs and installed PWAs do not share storage.
   - In **Sync**, enter **Repository** (`owner/repo`), **Trip folder** (or tap **Save & Refresh Lists**; leave blank for a repo-root single trip), **Token (read-only)**, and **Branch** (`main`), then tap **Pull**.

**Without GitHub:** tap **Open local .md** in **Sync**, or serve this repo alongside a local `./plan.md` and `./attachments/`.

---

## Data Repository Protocol

This is the canonical compatibility contract for Travel Hub. Any data repository conforming to the rules below is directly viewable in Travel Hub — **no manifest, config file, or build step is required**.

### 1. Transport & access

Travel Hub supports three ways to load data (all strictly read-only):

1. **GitHub repository (remote sync):** a public or private repository on `github.com`, identified as `owner/repo` (only `https://api.github.com` is supported; other Git hosts are not queried). When a token is configured, it is sent as `Authorization: Bearer <token>`. Only these `GET` endpoints are called:
   - `GET /repos/{owner}/{repo}/contents/?ref={ref}` (`Accept: application/vnd.github+json`) — trip discovery.
   - `GET /repos/{owner}/{repo}/branches?per_page=100` (`Accept: application/vnd.github+json`) — branch list (first 100 branches, unpaginated).
   - `GET /repos/{owner}/{repo}/contents/{prefix}plan.md?ref={ref}` (`Accept: application/vnd.github+json`) — reads `sha` and inline base64 `content` (so `plan.md` must be small enough for the Contents API to return `content` inline).
   - `GET /repos/{owner}/{repo}/contents/{prefix}attachments/{filename}?ref={ref}` (`Accept: application/vnd.github.raw+json`) — raw PDF bytes, up to 4 concurrent downloads, with `{filename}` passed through `encodeURIComponent`.
   - `{ref}` defaults to `main`. Any branch, tag, or commit SHA accepted by GitHub's `ref` parameter works (use **Other branch / ref…** for refs outside the first 100 branches).
2. **Static HTTP directory (local / self-hosted):** `./plan.md` and `./attachments/<filename>.pdf` served from the same directory as `index.html`. Checked automatically on load when hosted on `localhost` / `127.0.0.1`, or whenever `repo` and `token` are not both set.
3. **Standalone local file:** a single `.md` file picked via **Open local .md** (PDF attachments are not loaded from disk).

### 2. Directory layout & trip discovery

Two layouts are supported:

```text
# Multi-trip repository (recommended)        # Single-trip repository (repo root)
owner/trips/                                  owner/my-trip/
├── README.md          (ignored)              ├── plan.md
├── .github/           (ignored)              └── attachments/      (optional)
└── <trip-id>/                                    └── 01-Flight.pdf
    ├── plan.md        (required)
    ├── attachments/   (optional)
    │   └── 01-Flight.pdf
    └── *.md           (ignored)
```

- **Prefix & naming:** for multi-trip repos, `{prefix}` is `<trip-id>/` (leading/trailing `/` stripped). Because `<trip-id>` is inserted directly into the URL path without encoding, use URL-safe names (e.g. `lowercase-with-hyphens`). For single-trip repos, leave **Trip folder** blank (`{prefix}` is empty).
- **Discovery rule:** every root entry with `type === "dir"`, `!name.startsWith(".")`, and `name !== "attachments"` is treated as a trip (sorted lexicographically).
  - In a **multi-trip** repo, **every** non-dot top-level directory (except `attachments`) **must** contain a `plan.md`. Put shared non-trip files at the repo root or in dot-directories (e.g. `.github/`), not in folders like `docs/` or `scripts/`.
  - In a **single-trip** repo, do not create non-dot top-level directories other than `attachments/`.
- **Single-trip auto-select & rename recovery:** if **Trip folder** is blank and discovery returns exactly one directory, it is selected automatically. If `{prefix}plan.md` returns HTTP `404` and discovery returns exactly one directory (different from the configured one), Travel Hub switches to it and retries once.
- **Extra files:** any other files at the repo root or inside `<trip-id>/` (such as sibling `*.md` reference documents or `AGENTS.md`) are ignored by the viewer.

### 3. `plan.md` encoding & section routing

- **Encoding & line model:** UTF-8 text with `LF` or `CRLF` line endings. The parser is **line-based** — keep one logical bullet/item per line (wrapped continuation lines are not merged into the preceding bullet).
- **Headings:** must start at column 0 with `# `, `## `, `### `, or `#### ` (exact `#` count plus a single space).
- **Title (`# `):** the first `# ` line sets the document title (subsequent `# ` lines are ignored). It is split on `|`, `｜`, `—`, or `–`; the trimmed first segment becomes the top-bar label if 1–18 characters long, otherwise the uppercased `<trip-id>` (hyphens → spaces) or `Travel Hub` is used.
- **Overview (`>`):** trimmed lines starting with `>` *before* the first `## ` heading render as the first card in **Notes**, titled `路线总览` if the `# ` title (or, if absent, the first overview line) contains CJK (`U+4E00`–`U+9FFF`), otherwise `Overview`. Other lines before the first `## ` are ignored.
- **Section routing (`## `):**
  1. **Itinerary tab** (at most one section): the first `## ` matching `/^(每日行程|行程|itinerary|schedule|daily\s+plan|day[\s-]by[\s-]day)/i`; if none matches, the first `## ` with no task lines and at least one `### ` subsection.
  2. **Checklist tab** (zero or more sections): every `## ` containing at least one task line matching `/^\s*-\s+\[([ xX])\]\s+(.*)$/`; if none exist in the document, every `## ` matching `/^(待办|checklist|tasks|to-?do)/i`. *(Do not put `- [ ]` / `- [x]` lines inside the Itinerary section, or it will also appear in Checklist.)*
  3. **Notes tab:** all remaining `## ` sections, in document order.

### 4. Itinerary section grammar

- **Leg groups (`#### `):** optional `#### <Title>` lines group the `### ` day cards that follow them (used *above* `### ` as phase dividers; resets the active day card). The filter-pill label is the text before the first `(` or `（`. Dividers and filter pills appear only when **2 or more** `#### ` lines exist in the Itinerary section; empty groups get no pill.
- **Day cards (`### `):** each `### <DatePart> · <Headline>` (split on `·` or `|`; segments after the first are rejoined with ` · `, or the full heading is used if there is no delimiter) creates one collapsible day card.
  - Recognized leading dates in `<DatePart>` (checked in order):
    1. `YYYY-MM-DD` → displayed as `MM.DD`
    2. `M/D` or `M.D`, with optional range (`M/D–D`, `M/D-D`, `M/D–M/D`, `M/D-M/D`) → zero-padded `MM.DD` (e.g. `1/13–15` → `01.13–15`, `1/31–2/1` → `01.31–02.01`)
    3. English month name + day (e.g. `Jan 15`, `January 15–16`)
    4. `Day N` or `DN` (case-insensitive)
  - Recommended format: `M/D Weekday · Headline` (e.g. `### 1/15 Fri · Arrival → First Stop`), since the weekday subtitle strips only the first whitespace-delimited token of `<DatePart>` (multi-word dates like `Jan 15 Fri` leave `15 Fri` in the subtitle). Keep the parsed date unique per card within a trip — it keys open/closed state (falling back to card index when absent).
- **Day-card body lines** (blank lines ignored; matched in order, case-insensitive; colon may be ASCII `:` or full-width `：`):
  - **Route line:** `- **<Label>:** <body>` where `<Label>` starts with `Route`, `Drive`, or `路线`, or equals `行程概览` (if repeated, the last one wins). A leading `**...**` span in `<body>` is stripped when displayed. Phrases matching `drive ~<x>` / `driving: <x>` (up to `;`, `,`, `(`, `·`) or `(驾驶|再开|往返驾驶)约 <x>` (up to `；`, `，`, `（`, `(`, `·`) populate the collapsed card subtitle.
  - **Pass rows:** `- **<Label>:** <body>`, rendered in a stacked pass block above the timeline:

    | Badge | English labels | Chinese labels |
    |---|---|---|
    | `Flight` | `Flight` | `航班`, `航班通行证` |
    | `Transit` | `Train`, `Rail`, `Transit` | `火车`, `火车通行证`, `高铁`, `高铁通行证`, `交通`, `交通参考`, `交通通行证` |
    | `Ferry` | `Ferry`, `Cruise` | `渡轮`, `渡轮通行证`, `船票`, `船票通行证` |
    | `Car` | `Car`, `Rental`, `Transfer` | `租车`, `租车通行证`, `包车`, `包车通行证`, `接送`, `接送通行证` |
    | `Stay` | `Stay`, `Hotel`, `Lodging` | `住宿`, `住宿通行证`, `住宿待定`, `酒店`, `酒店通行证` |
    | `Plan` | `Plan`, `Status` | `规划`, `规划方案`, `待定`, `待定方案` |
    | `Pass` | `Pass`, `Ticket` | `门票`, `门票通行证`, `通行证` |
    | `<Given>` / `Pax` | `Passenger`, `Traveler`, `Pax` + optional `[·•:-]` + `<Name>` | `乘客` + optional `[·•:-]` + `<Name>` |

    - For passenger rows, `<Name>` formatted as `LAST / FIRST` takes `FIRST` as the badge; otherwise the first whitespace-separated word is used (title-cased, text from `(` onward dropped).
    - **Collapsed subtitle:** a card with no route line, no timeline items, and a `Flight` or `Transit` pass shows the first two `·`-separated segments of that pass. Otherwise it shows the first `·`-separated segment of the first `Stay` pass (or first two of `Flight` if no `Stay`), followed by any extracted drive duration (full-width `（…）` stripped).
    - **Laundry badge:** in the first `Stay` pass (non-transit-only cards), `🧺 <note>` (up to the next `·`) renders a `🧺 Laundry` pill on the collapsed header, or `🧺 Tight` if `<note>` matches `/时间紧|tight/i`. Omit `🧺` when laundry is unavailable.
  - **Ignored legacy line:** lines starting with `- **住：**` are skipped.
  - **Timeline items:** all other non-empty lines (typically `- ...` or `* ...`; a leading `[-*]\s+` is stripped). Left-column token extraction:
    - Optional `~` or `约` + `H:MM`/`HH:MM` (optional `–HH:MM`/`-HH:MM` and `AM`/`PM`) → displays `[~]H:MM`. **Note:** any trailing `–HH:MM` end time and `AM`/`PM` suffix are stripped; use 24-hour times and repeat the end time in the bullet text when it matters.
    - `Optional:` / `可选：` → displays `Opt`.
    - `①`–`⑥` → displays that circled digit.
    - Anything else → displays `·`.
    - Any line containing `★` is highlighted as a priority stop.

### 5. Checklist & Notes grammar

- **Checklist:** task lines must match `/^\s*-\s+\[([ xX])\]\s+(.*)$/` (`-`, not `*`). Tasks are grouped into cards by `### ` subheadings (tasks before any `### ` use the `## ` title; avoid `#### ` inside Checklist sections). Non-task lines are not rendered. Status marks are display-only.
- **Notes:** rendered line by line:
  - Blank lines and `---` close an open list and emit nothing.
  - Leading `>` → paragraph (`<p>`).
  - Leading `- ` or `* ` → flat list item (`<ul><li>`, no nesting).
  - Any other line → paragraph (`<p>`).

### 6. Inline syntax

Applied to route, pass, timeline, checklist, and notes text (`\#` is unescaped to `#`; raw HTML is escaped):

- `` `token` `` → tap/click-to-copy chip (emails over 24 characters may wrap before `@`).
- `[label](href)` → link (`target="_blank" rel="noopener"`). `href` may contain one level of balanced parentheses and no whitespace; `label` supports `**bold**` and `★`.
  - `tel:...` → phone pill.
  - `*.pdf` (case-insensitive) → PDF pill (only `./attachments/<filename>.pdf` is pre-fetched and cached offline; see below).
  - Links to sibling `.md` files or other repo docs **must** use full `https://...` URLs (relative `./other.md` links resolve against Travel Hub's origin, not the data repo).
- `**bold**`, `*italic*` (bounded by start/whitespace/`(` and end/whitespace/punctuation), and `★` (accented star).
- Full-width parentheticals `（...）` of 24+ characters (without nested `（`/`）`) are softened as secondary text in pass rows, timeline items, and checklist items.

### 7. PDF attachments

- Place PDFs **flat** inside `{prefix}attachments/<filename>.pdf` (no subdirectories).
- Reference them in `plan.md` matching `/\.\/attachments\/([^)\s]+\.pdf)/g`:
  - **Must** begin with `./attachments/` (not `attachments/` or `../`).
  - **Must** end with lowercase `.pdf`.
  - **Must not** contain whitespace, `)`, or `/`.
- Unreferenced files in `attachments/` are ignored by Travel Hub (data repos may enforce stricter policies such as 1:1 matching or CI validation on their own).
- **Prefer immutable filenames:** cached PDFs are keyed by `pdf:<trip-id>:<filename>` (`pdf:default:<filename>` for repo-root layout), shared across branches. Auto-sync and branch switching skip filenames already in IndexedDB; replacing a PDF under the same filename requires users to tap **Pull** manually.

### 8. Unsupported constructs & caveats

- **Not rendered:** Markdown pipe tables (`| ... |`), fenced code blocks, images (`![]()`), nested lists, and `### ` subheadings inside Notes (all appear as plain text). Keep tables and long reference docs in sibling `*.md` files and link to them with full `https://` URLs.
- **Per-trip cache (not per-branch):** switching branches overwrites the cached `plan.md` for that trip and reuses same-named cached PDFs until a manual **Pull**.
- **Trust boundary:** inline text is HTML-escaped, but Markdown link `href` schemes are not allowlisted — only sync repositories you trust.
- **Optional repo policies:** rules such as strict 1:1 PDF matching, document-provenance requirements, or validation workflows are *outside* this protocol and left to each data repository.

---

## Sync, caching & privacy

- **Auto-sync:** when `repo` and `token` are set and online, the app pulls silently on load and when returning to the tab/app (`visibilitychange`, 60 s cooldown). Opening **Sync** refreshes the branch list (15 s cooldown).
- **PDF refresh:** silent auto-sync, picking a branch, and **Switch to main** fetch only PDFs missing from IndexedDB. Manual **Pull** force-refreshes all referenced PDFs and refreshes the branch list.
- **Local storage:** `plan.md`, SHA, sync metadata, theme, and GitHub config (including the PAT) are stored in `localStorage`. `plan.md`, PDF blobs, and a backup mirror of the GitHub config (`cfg:gh`) are stored in IndexedDB (`travel_hub_vault_v1`), and the app requests `navigator.storage.persist()`. Nothing is sent anywhere except `api.github.com`.
- **Service worker (`sw.js`):** precaches `CORE_ASSETS` and uses network-first (`cache: 'no-cache'`) with offline cache fallback for same-origin `GET` requests. Cross-origin requests are not intercepted.

## Repository layout

```text
travel-hub/
├── index.html             # Complete app (HTML, CSS, vanilla JS)
├── sw.js                  # Service worker (precache + network-first fallback)
├── manifest.webmanifest   # PWA manifest
├── icon.svg               # Vector icon
├── icon-192.png           # PWA icon (192×192)
├── icon-512.png           # PWA icon (512×512)
├── apple-touch-icon.png   # iOS home-screen icon (180×180)
├── TEMPLATE.md            # Starter plan.md template
└── README.md              # Docs & Data Repository Protocol
```

## Local development & checks

Serve the repository root with any static HTTP server:

```bash
python3 -m http.server 8000
```

Syntax-check `sw.js` and the inline `<script>` in `index.html`:

```bash
node --check sw.js
node -e 'const fs=require("fs"),m=fs.readFileSync("index.html","utf8").match(/<script>([\s\S]*?)<\/script>/);process.stdout.write(m[1]);' | node --check
```

## Contributing

**Contributions from humans, AI agents, and human–agent teams are all welcome** — issues, bug fixes, UI/accessibility improvements, parser fixes, and new features alike. Open an issue or pull request against `main` (merges to `main` deploy directly to GitHub Pages).

A few guidelines to keep changes easy to merge:

- **Zero personal data:** never include real trip data, names, emails, confirmation codes, tokens, or private repository references in code, examples, or PRs.
- **Stay minimal and self-contained:** keep the zero-build, zero-dependency, single-file vanilla HTML/CSS/JS architecture and the read-only, offline-first design.
- **Stay tool-agnostic:** do not add harness- or vendor-specific instruction or config files.
- **Keep the protocol compatible and current:** avoid breaking repositories that follow the [Data Repository Protocol](#data-repository-protocol), and update that section (plus `TEMPLATE.md` if relevant) whenever changing parsing, layout, or sync behavior.
- **Bump `CACHE_NAME` in `sw.js`** (e.g. `travel-hub-v12` → `travel-hub-v13`) whenever modifying `sw.js` or any file listed in `CORE_ASSETS`.
- **Verify and state what you tested:** run the syntax checks above, check light and dark themes and narrow mobile widths (`320`–`412 px`) plus `768 px+` for zero JS errors and no horizontal overflow, and note in the PR what you verified (and anything you could not).
