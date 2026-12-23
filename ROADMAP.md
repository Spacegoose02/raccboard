# Roadmap

## Phase 1: MVP ✅

- [x] Multiple boards: home screen with tiles, create, rename, archive, and **Complete board** (moves the board to Completed)
- [x] Lists: add, rename, drag to reorder, collapse, archive, optional due date
- [x] Cards: add, drag within and between lists (persisted transactionally), complete toggle, archive, start and due date badges (overdue in red)
- [x] Card detail modal: Labels, Dates, Checklist and Attachment buttons; Markdown description with edit/preview; multiple named checklists (sublists) with progress and per-item due dates; attachments; comments and an activity log
- [x] Board labels as custom statuses (defaults: In progress, Cancelled, Future, Done)
- [x] Settings page: display name and theme picker
- [x] Themes: Charcoal (default), Light, Midnight, Raccoon gray, Forest, Solarized, Dracula
- [x] Dockerfile, docker-compose, Unraid notes
- [x] Mobile friendly: swipeable lists with snap, long-press touch drag, full-screen card view, bottom-sheet popovers, 40px tap targets
- [x] Installable PWA (manifest, app-shell service worker, raccoon icons)
- [x] Android APK via Capacitor: asks for the server URL on first launch; built locally (`npm run android:apk`, JDK 21 + Android SDK) or in GitHub Actions

## v1.0.0 (released 2026-10-18)

- [x] Archive-list button in the list header, plus "Archive all cards in this list"
- [x] Due dates on lists (also shown on collapsed lists) and on sublists (checklists), with the next sublist due date on the card face
- [x] All settings in one place: Profile, Appearance, Boards & labels (rename, color, label editor, complete/archive/delete), Server, About
- [x] Accounts: first-run admin setup, local sign-in (scrypt, 30-day sessions), optional self sign-up, admin user management
- [x] User profiles: display name, email, password, raccoon avatars (12 presets) or photo upload; comments/activity linked to users
- [x] OIDC single sign-on (Authentik, Authelia, Keycloak, Google…) with PKCE, auto-create and verified-email linking
- [x] Teams / families: create groups, add people, team owners
- [x] Board sharing with people or teams as viewer, editor or co-owner; boards are private by default; ownership transfer
- [x] Card members: add people to cards, Join button, avatars on card faces, filter the board by member or "My cards"
- [x] List view: sortable table of a board's cards with search and hide-completed (stacked rows on phones)
- [x] Calendar view per board and across all boards: cards (with start dates), sublists, checklist items and lists; drag to reschedule; day agenda on phones
- [x] Send a card by email: formatted HTML email with checklists, a calendar file for its dates and optional attachments; SMTP settings in Settings → Email
- [x] Mobile polish: list tabs to jump between lists on phones, compact board header with a ⋯ menu, boards refresh when the app returns to the foreground (and every 30s), offline banner, a small vibration when a drag starts, lazy-loaded views (first download about 40% smaller)
- [x] Send dates to Google Calendar: "Add to calendar" on cards (Google link or .ics), a private calendar feed for any calendar app, and one-way Google Calendar sync for chosen boards

## v1.1.0 (released 2026-10-18)

- [x] Renamed to **Raccboard** (repo, Docker image and data file names unchanged)
- [x] Proper password dialog for admin resets (fixes phone keyboards saving a capital letter or trailing space)
- [x] Change usernames: your own in Profile, anyone's as an admin
- [x] Recovery CLI: list-users, reset-password, rename-user, make-admin
- [x] Docker images on GHCR (amd64 + arm64), Unraid PUID/PGID and template

## v1.2.0 (released 2026-10-23)

- [x] Security hardening: CSP and security headers, safe attachment downloads, stronger login throttling, cross-site write protection, hidden emails, Docker image updates
- [x] Forgot password by email (one-time links)
- [x] Bug fixes: 30-day sign-out, vanishing restored cards, start-date-only cards on calendars, team owners
- [x] Trello favorites: card covers, search and filters, keyboard shortcuts, copy card, card and board templates (incl. Homeboard), automation rules, Trello import

## v1.3.0 (released 2026-10-31)

- [x] Board backgrounds (presets, colors, links, uploads with metadata stripped) and the Simple list template
- [x] Live board updates, notifications inbox with @mentions and due-date reminders, Ctrl+K command palette, undo/redo, offline mode
- [x] Custom fields, card dependencies and Timeline view, recurring cards and WIP limits
- [x] Full-text search, automatic backups, public API tokens and webhooks, optional AI helpers
- [x] Big-board speedups (~100x), gzip, Vitest/Playwright/type checking in CI

## v1.3.1 (released 2026-11-01)

- [x] Simple list boards become plain boxes: edit text in place, drop or paste pictures into a box

## v1.3.2 (released 2026-11-02)

- [x] Simple list fixes: card menu no longer clipped (Delete reachable), growing text box, selecting text no longer drags the card

## v1.3.3 (released 2026-11-02)

- [x] Fix: Simple list ⋮ menu items take clicks again

## v1.4.0 (released 2026-11-07)

- [x] Raccboard Notes: Windows desktop app that pins cards as live sticky notes

## v1.4.1 (released 2026-11-07)

- [x] Raccboard Notes: right-click a note to change its color; Windows installer attached to releases

## v1.5.0 (released 2026-11-08)

- [x] Planning suite: sub-cards, priority and estimates, My work, saved views, bulk edit, swimlanes, sprints, Reports view, time tracking, public read-only links, email to board, card aging

## v1.5.1 (released 2026-11-08)

- [x] Fix: board Background picker opens in view instead of below the board

## v1.5.2 (released 2026-11-13)

- [x] Fix: card detail on phones no longer turns see-through below the first screen (Checklist, Time, Dependencies); Time and Dependencies now sit under the Checklist

## v1.6.0 (released 2026-11-15)

- [x] Settings → Sign-in: add an OIDC sign-in provider (TinyAuth, Authelia, Authentik…) from the app, with discovery, extra scopes, auto-create and show-on-sign-in toggles
- [x] Link existing accounts to single sign-on: users link/unlink their own; admins pre-link by provider username or email, or unlink

## v1.7.0 (released 2026-12-01)

- [x] Board activity feed and audit log (🕘 Activity): who changed what and when, with old → new values for titles, dates, priority, lists and descriptions; filter by person; history kept after a card is deleted
- [x] Workspaces: your own folders on the home screen (📁 New workspace), with collapse, rename, reorder and "Move to workspace" on any board you can open, including shared ones
- [x] Board roles: viewer (read only), commenter, editor and admin, enforced on the server; existing viewers become commenters and co-owners become admins. Guest accounts (admin sets them) see only boards shared with them, can be at most editors, and can't create boards or teams
- [x] CSV export and import of a board's cards (⇅ CSV): Excel-friendly export; import matches lists, labels and members by name, reads common headers (Name, Status, Assignee, Deadline…), commas or semicolons

## v1.9.0 (released 2026-12-23)

- [x] Built-in MCP server at `/api/mcp` with 10 tools, plus `/boards/:id/export.md` and `/api/openapi.json`
- [x] API tokens can expire and can be read-only
- [x] Security: webhooks to private addresses are blocked (`ALLOW_PRIVATE_WEBHOOKS=true` opts out); email-to-board is rate limited; Android backups are off
- [x] Esc no longer clears board filters while a menu or popover is open

## v1.8.1 (released 2026-12-10)

- [x] Security: password-reset links always use PUBLIC_URL (Forgot password is hidden without it); SSO pre-linking only matches verified emails; the web session token is no longer kept in localStorage
- [x] Themed in-app dialogs replace about 75 browser pop-ups (alert, confirm, prompt)

## v1.8.0 (released 2026-12-06)

- [x] Android push notifications for the inbox through Firebase Cloud Messaging (off until google-services.json and FCM_SERVICE_ACCOUNT are set); tap to open the card
- [x] Drag and drop with swimlanes on: dropping a card into another cell moves it to that list and gives it that lane's member, label, priority, sprint or parent
- [x] Mirrored cards: show one card on several boards (🔗 Also on other boards in the card); it stays one card, so edits show everywhere. Cross-board Roadmap page (🗺): dated cards and epics from every board on one timeline, epics spanning their sub-cards with progress
- [x] Public intake forms (🔗 Link, forms & email → 📝 Forms): design questions (short answer, paragraph, email, number, date, dropdown, checkbox), pick the list and labels; anyone with the link can respond without an account and each response becomes a card. Spam protection: honeypot and per-IP limits
- [x] Smarter automations: conditions on any rule (label, list, member, priority, due date, completion), scheduled rules (due within N days, overdue, no changes for N days, every day/week/month at an hour) with Run now, and new actions (set priority, notify members, add a comment)
- [x] Live co-editing: card descriptions save as you type and everyone editing sees each other's changes merged in real time ("✎ Sam is editing"); a 📖 Wiki page per board, edited the same way
- [x] Slack and Discord: post board activity to channels (card changes, completions only, or everything), batched; GitHub: new issues and pull requests become cards, closing/merging completes them (Settings → API & webhooks)
- [x] More AI helpers (✨ AI menu, needs ANTHROPIC_API_KEY): turn pasted notes into reviewed cards with lists, due dates and steps; triage unlabeled cards (suggested list, labels, priority, apply one or all); sprint summaries for standups and retros

## Phase 2: Accounts and sharing

- [x] @mentions in comments, notifications inbox (bell), due-date reminders, optional email
- [x] Live board updates: changes from other people and devices appear instantly, with "who's viewing" rings on avatars
- [x] Card dependencies ("blocked by", with loop protection and a ⛔ Blocked badge) and a Timeline view with dependency arrows (press t)
- [x] Recurring cards (daily, weekly or monthly; completing one makes the next copy with shifted dates) and per-list WIP limits with an over-limit warning
- [x] Public API with personal tokens and signed board webhooks (docs/API.md)
- [x] Optional AI helpers with Claude (suggest checklist steps for a card, summarize a board); off unless ANTHROPIC_API_KEY is set
- [x] Custom fields per board (text, number, date, dropdown, checkbox): set them in the card, see them on card fronts and as sortable List view columns
- [x] Automatic database backups (Settings → Backups: back up now, download) and full-text search across card titles, descriptions and comments
- [x] Speed: big boards load ~100x faster (database indexes), gzip for the app and API, smaller first download, offscreen cards skip rendering
- [x] Vitest unit tests, Playwright end-to-end tests and JSDoc type checking (`npm run typecheck`) in CI
- [x] Offline mode: boards you've opened load without a connection, and edits made offline sync when you reconnect
- [x] Command palette (Ctrl+K): jump to any card or board, run board commands; undo/redo (Ctrl+Z / Ctrl+Shift+Z) for moves, completes and archives

## Phase 3: Views and dates

- [ ] Two-way Google Calendar sync (edits in Google flow back to cards)
- [ ] Due dates on lists and sublists everywhere, including roll-ups on card faces and boards
- [x] Reminders and notifications

## Phase 4: Extras

- [x] **Homeboard**: a board template for house projects (rooms as lists, projects as cards, materials as checklists)
- [ ] Create cards from email (inbound address per board)
- [ ] More themes and a custom theme editor
- [ ] Raccoon branding: logo, empty states, illustrations
- [ ] Windows .exe via a packaged Node binary (Node SEA or pkg) with a tray icon
- [x] GitHub releases plus Docker image publishing (GHCR, amd64 + arm64) and an Unraid template
- [ ] Docker Hub mirror and Unraid Community Applications listing
- [ ] Signed release APK (keystore in CI secrets), then Play Store / F-Droid listing
- [ ] Offline edits in the app with sync when the server is reachable
- [x] Import from Trello JSON
- [x] Card covers, search and label/due filters, keyboard shortcuts, copy card, card and board templates, Butler-style automation rules

## Next (in review)

- [ ] Sub-cards with a progress roll-up, priority and point estimates, time tracking (timer and logged time)
- [ ] My work page across every board, saved views, bulk select and edit, swimlanes (member, label, priority, sprint, parent)
- [ ] Sprints with carry-over, Reports view (workload, priority, throughput, cycle time, burndown)
- [ ] Public read-only board links, email-to-board via an inbound-email webhook, card aging
