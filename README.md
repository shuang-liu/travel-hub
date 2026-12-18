# Travel Hub

An offline-first PWA viewer for Git-native trip repositories following [`trip-spec`](https://github.com/shuang-liu/trip-spec) (`schema: 1`). It caches referenced PDF attachments locally in the browser and supports optional line-level comment threads backed by plain GitHub Issues. Trip files remain strictly read-only in the app.

This repository holds:

- **The public UI shell** (`public/`) — vanilla HTML/CSS/JS, no build step, no analytics, no CDNs, and one vendored, zero-dependency YAML 1.2 parser (`public/vendor/yaml.min.js`, `yaml` v2.9.1, ISC, inlined automatically into standalone offline HTML exports).
- **A tiny, stateless GitHub App OAuth Worker** (`worker/index.js`) for Cloudflare Workers. Trip files and PDFs never pass through the Worker; the browser fetches them directly from `api.github.com`.

The file-format specification, JSON Schemas, reference validator (`trip-validate`), GitHub Action, comment convention, and starter example live separately in [`shuang-liu/trip-spec`](https://github.com/shuang-liu/trip-spec) so trip repositories and other clients never depend on this UI.

## Features

- **Zero prose scraping:** all structure comes from explicit, language-independent YAML keys (`schema: 1`) plus standard Markdown for prose. Write trip content in any language — no magic heading names, bold-label regexes, emoji scanning, or overloaded backticks.
- **Itinerary:** collapsible day and date-range cards (weekdays computed from ISO dates), multi-leg filter pills and dividers, typed booking/pass cards (with per-traveler passenger rows, automatic `Night k/n` compact continuation cards with expandable **Details**, `Pick-up`/`Drop-off` roles, `To book`/`Pending`/`Backup`/`Cancelled` tags, and post-booking `updates`), `🧺 Laundry` / `🧺 Tight` badges from `laundry.status`, and a timeline with 24-hour times, ranges, `approx`, `optional`, `highlight`, custom labels, and inline booking strips.
- **Checklist & derived views:** read-only GFM task lists from `checklist.md` (preserving sub-bullets and interleaved Markdown), plus **To book** (`status: unbooked`) and **Cancellation deadlines** (`cancel_by`, with `backup_for` holds highlighted) derived directly from `bookings.yaml`.
- **Notes:** one pill tab per `notes/*.md` file (ordered and labeled via optional YAML frontmatter: `title`, `short_title`, `order`), supporting pipe tables, subheadings, nested lists, blockquotes, horizontal rules, and fenced code blocks. Relative links to `notes/*.md`, `days/*.yaml`, `checklist.md`, `trip.yaml`, and `attachments/*.pdf` resolve in-app.
- **Typed copyable chips & PDFs:** only explicit `codes`, `contact.email`, and unlinked `location.address` fields render as tap/click-to-copy chips (Markdown backticks stay plain inline code). Referenced `attachments/*.pdf` files are cached in IndexedDB and refreshed automatically whenever their Git blob SHA changes.
- **Optional line-level comments (GitHub Issues):** select any text (including a single CJK character) or hover a line on desktop to anchor a comment to an exact `(commit SHA, file, line)` GitHub permalink — including individual lines inside YAML `|` block scalars and individual fields inside `bookings.yaml`. Threads are plain `trip:<trip-id>` issues (no custom label or hidden HTML metadata) and forward-map onto the active commit via Git diffs. Supports posting, replying, and **Resolve** / **Reopen** in-app, plus **Copy** / **Copy open** Markdown export and `↗` links to GitHub for everything else.
- **Offline & local preview:** atomic commit-SHA sync with incremental blob-SHA fetching via `git/trees`, branch/tag/SHA preview with a **Switch to main** banner, **Open local folder** (reads trip files and PDFs straight from disk), and **Export Offline .html** (single self-contained file with `yaml.min.js`, trip files, and cached PDFs, and no credentials).
- **Search & themes:** live case-insensitive search across days (including referenced bookings/codes), checklist, derived lists, and notes (press `/` to focus); **Light** (warm paper), **Auto**, and **Dark** themes.

## Quick start

1. **Create a data repo** following [`trip-spec` `SPEC.md`](https://github.com/shuang-liu/trip-spec/blob/v0.1.0/SPEC.md) (copy [`examples/kansai/`](https://github.com/shuang-liu/trip-spec/tree/v0.1.0/examples/kansai) to get started) and validate it with `trip-validate`:
   ```bash
   python3 -m pip install "git+https://github.com/shuang-liu/trip-spec@v0.1.0"
   trip-validate path/to/your-trip
   ```
2. **Open your Travel Hub deployment** (see [Self-hosting](#self-hosting-cloudflare-workers--github-app)).
   - **iPhone / iPad:** tap **Share → Add to Home Screen** *first*, then launch the installed app before signing in — Safari tabs and installed PWAs do not share cookies or storage.
3. **Sign in with GitHub** in **Sync**. Travel Hub uses a GitHub App with **`Contents: Read-only`**, **`Issues: Read and write`**, and **`Metadata: Read-only`**, scoped only to the repositories where you install it. Public repos also work without signing in for manual **Pull** and reading comments.

**Without GitHub:** tap **Open local folder** in **Sync** and choose a directory containing `trip.yaml`, or run the read-only local preview server (`npm run preview -- path/to/your-trip`).

## Self-hosting (Cloudflare Workers + GitHub App)

Cloudflare Workers Free serves `public/` via Static Assets and routes `/auth/*` to `worker/index.js` on the same origin (no custom domain or database required).

1. **Deploy the Worker first** (to get your `https://travel-hub.<subdomain>.workers.dev` URL):
   - In the Cloudflare dashboard, go to **Workers & Pages → Create application → GitHub**, select your fork, leave the build command blank, keep the deploy command `npx wrangler deploy`, and select **Save and Deploy**.
2. **Register a GitHub App** (**GitHub → Settings → Developer settings → GitHub Apps → New GitHub App**):
   - **Homepage URL:** `https://travel-hub.<subdomain>.workers.dev`
   - **Redirect URI:** `https://travel-hub.<subdomain>.workers.dev/auth/callback` (wildcard OFF)
   - **Expire user authorization tokens:** checked (8-hour `ghu_` + 6-month rotating `ghr_`)
   - **Request user authorization (OAuth) during installation:** checked
   - **Webhook → Active:** unchecked
   - **Repository permissions:** `Contents: Read-only`, `Issues: Read and write` (`Metadata: Read-only` is automatic)
   - **Where can this GitHub App be installed?:** `Only on this account` (switchable to `Any account` later)
   - Note the **Client ID** and **app slug**, then create a client secret under **Credentials → Client secrets**. *(No private key is needed to install.)*
3. **Add Worker secrets** (**Settings → Runtime variables and secrets → Add variable**, check **Secret** on each, then deploy):
   - `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET` (at least 32 random bytes, e.g. `openssl rand -base64 32`), and optional `GITHUB_APP_SLUG` (enables **Install GitHub App** / **Manage repos** links).
4. **Install the GitHub App** on your data repository only (**Only select repositories**), then open your deployment and tap **Sign in with GitHub**.

## Specification, GitHub sync & comments

Travel Hub implements [`trip-spec` (`schema: 1`)](https://github.com/shuang-liu/trip-spec/blob/v0.1.0/SPEC.md) for trip files and its optional [`COMMENTS.md`](https://github.com/shuang-liu/trip-spec/blob/v0.1.0/COMMENTS.md) convention for GitHub Issues comments. See that repository for the canonical JSON Schemas, field tables, YAML rules, and `trip-validate` CLI / GitHub Action.

### GitHub API transport

- `GET /user/installations` & `/user/installations/{id}/repositories` (signed in only) — repo picker discovery.
- `GET /repos/{owner}/{repo}/commits/{ref}` (`Accept: application/vnd.github.sha`) — resolves the branch/tag/SHA to an exact 40-char `commit_sha`. Silent auto-pulls skip tree and file fetches when `commit_sha` is unchanged.
- `GET /repos/{owner}/{repo}/git/trees/{commit_sha}?recursive=1` — discovers trips by `trip.yaml` and lists every protocol file and attachment blob SHA in one call (with a non-recursive/subtree fallback if `truncated` is `true`).
- `GET /repos/{owner}/{repo}/contents/{path}?ref={commit_sha}` (`Accept: application/vnd.github.raw+json`) — fetches only files and referenced PDFs whose blob SHA changed (up to 6 concurrent text files, 4 concurrent PDFs; manual **Pull** force-refreshes all).
- `GET /repos/{owner}/{repo}/branches?per_page=100` — branch picker (plus **Other branch / ref…**).
- `GET /repos/{owner}/{repo}/compare/{base_sha}...{commit_sha}?per_page=1` — maps comment line anchors forward (falls back to fetching the base file and running a local Myers line diff when diverged, behind, truncated at 300 files, or missing `patch`).
- **Comments (optional):** `GET`/`POST` `/issues` (filtered by `labels=trip:<trip-id>&state=all` for multi-trip repos, or `state=all` excluding `trip:*` for repo-root trips; PRs ignored), `POST /issues/{n}/labels` (single retry if dropped), `GET`/`POST /issues/{n}/comments`, and `PATCH /issues/{n}` (`open`/`closed`). `401`/`403`/`410` degrade gracefully without blocking trip sync.

### Comment behavior in Travel Hub

Travel Hub follows [`COMMENTS.md`](https://github.com/shuang-liu/trip-spec/blob/v0.1.0/COMMENTS.md) (plain `trip:<trip-id>` issues with leading `(commit SHA, path, line)` GitHub permalinks and optional human-only `> quote` excerpts truncated to 280 characters; never pinned by string matching). Issues without a leading same-repo permalink appear under **General**, and permalinks to non-spec files (such as `AGENTS.md` or `research/*.md`) stay clickable in the drawer without pinning inline. Only open threads are diff-mapped automatically; resolved threads are mapped lazily when opened.

## Auth, caching & privacy

- **Stateless encrypted cookies:** `worker/index.js` exposes only `/auth/config`, `/auth/login` (PKCE `S256`), `/auth/callback`, `/auth/token`, and `/auth/logout` (`POST` routes check same-origin `Origin` and `Sec-Fetch-Site`). Sessions are sealed with AES-256-GCM (HKDF-SHA256) in an `HttpOnly; Secure; SameSite=Lax; Path=/auth` cookie (`__Secure-th_session` on HTTPS). `ghr_` never reaches JavaScript; `ghu_` lives strictly in memory (refresh serialized via `navigator.locks`).
- **Local storage & IndexedDB:** trip snapshots (`trip_v1:<ns>`), PDF blobs (`pdf:<ns>:<path>`), comments (`cmts_v2:...`), diff maps (`cmt_diffs_v1:...`), replies (`cmt_rep:...`), and a non-secret config backup (`cfg:gh`) live in IndexedDB (`travel_hub_vault_v1`). Theme, non-secret config, commit SHA, sync metadata, comment read timestamps, and last-signed-in profile live in `localStorage`. **Sign out** lets you wipe or keep cached offline data.
- **Service worker (`public/sw.js`):** precaches `CORE_ASSETS` (including `./vendor/yaml.min.js`) and uses network-first (`cache: 'no-cache'`) with offline fallback, bypassing `/auth/*`, `/api/*`, redirected responses, and `/?auth=` / `/?auth_error=`.

## Repository layout

```text
travel-hub/
├── public/
│   ├── index.html             # App UI (HTML, CSS, vanilla JS)
│   ├── vendor/yaml.min.js     # Vendored yaml v2.9.1 parser bundle (ISC)
│   ├── sw.js                  # Service worker
│   ├── _headers               # Security headers & CSP
│   ├── manifest.webmanifest   # PWA manifest
│   └── icon*.{svg,png}, apple-touch-icon.png
├── worker/index.js            # Stateless GitHub App OAuth 2.0 + PKCE Worker
├── tools/preview.mjs          # Read-only local preview server for any trip folder
├── test/
│   ├── auth.test.js           # Worker auth tests
│   ├── comments.test.js       # Permalink & diff line-mapping tests
│   ├── parser.test.js         # Protocol parser & line-number tests
│   └── preview.test.js        # Local preview server tests
├── .github/workflows/ci.yml   # Syntax checks & tests (incl. trip-spec examples)
├── wrangler.jsonc
├── package.json
└── .dev.vars.example
```

## Local development & checks

```bash
npm run check
npm test
# Optional: also parse all example trips from a local trip-spec checkout
TRIP_SPEC_DIR=../trip-spec npm test
```

GitHub Actions (`.github/workflows/ci.yml`) runs `npm run check` and `npm test` against `shuang-liu/trip-spec@v0.1.0` on every pull request and push to `main`.

Preview any local trip folder (live uncommitted edits to both `public/` and the trip directory, loopback-only, read-only, `Cache-Control: no-store`, production `_headers` CSP, no-op service worker, auth/comments disabled):

```bash
npm run preview -- ../trip-spec/examples/kansai
# Use a separate --port to preview another trip with isolated browser storage
npm run preview -- path/to/another-trip --port 8788
```

*(Avoid clicking **Open local folder** inside a preview tab — it writes to IndexedDB and shadows live disk reloads on that port. Opened PDFs are also cached in IndexedDB per port.)*

Run the Worker + static assets locally (copy `.dev.vars.example` to `.dev.vars` and add `http://localhost:8787/auth/callback` to a dev GitHub App):

```bash
npm install
npm run dev
```

## Contributing

**Contributions from humans, AI agents, and human–agent teams are all welcome.** Open an issue or pull request against `main`.

- **Zero personal data or secrets:** never commit real trip data, names, emails, confirmation codes, tokens, or private repo references.
- **Stay minimal and tool-agnostic:** keep the zero-build vanilla HTML/CSS/JS + pure Web API Worker design, avoid prose-scraping hacks, and do not add harness- or vendor-specific instruction files.
- **Propose format changes upstream** in [`shuang-liu/trip-spec`](https://github.com/shuang-liu/trip-spec), and bump `CACHE_NAME` in `public/sw.js` whenever modifying `public/sw.js` or any file in `CORE_ASSETS`.
- **Verify and report what you tested:** run the checks above and verify light/dark themes and mobile (`320`–`412 px`) + desktop widths for zero JS errors and no horizontal overflow.
