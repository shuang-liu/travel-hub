# Travel Hub

An offline-first PWA with zero runtime dependencies that renders Markdown trip itineraries (`plan.md`) and sibling reference documents, caches referenced PDF attachments locally in the browser, and supports optional inline comment threads backed by GitHub Issues. Trip files themselves remain strictly read-only in the app.

This repository holds only the **public UI shell** (`public/`) and a tiny, stateless **GitHub App OAuth Worker** (`worker/index.js`) for Cloudflare Workers — no trip data, no database, no build step, no analytics, and no third-party scripts, fonts, or CDNs. Trip files and PDFs never pass through the Worker; the browser fetches them directly from `api.github.com`. Any GitHub repository (or static directory) that follows the [Data Repository Protocol](#data-repository-protocol) below can be viewed in Travel Hub, with all edits happening in Git.

## Features

- **Itinerary:** collapsible day cards (collapsed by default, with **Expand all** / **Collapse all**), optional multi-leg filter pills and dividers, structured pass rows, `🧺 Laundry` / `🧺 Tight` header badges, and a timeline with `★` priority highlights.
- **Checklist:** grouped `- [ ]` / `- [x]` items rendered as display-only status marks (read-only).
- **Notes & sibling docs:** an overview card from leading `>` blockquotes, all remaining `##` sections of `plan.md`, plus automatic in-app pill tabs for sibling `*.md` reference files in the trip folder (with pipe tables, subheadings, nested lists, blockquotes, horizontal rules, and fenced code blocks).
- **Optional inline comments (GitHub Issues):** highlight any text, hover a line, or tap **Pick a line** to anchor a comment thread on Itinerary, Checklist, Notes, or sibling docs (including table rows). Threads render as inline highlights with reply counts, unread dots, drift/outdated-quote indicators, a side-by-side drawer on wide screens (`≥1180 px`) or bottom sheet on mobile (`<760 px`), **Resolve** / **Reopen**, and **Copy** / **Copy open** Markdown export. Trip files stay untouched (`Contents: Read-only`).
- **GitHub App sign-in & offline export:** sign in with GitHub (OAuth 2.0 + PKCE, per-user identity, no personal access tokens), auto-discover installed repositories, switch trips and branches, inspect last-synced `branch · sha · time`, open a local `.md` file, download the active `.md`, or **Export Offline .html** (bundles the shell, active `plan.md`, cached sibling `*.md` docs, and cached PDFs as base64 into one standalone file, with no credentials).
- **Inline helpers:** backtick `` `tokens` `` become tap/click-to-copy chips (`Enter`/`Space` accessible); `./attachments/<file>.pdf` links open cached PDFs in a new tab (or download via `data:` URI from a `null`-origin standalone export); `tel:` links render as phone pills; links to `plan.md` or sibling `*.md` docs open directly in-app.
- **Search & themes:** live case-insensitive search across Itinerary, Checklist, Notes, and sibling docs — preserving table headers above matching rows (press `/` to focus); **Light** (warm paper), **Auto** (follows system), and **Dark** themes.
- **Bilingual parsing:** English UI with parser support for both English and Chinese section headings, pass labels, and time markers.
- **Branch preview:** lists up to 100 branches (`main` first, then alphabetical) plus **Other branch / ref…** for tags, commit SHAs, or repos with more than 100 branches. Any non-`main` branch shows a preview banner with **Switch to main**.

## Quick start

1. **Create a data repo** following the [Data Repository Protocol](#data-repository-protocol) (start from [`TEMPLATE.md`](./TEMPLATE.md)).
2. **Open your Travel Hub deployment** (see [Self-hosting](#self-hosting-cloudflare-workers--github-app) to deploy your own free `*.workers.dev` instance).
   - **iPhone / iPad:** tap **Share → Add to Home Screen** *first*, then launch the installed app before signing in — Safari tabs and installed PWAs do not share cookies or storage.
3. **Sign in with GitHub:** in **Sync**, tap **Sign in with GitHub**. Travel Hub uses a GitHub App with **`Contents: Read-only`**, **`Issues: Read and write`**, and **`Metadata: Read-only`**, scoped only to the repositories where the app is installed. After sign-in, installed repositories are discovered automatically (a single repo and single trip folder are auto-selected and pulled).
   - *(Personal access tokens are deprecated and removed; any leftover token from an older version is automatically cleared from `localStorage` and IndexedDB without touching cached trip data.)*
   - *(Public repos still work without signing in for manual **Pull**, **Save & Refresh Lists**, and reading comments — enter `owner/repo`, or choose **Other repo…**.)*

**Without GitHub:** tap **Open local .md** in **Sync**, or serve `public/` alongside a local `./plan.md` and `./attachments/`.

## Self-hosting (Cloudflare Workers + GitHub App)

Cloudflare Workers Free serves `public/` via Static Assets and routes `/auth/*` to `worker/index.js` on the same origin (no custom domain or database required).

1. **Deploy the Worker first** (to get your `https://travel-hub.<subdomain>.workers.dev` URL):
   - In the Cloudflare dashboard, go to **Workers & Pages → Create application → GitHub**, select your fork of this repo (grant Cloudflare access to this repo only), leave the build command blank, keep the deploy command `npx wrangler deploy`, and select **Save and Deploy**.
   - *(Or from a local clone: `npm install && npx wrangler login && npx wrangler deploy`.)*
2. **Register a GitHub App** (**GitHub → Settings → Developer settings → GitHub Apps → New GitHub App**):
   - **Homepage URL:** `https://travel-hub.<subdomain>.workers.dev`
   - **Redirect URI:** `https://travel-hub.<subdomain>.workers.dev/auth/callback` (leave **Allow wildcard matching** unchecked)
   - **Expire user authorization tokens:** checked (8-hour `ghu_` access token + 6-month rotating `ghr_` refresh token)
   - **Request user authorization (OAuth) during installation:** checked
   - **Webhook → Active:** unchecked
   - **Repository permissions:** `Contents: Read-only`, `Issues: Read and write` (`Metadata: Read-only` is automatic)
   - **Where can this GitHub App be installed?:** `Only on this account` (switchable to `Any account` later)
   - Create the app, note the **Client ID** and **app slug** (from `https://github.com/settings/apps/<slug>`), then open **Credentials → Client secrets → New secret** and copy the generated secret. *(No private key is needed to install, even if GitHub displays a banner mentioning one.)*
3. **Add Worker secrets** (in Cloudflare **Workers & Pages → `travel-hub` → Settings → Runtime variables and secrets → Add variable**, check **Secret** on each, then **Add … and deploy** — or via `npx wrangler secret put <NAME>`):
   - `GITHUB_CLIENT_ID` — GitHub App Client ID
   - `GITHUB_CLIENT_SECRET` — GitHub App Client secret
   - `GITHUB_APP_SLUG` — optional; enables **Install GitHub App** and **Manage repos** links
   - `SESSION_SECRET` — at least 32 random bytes (e.g. `openssl rand -base64 32`)
4. **Install the GitHub App** on your data repository only (**Install App → Only select repositories**), then open your `*.workers.dev` URL and tap **Sign in with GitHub**.

---

## Data Repository Protocol

This is the canonical compatibility contract for Travel Hub. Any data repository conforming to the rules below is directly viewable in Travel Hub — **no manifest, config file, or build step is required**.

### 1. Transport & access

Travel Hub supports three ways to load trip files (repository contents are always strictly read-only):

1. **GitHub repository (remote sync):** a public or private repository on `github.com`, identified as `owner/repo` (only `https://api.github.com` is supported; other Git hosts are not queried). When signed in via the GitHub App, the browser attaches the short-lived user access token (`ghu_`, held in memory only) as `Authorization: Bearer <token>` and refreshes/retries once on HTTP `401`. For repo discovery and contents, only these `GET` endpoints are called:
   - `GET /user/installations?per_page=100&page={n}` and `GET /user/installations/{installation_id}/repositories?per_page=100&page={n}` (signed in only, paginated up to 10 pages via `Link: rel="next"`) — repository picker discovery.
   - `GET /repos/{owner}/{repo}/contents?ref={ref}` (no trailing slash; `Accept: application/vnd.github+json`) — trip discovery.
   - `GET /repos/{owner}/{repo}/branches?per_page=100` (`Accept: application/vnd.github+json`) — branch list (first 100 branches, unpaginated).
   - `GET /repos/{owner}/{repo}/contents/{prefix}plan.md?ref={ref}` (`Accept: application/vnd.github+json`) — reads `sha` and inline base64 `content` (so `plan.md` must be small enough for the Contents API to return `content` inline).
   - `GET /repos/{owner}/{repo}/contents/{trip-id}?ref={ref}` (or `/contents?ref={ref}` for repo-root layout; no trailing slash, avoiding GitHub's `302` redirect that drops `ref`; `Accept: application/vnd.github+json`) — lists sibling `*.md` files directly inside `{prefix}` and their `sha`s.
   - `GET /repos/{owner}/{repo}/contents/{prefix}{filename}?ref={ref}` (`Accept: application/vnd.github.raw+json`) — raw UTF-8 text of changed sibling `*.md` files (SHA-diffed, up to 4 concurrent downloads, `{filename}` passed through `encodeURIComponent`).
   - `GET /repos/{owner}/{repo}/contents/{prefix}attachments/{filename}?ref={ref}` (`Accept: application/vnd.github.raw+json`) — raw PDF bytes, up to 4 concurrent downloads, with `{filename}` passed through `encodeURIComponent`.
   - `{ref}` defaults to `main`. Any branch, tag, or commit SHA accepted by GitHub's `ref` parameter works (use **Other branch / ref…** for refs outside the first 100 branches).
   - **Optional comments (GitHub Issues, see [§8](#8-optional-comments-protocol-github-issues)):** `GET /repos/{owner}/{repo}/issues?labels=th-comment&state=all&per_page=100&page={n}` and `GET /repos/{owner}/{repo}/issues/{number}/comments?per_page=100&page={n}` (each paginated up to 10 pages via `Link: rel="next"`); and, only when the user explicitly posts, replies, or resolves/reopens, `POST /repos/{owner}/{repo}/issues`, `POST /repos/{owner}/{repo}/issues/{number}/labels` (single retry if `th-comment` was dropped on creation), `POST /repos/{owner}/{repo}/issues/{number}/comments`, and `PATCH /repos/{owner}/{repo}/issues/{number}` (`state` set to `open` or `closed`). HTTP `401`/`403` (missing Issues permission) and `410` (Issues disabled) degrade gracefully without blocking trip sync.
2. **Static HTTP directory (local / self-hosted):** `./plan.md` and `./attachments/<filename>.pdf` served from the same directory as `index.html` (sibling `*.md` discovery and GitHub Issues comments are not used in this mode; `/auth/config` returning `404` cleanly disables sign-in). Checked automatically on load when hosted on `localhost` / `127.0.0.1`, or whenever no `repo` is configured (HTML responses are ignored so SPA fallbacks are never treated as Markdown).
3. **Standalone local file:** a single `.md` file picked via **Open local .md** (PDF attachments are not loaded from disk).

### 2. Directory layout & trip discovery

Two layouts are supported:

```text
# Multi-trip repository (recommended)        # Single-trip repository (repo root)
owner/trips/                                  owner/my-trip/
├── README.md          (ignored)              ├── plan.md           (required)
├── .github/           (ignored)              ├── *.md              (optional Notes tabs)
└── <trip-id>/                                └── attachments/      (optional)
    ├── plan.md        (required)                 └── 01-Flight.pdf
    ├── *.md           (optional Notes tabs)
    ├── AGENTS.md      (ignored)
    ├── research/      (ignored subdir)
    └── attachments/   (optional)
        └── 01-Flight.pdf
```

- **Prefix & naming:** for multi-trip repos, `{prefix}` is `<trip-id>/` (leading/trailing `/` stripped). Because `<trip-id>` is inserted directly into the URL path without encoding, use URL-safe names (e.g. `lowercase-with-hyphens`). For single-trip repos, leave **Trip folder** blank (`{prefix}` is empty).
- **Discovery rule:** every root entry with `type === "dir"`, `!name.startsWith(".")`, and `name !== "attachments"` is treated as a trip (sorted lexicographically).
  - In a **multi-trip** repo, **every** non-dot top-level directory (except `attachments`) **must** contain a `plan.md`. Put shared non-trip files at the repo root or in dot-directories (e.g. `.github/`), not in folders like `docs/` or `scripts/`.
  - In a **single-trip** repo, do not create non-dot top-level directories other than `attachments/`.
- **Single-trip auto-select & rename recovery:** if **Trip folder** is blank and discovery returns exactly one directory, it is selected automatically. If `{prefix}plan.md` returns HTTP `404` and discovery returns exactly one directory (different from the configured one), Travel Hub switches to it and retries once.
- **Sibling `*.md` reference docs:** every entry directly inside `{prefix}` with `type === "file"`, `!name.startsWith(".")`, and a `.md` extension (case-insensitive) is synced and rendered as a pill tab inside **Notes** (sorted by filename via `localeCompare`), **except** `plan.md`, `AGENTS.md`, `README.md`, `LICENSE.md`, and `CONTRIBUTING.md` (matched case-insensitively). The first `# ` line (before the first `## `) sets the doc title (falling back to a prettified filename); the pill label takes the text before the first `（`, `(`, `|`, `｜`, `—`, or `–`, capped at 26 characters.
- **Ignored files & subdirectories:** dotfiles, non-`.md` files, the five reserved filenames above, and all subdirectories inside `<trip-id>/` other than `attachments/` (for example `research/` for scratch notes or drafts) are ignored by the viewer.

### 3. `plan.md` encoding & section routing

- **Encoding & line model:** UTF-8 text with `LF` or `CRLF` line endings. The parser is **line-based** — keep one logical bullet/item per line (wrapped continuation lines are not merged into the preceding bullet). HTML comments (`<!-- ... -->`) outside triple-backtick fenced code blocks are stripped before parsing (preserving line breaks); comments inside fenced code blocks are kept verbatim.
- **Headings:** must start at column 0 with `# `, `## `, `### `, or `#### ` (exact `#` count plus a single space). Headings and task lines inside triple-backtick fenced code blocks (up to 3 leading spaces) do not split sections or route to Checklist.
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

### 5. Checklist, Notes & sibling-doc grammar

- **Checklist:** task lines must match `/^\s*-\s+\[([ xX])\]\s+(.*)$/` (`-`, not `*`). Tasks are grouped into cards by `### ` subheadings (tasks before any `### ` use the `## ` title; avoid `#### ` inside Checklist sections). Non-task lines are not rendered. Status marks are display-only.
- **Notes & sibling `*.md` docs:** each `## ` heading starts a card (in sibling docs, non-empty content before the first `## ` forms an intro card titled with the doc's `# ` heading). Card bodies (and comment/reply bodies, in compact mode) support:
  - **Pipe tables:** a header line containing `|` followed by a separator row of `:?-` cells (at least 3 `-` per column; `:---`, `:---:`, `---:` set alignment), followed by body rows containing `|`. Escaped `\|` and pipes inside backticks are preserved; `<br>` adds a line break inside a cell. Wide tables scroll horizontally inside their card.
  - **Subheadings:** `## `–`### ` render as `<h4>`; `#### `–`###### ` render as `<h5>`.
  - **Lists:** unordered (`- ` / `* `) and ordered (`1. `) lists, nested by leading indentation (tabs count as 2 spaces).
  - **Blockquotes:** consecutive `>` lines render as `<blockquote>` (in the `plan.md` Overview card, leading `>` lines render as plain paragraphs).
  - **Horizontal rules:** lines of 3+ `-` or 3+ `*` render as `<hr>`.
  - **Fenced code blocks:** lines delimited by ```` ``` ```` render as escaped `<pre><code>` (HTML comments inside are preserved).
  - **Paragraphs:** any other non-empty line renders as `<p>` (one line per paragraph; wrapped lines are not merged).

### 6. Inline syntax

Applied to route, pass, timeline, checklist, notes, sibling-doc, and comment text (`\#` is unescaped to `#`; HTML comments are stripped; raw HTML is escaped except `<br>` / `<br/>` outside backticks):

- `` `token` `` → tap/click-to-copy chip (emails over 24 characters may wrap before `@`). Inside a link label (e.g. ``[`plan.md`](./plan.md)``), backticks render as non-copyable inline code so clicking follows the link.
- `[label](href)` → link (`target="_blank" rel="noopener"` for external links). `href` may contain one level of balanced parentheses and no whitespace; `label` supports `` `code` ``, `**bold**`, `*italic*`, and `★`.
  - **Scheme allowlist:** only `http:`, `https:`, `mailto:`, `tel:`, `./` (not `.//`), and `#` are permitted. Any other scheme (such as `javascript:` or `data:`) is stripped and rendered as plain formatted label text.
  - `tel:...` → phone pill.
  - `*.pdf` (case-insensitive) → PDF pill (only `./attachments/<filename>.pdf` is pre-fetched and cached offline; see below).
  - **In-app doc links:** links to `./<file>.md` or `https://github.com/{owner}/{repo}/blob/{ref}/{prefix}<file>.md` (query/fragment ignored for matching) open directly inside Travel Hub when `<file>.md` is `plan.md` (switches to **Itinerary**) or a synced sibling `*.md` doc (opens its tab in **Notes**). Use full `https://` URLs for ignored files such as `AGENTS.md` or files inside subdirectories like `research/` (and note full GitHub `blob` URLs also work when viewing the Markdown outside Travel Hub).
- `<br>` / `<br/>` → line break (outside backticks and links).
- `**bold**`, `*italic*` (bounded by start/whitespace/`(` and end/whitespace/punctuation), and `★` (accented star).
- Full-width parentheticals `（...）` of 24+ plain-text characters (without nested `（`/`）`) are softened as secondary text in pass rows, timeline items, and checklist items.

### 7. PDF attachments

- Place PDFs **flat** inside `{prefix}attachments/<filename>.pdf` (no subdirectories).
- Reference them in `plan.md` or any synced sibling `*.md` file matching `/\.\/attachments\/([^)\s]+\.pdf)/g`:
  - **Must** begin with `./attachments/` (not `attachments/` or `../`).
  - **Must** end with lowercase `.pdf`.
  - **Must not** contain whitespace, `)`, or `/`.
- Unreferenced files in `attachments/` are ignored by Travel Hub (data repos may enforce stricter policies such as 1:1 matching or CI validation on their own).
- **Prefer immutable filenames:** cached PDFs are keyed by `pdf:<trip-id>:<filename>` (`pdf:default:<filename>` for repo-root layout), shared across branches. Auto-sync and branch switching skip filenames already in IndexedDB; replacing a PDF under the same filename requires users to tap **Pull** manually.

### 8. Optional comments protocol (GitHub Issues)

Inline comments are stored as standard GitHub Issues on the data repository — no extra files or commits are added to Git, and any human or AI agent with GitHub Issues access can read and reply to them.

- **Labels & filtering:** Travel Hub queries `labels=th-comment&state=all` and ignores pull requests (`issue.pull_request`). When creating a thread, it sends `["th-comment"]` plus `"trip:<trip-id>"` when `<trip-id>` is non-empty and `trip:<trip-id>` is at most 50 characters. Threads are matched to the active trip by `meta.trip` (falling back to the first `trip:` label, or `""` for a repo-root trip).
  - *Push-access note:* GitHub silently drops labels on `POST /issues` for users without push access to the repository. Travel Hub retries `POST /issues/{number}/labels` once if `th-comment` is missing from the response, and shows a warning toast if it is still absent. Pre-creating `th-comment` (and `trip:<trip-id>`) in the repo is optional and keeps label colors tidy.
- **State:** `open` = open thread (highlighted inline); `closed` = resolved thread (shown under **Resolved**, highlight removed).
- **Issue body format:**

  ```markdown
  <!-- th-comment {"v":1,"trip":"my-trip","file":"plan.md","section":"1/15","sectionTitle":"1/15 Fri · Arrival","quote":"exact quoted snippet","author":"Alex","ref":"main"} -->
  > exact quoted snippet
  >
  > — *`plan.md` · `1/15 Fri · Arrival`*
  <!-- /th-quote -->

  Comment text in Markdown.
  ```

  - Any `-->` inside the JSON metadata is escaped as `--\u003e`. Keep the `<!-- th-comment ... -->` header and `<!-- /th-quote -->` line intact when editing an issue externally.
  - Travel Hub reads everything after the first standalone `<!-- /th-quote -->` line as the comment body (so user comments starting with `>` are preserved), or after stripping the `<!-- th-comment ... -->` tag if no closing marker is present.
  - **`file`:** `"plan.md"` or a sibling doc filename (e.g. `"guide.md"`).
  - **`section` keys:**

    | Target | `file` | `section` |
    |---|---|---|
    | Itinerary day card | `plan.md` | Parsed short date before padding (e.g. `1/15`, `1/13–15`, `Jan 15`, `Day 1`; `YYYY-MM-DD` → `M/D`; `.` → `/`), or 0-based card index if undated |
    | Checklist group | `plan.md` | `checklist:<h3 title>` (or `## ` title if before any `### `) |
    | Notes overview card | `plan.md` | `notes:overview` |
    | Notes section card | `plan.md` | `notes:<h2 title>` |
    | Sibling doc intro | `<file>.md` | `intro` |
    | Sibling doc section | `<file>.md` | `<h2 title>` |
    | General trip comment | `plan.md` | `""` |

  - **`quote`:** whitespace-normalized plain text (up to 280 characters), or `""` for a section-level / general comment.
  - **`author`:** legacy optional display name override. Travel Hub now leaves this empty and attributes comments to the signed-in user's real `issue.user.login`, while still displaying `meta.author` when present on older or externally authored issues.
  - **`ref`:** informational branch/ref active when the comment was posted.
- **Replies (issue comments):** Travel Hub posts plain Markdown directly (attributed to `comment.user.login`). For backwards compatibility, an optional leading header line is still honored when reading replies:

  ```markdown
  <!-- th-reply {"author":"Alex"} -->
  Reply text in Markdown.
  ```

- **Anchoring & drift behavior:** for each open thread with a non-empty `quote`, Travel Hub searches whitespace-normalized rendered text (excluding timeline time labels, pass badges, and checklist marks) in the exact `(file, section)` card first. If not found and the normalized quote is at least 12 characters, it searches other currently rendered cards of the same `file` (so quotes moved between days stay anchored). Otherwise, if the original section card is rendered (and no search query is active), the thread appears in a **Text changed** bar at the top of that card and carries an **Outdated** / **Outdated quote** badge in the drawer.
- **Caching & refresh:** issues and open-thread replies are cached in IndexedDB (`cmts:<repo>`, `cmt_rep:<repo>:<number>`) for offline reading, and per-thread seen timestamps live in `localStorage` (`th_cmt_seen_v1:<repo>`). Comments refresh on pull, on **Save & Refresh Lists**, when opening the drawer or returning to the app (`visibilitychange`, 15 s cooldown), and via the drawer's refresh button. Posting, replying, and resolving require being online.

### 9. Unsupported constructs & caveats

- **Not rendered:** images (`![]()`), raw HTML tags other than `<br>` (and stripped `<!-- ... -->` comments), and pipe tables or fenced code blocks inside **Itinerary** or **Checklist** sections (those belong in Notes or sibling `*.md` files).
- **Per-trip cache (not per-branch):** switching branches overwrites the cached `plan.md` and sibling `*.md` docs for that trip and reuses same-named cached PDFs until a manual **Pull**.
- **Comments are repo-wide, not per-branch:** GitHub Issues are shared across branches (the `ref` field is informational only). Standalone **Export Offline .html** bundles `plan.md`, sibling `*.md` docs, and PDFs, not GitHub Issues comments.
- **Trust boundary:** inline text is HTML-escaped and Markdown link `href` schemes are allowlisted (`http:`, `https:`, `mailto:`, `tel:`, `./`, `#`), though you should still only sync repositories you trust.
- **Optional repo policies:** rules such as strict 1:1 PDF matching, document-provenance requirements, agent comment etiquette, or validation workflows are *outside* this protocol and left to each data repository.

---

## Sync, auth, caching & privacy

- **Auth model (stateless encrypted-cookie hybrid):** `worker/index.js` exposes only `GET /auth/config`, `GET /auth/login` (random `state` + PKCE `S256`), `GET /auth/callback` (constant-time `state` check; direct `setup_action=install` redirects without `state` bounce to `/auth/login` to prevent login CSRF), `POST /auth/token`, and `POST /auth/logout` (both `POST` routes enforce same-origin `Origin` and `Sec-Fetch-Site`).
  - The session (`ghu_`, expiry, rotating `ghr_`, and basic GitHub profile) is sealed with AES-256-GCM (HKDF-SHA256 keys derived from `SESSION_SECRET`, distinct purpose/AAD for OAuth state vs. session) inside an `HttpOnly; Secure; SameSite=Lax; Path=/auth` cookie (`__Secure-th_session` on HTTPS; `th_session` without `Secure` on `http://localhost` / `127.0.0.1` only). Static asset requests never carry the cookie.
  - `ghr_` never touches JavaScript. `ghu_` is kept strictly in memory (never in `localStorage`, `sessionStorage`, or IndexedDB). Token refresh is serialized across tabs via `navigator.locks` and guarded against duplicate rotation when another tab already refreshed.
  - Transient upstream errors (`5xx`, `429`, network failures) keep the session cookie and cached offline data intact. **Sign out** clears the cookie, best-effort revokes this device's access token via `DELETE /applications/{client_id}/token` (leaving other devices signed in; revoke all devices anytime in GitHub **Settings → Applications → Authorized GitHub Apps**), and lets you either clear all cached offline trip data/PDFs or keep the cache.
  - All `/auth/*` responses carry `Cache-Control: no-store` and strict security headers; static assets get CSP and security headers from `public/_headers`.
- **Auto-sync:** when signed in with a `repo` selected and online, the app pulls silently on load, when coming back online, and when returning to the tab/app (`visibilitychange`, 60 s cooldown; if within 60 s, comments alone refresh after a 15 s cooldown). Opening **Sync** refreshes installed repos (once per load), the branch list (15 s cooldown), and Issues access if unknown.
- **Sibling doc & PDF refresh:** silent auto-sync, picking a branch, and **Switch to main** re-fetch only sibling `*.md` docs whose `sha` changed and PDFs missing from IndexedDB. Manual **Pull** force-refreshes sibling docs, all referenced PDFs, and open-thread replies, and refreshes the branch list.
- **Local storage:** `plan.md`, SHA, sync metadata, theme, comment read-state timestamps, non-secret GitHub repo/trip/branch config (`th_gh_cfg_v1`), and non-secret last-signed-in profile (`th_auth_user_v1`, for offline display) are stored in `localStorage`. `plan.md`, sibling `*.md` docs, PDF blobs, cached comment threads/replies, and a backup mirror of the non-secret config (`cfg:gh`) are stored in IndexedDB (`travel_hub_vault_v1`), and the app requests `navigator.storage.persist()`. Trip data only travels between `api.github.com` and your browser.
- **Service worker (`public/sw.js`):** precaches `CORE_ASSETS` and uses network-first (`cache: 'no-cache'`) with offline cache fallback for same-origin `GET` requests. It bypasses `/auth/*`, `/api/*`, and cross-origin requests, and never caches redirected responses or `/?auth=` / `/?auth_error=` callback URLs.

## Repository layout

```text
travel-hub/
├── public/                    # Static assets served by Cloudflare Workers
│   ├── index.html             # Complete app (HTML, CSS, vanilla JS)
│   ├── sw.js                  # Service worker (precache + network-first fallback)
│   ├── _headers               # Security headers & CSP for static assets
│   ├── manifest.webmanifest   # PWA manifest
│   ├── icon.svg               # Vector icon
│   ├── icon-192.png           # PWA icon (192×192)
│   ├── icon-512.png           # PWA icon (512×512)
│   └── apple-touch-icon.png   # iOS home-screen icon (180×180)
├── worker/
│   └── index.js               # Stateless GitHub App OAuth 2.0 + PKCE Worker
├── test/
│   └── auth.test.js           # Node built-in unit tests for worker/index.js
├── wrangler.jsonc             # Cloudflare Workers + Static Assets config
├── package.json               # Scripts (zero runtime dependencies; Node >= 22)
├── .dev.vars.example          # Template for local wrangler dev secrets
├── TEMPLATE.md                # Starter plan.md template
└── README.md                  # Docs & Data Repository Protocol
```

## Local development & checks

Run syntax checks and the Worker auth test suite (Node 22+, no `npm install` needed):

```bash
npm run check
npm test
```

Run the full Worker + static assets locally (copy `.dev.vars.example` to `.dev.vars` and add `http://localhost:8787/auth/callback` as a callback URL on a dev GitHub App):

```bash
npm install
npm run dev
```

Or serve `public/` alone in static-only mode (no GitHub sign-in):

```bash
python3 -m http.server 8000 -d public
```

## Contributing

**Contributions from humans, AI agents, and human–agent teams are all welcome** — issues, bug fixes, UI/accessibility improvements, parser fixes, and new features alike. Open an issue or pull request against `main`.

A few guidelines to keep changes easy to merge:

- **Zero personal data or secrets:** never include real trip data, names, emails, confirmation codes, tokens, client secrets, or private repository references in code, examples, or PRs.
- **Stay minimal and self-contained:** keep the zero-build, zero-runtime-dependency, vanilla HTML/CSS/JS + pure Web API Worker architecture and the offline-first, read-only-contents design.
- **Stay tool-agnostic:** do not add harness- or vendor-specific instruction or config files.
- **Keep the protocol compatible and current:** avoid breaking repositories that follow the [Data Repository Protocol](#data-repository-protocol), and update that section (plus `TEMPLATE.md` if relevant) whenever changing parsing, layout, or sync behavior.
- **Bump `CACHE_NAME` in `public/sw.js`** (e.g. `travel-hub-v16` → `travel-hub-v17`) whenever modifying `public/sw.js` or any file listed in `CORE_ASSETS`.
- **Verify and state what you tested:** run the syntax checks above, check light and dark themes and narrow mobile widths (`320`–`412 px`) plus `768 px+` for zero JS errors and no horizontal overflow, and note in the PR what you verified (and anything you could not).
