# Travel Hub

A read-only, offline-first, zero-dependency PWA that renders Markdown trip itineraries (`plan.md`) and caches referenced PDF attachments locally in the browser.

**Live app:** <https://shuang-liu.github.io/travel-hub/>

This repository holds only the **public UI shell** — no trip data, no backend, no build step, no analytics, and no third-party scripts, fonts, or CDNs. Keep your itineraries and booking PDFs in a separate (typically private) GitHub repository, and make all edits in Git.

## Features

- **Itinerary:** collapsible day cards (collapsed by default, with **Expand all** / **Collapse all**), optional multi-leg filter pills and dividers (shown when 2+ `####` legs exist), structured pass rows, `🧺 Laundry` / `🧺 Tight` header badges, and a timeline with `★` priority highlights.
- **Checklist:** grouped `- [ ]` / `- [x]` items rendered as display-only status marks (read-only).
- **Notes:** an overview card from leading `>` blockquotes (`Overview`, or `路线总览` when CJK text is present) plus all remaining `##` sections.
- **Sync & offline export:** sync from GitHub, switch trips and branches, inspect last-synced `branch · sha · time`, open a local `.md` file, download the active `.md`, or **Export Offline .html** (bundles the shell, active `plan.md`, and cached PDFs as base64 into one standalone file, without your token).
- **Inline helpers:** backtick `` `tokens` `` become tap/click-to-copy chips (`Enter`/`Space` accessible); `./attachments/<file>.pdf` links open cached PDFs in a new tab (or download via `data:` URI from a `null`-origin standalone export); `tel:` links render as phone pills.
- **Search & themes:** live case-insensitive search across Itinerary, Checklist, and Notes (press `/` to focus); **Light** (warm paper), **Auto** (follows system), and **Dark** themes.
- **Bilingual parsing:** English UI with parser support for both English and Chinese section headings, pass labels, and time markers.
- **Branch preview:** lists up to 100 branches (`main` first, then alphabetical) plus **Other branch / ref…** for tags, commit SHAs, or repos with more than 100 branches. Any non-`main` branch shows a preview banner with **Switch to main**.

## Quick start

### 1. Prepare a trip data repository

Put one folder per trip in a separate GitHub repo (start from [`TEMPLATE.md`](./TEMPLATE.md)):

```text
owner/trips/
└── trip-2027/
    ├── plan.md
    └── attachments/
        └── 01-Flight.pdf
```

- Trip discovery lists every non-dot top-level directory except `attachments`, so keep shared files at the repo root or inside dot-directories (e.g. `.github/`).
- A single-trip repo with `plan.md` and `attachments/` at the root also works — leave **Trip folder** blank (`(repo root)`).

### 2. Create a read-only token

For a private data repo, create a GitHub **fine-grained personal access token** scoped strictly to that data repo with **`Contents: Read-only`** (this also covers listing branches). Do not use a write token or grant access to this UI repo.

*(For a public data repo, manual **Pull** and **Save & Refresh Lists** work without a token; automatic background sync and auto-refreshing the branch list only run when both a repository and a token are configured.)*

### 3. Connect in Travel Hub

1. Open <https://shuang-liu.github.io/travel-hub/> (or your own static host).
   - **iPhone / iPad:** tap **Share → Add to Home Screen** *first*, then launch the installed app before entering settings — Safari tabs and installed PWAs do not share storage.
2. Open **Sync** and fill in **Repository** (`owner/trips`), **Trip folder** (or tap **Save & Refresh Lists**), **Token (read-only)**, and **Branch** (`main`).
3. Tap **Pull** to fetch `plan.md` and cache all referenced PDFs offline.

**Without GitHub:** tap **Open local .md** in **Sync**, or serve this directory alongside a local `./plan.md` and `./attachments/` (checked automatically on `localhost`/`127.0.0.1`, or whenever no repository + token is configured).

## Sync, caching & privacy

- **Network calls:** the only external requests made by the app go to `https://api.github.com` (Contents API for repo root, `plan.md`, and raw PDFs with up to 4 concurrent downloads; Branches API with `per_page=100`).
- **Auto-sync:** when `repo` and `token` are set and online, the app pulls silently on load and when returning to the tab/app (`visibilitychange`, 60 s cooldown). Opening **Sync** refreshes the branch list (15 s cooldown).
- **PDF refresh behavior:** silent auto-sync, picking a branch, and **Switch to main** download only PDFs missing from IndexedDB. Manual **Pull** force-refreshes all referenced PDFs (use this if a PDF was replaced under the same filename) and refreshes the branch list.
- **Local storage:** `plan.md`, SHA, sync metadata, theme, and GitHub config (including the PAT) live in `localStorage`. `plan.md`, PDF blobs, and a backup mirror of the GitHub config (`cfg:gh`) live in IndexedDB (`travel_hub_vault_v1`), and the app calls `navigator.storage.persist()`.
- **Service worker (`sw.js`):** precaches `CORE_ASSETS` and uses network-first (`cache: 'no-cache'`) with offline cache fallback for same-origin `GET` requests. Cross-origin requests are not intercepted.

## `plan.md` format

See [`TEMPLATE.md`](./TEMPLATE.md) for a minimal example. Key parser rules in `index.html`:

| Element | Syntax | Behavior |
|---|---|---|
| Title | `# Short Title \| Subtitle` | Splits on `\|`, `｜`, `—`, or `–`; left part becomes the header title if ≤18 chars (else trip folder name or `Travel Hub`). |
| Overview | `> ...` before first `##` | Rendered as the first card in **Notes**. |
| Itinerary | `## Itinerary` | Matches `Itinerary`, `Schedule`, `Daily plan`, `Day-by-day`, `每日行程`, or `行程` (fallback: first non-task `##` containing `###`). |
| Leg group | `#### Leg Name (dates)` | Phase divider and filter pill (label before `(` / `（`); rendered when 2+ legs exist. |
| Day card | `### 1/15 Fri · Headline` | Splits on `·` or `\|`. Parses `M/D`, `M.D`, date ranges, `YYYY-MM-DD`, `Jan 15`, and `Day N` / `DN`. |
| Route line | `- **Route:** ...` | Also `Drive`, `路线…`, `行程概览`. Extracts `drive ~…` / `驾驶约 …` / `再开约 …` / `往返驾驶约 …` into the collapsed subtitle. |
| Pass rows | `- **<Label>:** ...` | `Flight`, `Train`/`Rail`/`Transit`, `Ferry`/`Cruise`, `Car`/`Rental`/`Transfer`, `Stay`/`Hotel`/`Lodging`, `Plan`/`Status`, `Pass`/`Ticket`, `Passenger`/`Traveler`/`Pax · Name` (and Chinese equivalents). |
| Laundry pill | `🧺 <note>` in a `Stay` row | Delimited by `·`. Shows `🧺 Laundry`, or `🧺 Tight` if `<note>` contains `tight` or `时间紧`. |
| Timeline | `- 14:00 ...` | Leading `HH:MM` (optional `~` / `约`), `Optional:` / `可选：`, or `①`–`⑥` fill the left column; `★` highlights the stop. |
| Checklist | `## ...` with `- [ ]` / `- [x]` | Grouped by `###` (fallback heading match: `Checklist`, `Tasks`, `To-do`, `待办`). Display-only. |
| Notes | Any other `##` section | Renders `>` blockquotes, flat `- ` / `* ` lists, and paragraphs. |
| Inline | `` `code` ``, `**bold**`, `*italic*`, links | `./attachments/<file>.pdf` (no spaces, lowercase `.pdf`) is cached offline; `tel:` becomes a pill; full-width `（…）` of 24+ chars are softened in passes, timeline, and checklist. |

## Known limitations

- **No Markdown tables or nested lists:** `| ... |` tables render as raw text, and list items are flat.
- **Single `plan.md` per trip:** sibling `.md` files in a trip folder are not fetched or rendered; link to them with full `https://` URLs rather than relative `./file.md` paths.
- **Leading time ranges:** a bullet starting with `17:00–19:00` shows only `17:00` in the left column and strips `–19:00`; repeat the end time in the bullet text when it matters.
- **Branch list pagination:** only the first 100 branches are listed; use **Other branch / ref…** beyond that.
- **Cache keys are per trip, not per branch:** `plan.md` and PDFs (`pdf:<trip>:<filename>`) are shared across branches of the same trip folder, so switching branches overwrites the cached `plan.md` and reuses same-named PDFs until a manual **Pull**.
- **Trust boundary:** inline text is HTML-escaped, but Markdown link `href` schemes are not allowlisted — only sync repositories you trust.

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
└── README.md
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
- **Bump `CACHE_NAME` in `sw.js`** (e.g. `travel-hub-v12` → `travel-hub-v13`) whenever modifying `sw.js` or any file listed in `CORE_ASSETS`.
- **Keep `plan.md` compatible:** avoid breaking existing English or Chinese `plan.md` syntax, and update this `README.md` (and `TEMPLATE.md` if relevant) when changing the format contract.
- **Verify and state what you tested:** run the syntax checks above, check light and dark themes and narrow mobile widths (`320`–`412 px`) plus `768 px+` for zero JS errors and no horizontal overflow, and note in the PR what you verified (and anything you could not).
