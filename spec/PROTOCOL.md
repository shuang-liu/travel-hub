# Trip Repository Protocol (`schema: 1`)

A minimal, viewer-agnostic, Git-native format for collaborative travel planning by humans and AI agents.

## Design principles

- **No invented syntax.** Only YAML 1.2 (Core Schema) for structured data and standard Markdown (GFM subset) for prose.
- **No prose scraping.** Clients never infer meaning from localized heading words, bold bullet labels, emojis, punctuation, or filenames. All semantics live in explicit, language-independent keys; prose can be written in any language.
- **Single source of truth.** Every booking (confirmed, pending, unbooked, or cancelled) is defined once in `bookings.yaml` and referenced by `id` from day files. Clients derive *to-book* lists and *cancellation deadlines* directly from `bookings.yaml`.
- **YAML 1.1 / 1.2 parity.** Ambiguous plain scalars must be quoted so every valid file parses identically in both YAML 1.2 parsers and YAML 1.1 parsers (such as PyYAML's `safe_load`).
- **Strict validation, graceful clients.** Validators reject unknown keys (catching typos) except `x_*` extension keys. Viewers ignore unknown keys for forward compatibility.
- **Transport- and auth-agnostic.** This spec defines only files on disk (or in a Git tree). Authentication, hosting, and optional comment storage belong to the client/host.

## 1. Directory layout & discovery

A trip lives either in a top-level subdirectory `<trip-id>/` (multi-trip repo, recommended; use URL-safe names like `lowercase-with-hyphens`) or at the repository root (single-trip repo).

```text
<trip-id>/
├── trip.yaml            # required — marks this folder as a trip
├── bookings.yaml        # optional — all bookings & travel documents
├── days/                # optional — one *.yaml file per day or date-range card
│   ├── 2027-04-10.yaml
│   └── 2027-04-11.yaml
├── checklist.md         # optional — manual non-booking GFM task lists
├── notes/               # optional — reader-facing *.md reference docs
│   └── overview.md
└── attachments/         # optional — referenced files (e.g. confirmation PDFs)
```

- **Discovery:** a non-dot top-level directory (other than `attachments`) is a trip if and only if it contains a `trip.yaml` file directly inside it. A `trip.yaml` at the repo root marks a root trip.
- **Direct children only:** only non-dot `*.yaml` files directly inside `days/` and non-dot `*.md` files directly inside `notes/` are part of the trip. Use `.yaml`, not `.yml`.
- **Everything else is ignored:** files such as `AGENTS.md`, `README.md`, `LICENSE.md`, dotfiles, and subdirectories such as `research/` are outside the protocol and ignored by viewers without any filename blacklist.

## 2. YAML rules

All `.yaml` files (and YAML frontmatter in `notes/*.md`) must be UTF-8 (LF or CRLF) and follow **YAML 1.2 Core Schema** with these restrictions:

1. **Single document** per file (no `---` multi-document streams).
2. **Forbidden features:** anchors (`&`), aliases (`*`), merge keys (`<<`), explicit tags (`!`), complex/non-string mapping keys, and duplicate keys within a mapping.
3. **YAML 1.1 / 1.2 quoting parity:** quote (or write as a `|` block scalar) any string that either YAML 1.1 or YAML 1.2 would coerce to a non-string, including:
   - Dates and datetimes (`"2027-04-10"`, `"2027-04-10T14:30"`)
   - Times (`"07:45"`, `"14:30"` — always quote `HH:MM`, even with a leading zero)
   - YAML 1.1 booleans/nulls (`"yes"`, `"no"`, `"on"`, `"off"`, `"true"`, `"false"`, `"null"`, `"~"`, in any case)
   - Numeric-looking strings and codes (`"10042"`, `"0429"`, `"0123"`, `"0012345678901"`)
   - Strings starting with YAML indicators such as `#`, `[`, `{`, `*`, `&`, `!`, or containing `: `
4. **Numbers and booleans:** use plain finite decimal numbers (no leading zeros like `0123`, no `0x`/`0o`/`0b`, no underscores, no `.inf`/`.nan`) and lowercase `true` / `false`.
5. **Prefer `|` literal block scalars for Markdown prose** (`notes: |`). This avoids quoting `[links](...)`, `:`, and `#`, and keeps every line mapped 1:1 to its exact source line number for diffs and line-level comments.
6. **Extensions:** any mapping may contain custom keys prefixed with `x_` (e.g. `x_budget_group`).

Common scalar formats:
- **Slug (`id`):** `^[a-z0-9][a-z0-9_-]*$`
- **Date:** `"YYYY-MM-DD"` (valid calendar date)
- **Date or local datetime:** `"YYYY-MM-DD"` or `"YYYY-MM-DDTHH:MM"` (24-hour local wall-clock time, `00:00`–`23:59`)
- **Time:** `"HH:MM"` (24-hour, zero-padded, `00:00`–`23:59`)
- **Timezone:** IANA timezone name (e.g. `"Asia/Tokyo"`, `"America/Los_Angeles"`)
- **Currency:** 3 uppercase ASCII letters (ISO 4217, e.g. `"USD"`, `"JPY"`, `"NZD"`)

Machine-readable JSON Schemas (Draft 2020-12) live in [`schema/`](./schema/).

## 3. `trip.yaml` (required)

| Field | Type | Req | Notes |
|---|---|---|---|
| `schema` | integer | yes | Must be `1`. |
| `title` | string | yes | Full trip title. |
| `short_title` | string | no | Compact label for headers/nav (falls back to `title`). |
| `start` | date | no | Trip start date. |
| `end` | date | no | Trip end date (`>= start` when both set). |
| `timezone` | string | no | Default IANA timezone for the trip. |
| `travelers` | list | no | `{ id, name, short_name? }` — `id` unique slug; `short_name` falls back to `name`. |
| `legs` | list | no | Ordered `{ id, title, short_title? }` — `id` unique slug; `short_title` falls back to `title`. |

## 4. `bookings.yaml` (optional)

Top-level mapping with a single key `bookings` (list of booking objects; may be empty `[]`).

| Field | Type | Req | Notes |
|---|---|---|---|
| `id` | slug | yes | Unique across `bookings.yaml`. |
| `type` | enum | yes | `flight`, `train`, `transit`, `ferry`, `car`, `transfer`, `stay`, `activity`, `dining`, `pass`, `document`, `other`. |
| `status` | enum | no | `confirmed` (default), `pending`, `unbooked`, `cancelled`. |
| `title` | string | yes | Display title. |
| `short_title` | string | no | Compact title for collapsed summaries (falls back to `title`). |
| `subtitle` | string | no | Short secondary line (e.g. route, room type, vehicle class). |
| `url` | string | no | `http:` or `https:` URL. |
| `start` | date/datetime | no | Start / check-in / departure (local time). |
| `end` | date/datetime | no | End / check-out / arrival (local time). Must be `>= start` unless `end_timezone` differs from `timezone` (e.g. eastbound flights crossing the date line), in which case UTC instants are compared when both have times. |
| `timezone` | string | no | IANA timezone for `start` (and `cancel_by`). |
| `end_timezone` | string | no | IANA timezone for `end` when different from `timezone`. |
| `travelers` | list of slug | no | Subset of `trip.yaml` `travelers[].id`. Omit when it applies to everyone. |
| `backup_for` | slug | no | Another booking's `id` that this booking serves as a backup/hold for (cannot reference itself). |
| `codes` | list | no | `{ label?, value }` — explicitly copyable tokens (PNR, order ID, PIN, door code, Wi-Fi, etc.). Both strings. |
| `location` | object | no | `{ name?, address?, lat?, lng?, url? }`. `lat` (`-90..90`) and `lng` (`-180..180`) must be provided together. |
| `contact` | object | no | `{ name?, phone?, email? }`. |
| `cost` | object | no | `{ amount?, currency?, status?, note? }`. `amount >= 0`; `currency` required when `amount` is set; `status` is `paid`, `due`, `estimated`, or `free`. |
| `cancel_by` | date/datetime | no | Cancellation deadline (drives derived deadline views). |
| `cancel_note` | string | no | Short policy note (e.g. `"Free cancellation"`, `"10% fee"`). |
| `book_opens` | date/datetime | no | When booking opens (useful for `status: unbooked`). |
| `book_by` | date/datetime | no | Target date/time to finish booking. |
| `laundry` | object | no | `{ status, note? }` where `status` is `available`, `tight`, or `none`. |
| `passengers` | list | no | Per-traveler breakdown: `{ traveler?, label?, codes?, attachments?, notes? }`. At least one of `traveler` (valid traveler ID) or `label` is required. |
| `attachments` | list | no | `{ path, label? }` where `path` is relative to the **trip root** and starts with `attachments/` (no `..`, no leading `/`, no `\`). |
| `updates` | list | no | `{ date, note }` — post-booking changes not reflected in original archived PDFs (e.g. seats picked online, flight number added, later receipt). |
| `notes` | string | no | Markdown prose (prefer `\|` block scalar). |

## 5. `days/<slug>.yaml` (optional)

One file per day or multi-day card (for example `2027-04-10.yaml`, or `2027-04-10--2027-04-11.yaml` when two cards share a start date). **Filenames are never parsed for dates**; `date` inside the file is authoritative.

Cards sort deterministically by `(date, order ?? 0, end_date ?? date, filename)`.

| Field | Type | Req | Notes |
|---|---|---|---|
| `date` | date | yes | Card start date. |
| `end_date` | date | no | Card end date for multi-day spans (`>= date`). |
| `order` | integer | no | Tie-breaker when multiple cards share `date` (default `0`). |
| `leg` | slug | no | Must match a `legs[].id` in `trip.yaml`. |
| `title` | string | yes | Card headline. |
| `subtitle` | string | no | Explicit collapsed-card subtitle override. |
| `route` | object | no | `{ drive?, distance_km?, summary?, links? }`. `drive` is a short display string (e.g. `"2h 30m"`); `distance_km > 0`; `summary` is Markdown; `links` is `[{ label, url }]`. |
| `bookings` | list | no | Day-level booking references (stays, flights, car pick-up/drop-off, documents). Each entry is either a booking `id` string or `{ id, role?, note? }`, where `role` is `checkin`, `stay`, `checkout`, `pickup`, or `dropoff`, and `note` is day-specific Markdown. |
| `notes` | string | no | Day-level Markdown prose (e.g. draft overview, callouts, or tables). |
| `items` | list | no | Ordered timeline entries (see below). |

Each entry in `items`:

| Field | Type | Req | Notes |
|---|---|---|---|
| `time` | time | no | 24-hour `"HH:MM"` start time. |
| `end` | time | no | 24-hour `"HH:MM"` end time. |
| `approx` | boolean | no | `true` if `time` is approximate (default `false`). |
| `optional` | boolean | no | `true` if optional (default `false`; may combine with `time`). |
| `highlight` | boolean | no | `true` for a priority / must-do item (default `false`). |
| `label` | string | no | Short left-rail label when `time` is omitted (e.g. `"1"`, `"PM"`, `"4/12"`). |
| `bookings` | list of slug | no | Booking IDs attached inline to this timeline entry. |
| `codes` | list | no | `{ label?, value }` — copyable tokens not tied to a booking. |
| `notes` | string | cond. | Markdown prose (required unless `bookings` is non-empty). |

## 6. `checklist.md` (optional)

Standard GFM Markdown for **manual, non-booking** tasks (packing, forms, reminders). Do not duplicate `status: unbooked` bookings here; clients derive those from `bookings.yaml`.

- `## ` headings split the file into grouped sections (content before the first `## ` forms an optional intro section; an optional leading `# ` sets its title).
- `- [ ]`, `- [x]`, `* [ ]`, and `* [x]` (case-insensitive `x`) are task items. Other Markdown (nested bullets, `### ` subheadings, paragraphs, tables) is rendered normally.

## 7. `notes/<slug>.md` (optional)

Standard GFM Markdown reference documents (overview, weather backups, restaurants, etc.), with optional YAML frontmatter starting on line 1 (`---` ... `---` or `...`):

| Frontmatter field | Type | Req | Notes |
|---|---|---|---|
| `title` | string | no | Falls back to the first `# ` heading before the first `## `, else filename stem. |
| `short_title` | string | no | Compact tab label (falls back to `title`). |
| `order` | number | no | Sort order (default `100`, ties broken by filename). |

Each `## ` heading starts a section card; content before the first `## ` forms an intro card.

## 8. Markdown & links

- **Standard semantics only:** inline `` `code` `` is plain code, **not** a copyable confirmation chip (use typed `codes` fields for copyable tokens). No emoji, star character, or parenthetical is given special meaning.
- **Allowed link schemes:** `http:`, `https:`, `mailto:`, `tel:`, `#` fragments, and relative paths (no leading `/`, no `//`, no `javascript:` or `data:`).
- **Relative link resolution:** Markdown links resolve relative to the **containing file's directory** (matching GitHub's behavior) and must stay inside the trip root:
  - From `checklist.md` or `bookings.yaml`: `./attachments/file.pdf`, `./notes/overview.md`
  - From `notes/*.md` or `days/*.yaml`: `../attachments/file.pdf`, `../notes/restaurants.md`, `../days/2027-04-10.yaml`, `../trip.yaml`
  - *(By contrast, structured `attachments[].path` fields in `bookings.yaml` are always relative to the trip root: `attachments/file.pdf`.)*

## 9. Validation

Run the reference validator (Python 3.10+ with `PyYAML`):

```bash
python3 tools/validate.py path/to/trip-or-repo
```

Optional flags: `--no-orphans` (every file in `attachments/` must be referenced), `--flat-pdfs` (attachments must be flat lowercase `.pdf` files without spaces or `)`), `--no-stray-root-md` (flag unexpected `*.md` files directly inside `<trip-id>/` outside `notes/`), and `--require-referenced-bookings` (every non-cancelled booking must be referenced by at least one day file).
