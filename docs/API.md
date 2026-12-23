# Raccboard REST API

Everything the app does goes through the JSON API under `/api`, so scripts can do the same.

## Authentication

Create a personal token in **Settings → API & webhooks**. It is shown once. Send it on every request:

```sh
curl -H "Authorization: Bearer rb_..." https://board.example.com/api/boards
```

A token acts as you, with your board permissions. When you create one you can make it **read only** (GET requests only) and give it an **expiry** (7, 30, 90 or 365 days, or never). Revoke it in Settings. Tokens cannot create other tokens. Changes made with a token show in the activity log as "Your Name (via Token name)", so you can see what a script or AI agent did.

The full API description is at `GET /api/openapi.json` (OpenAPI 3.1).

## Common endpoints

| Method & path | What it does |
| --- | --- |
| `GET /boards` | Boards you can see (`my_role` is viewer, commenter, editor, admin or owner) |
| `GET /boards/:id` | A board with its lists, cards, labels, people and fields |
| `POST /boards/:id/lists` `{name}` | Add a list |
| `POST /lists/:id/cards` `{title}` | Add a card to a list |
| `PATCH /cards/:id` | Change a card: `title`, `description`, `list_id`, `due_date`, `start_date`, `completed`, `recurrence`… |
| `DELETE /cards/:id` | Delete a card |
| `GET /cards/:id` | Card detail with comments, checklists and activity |
| `GET /boards/:id/activity` | Activity feed / audit log, newest first (see below) |
| `GET /search?q=` | Full-text search across your boards |

Errors come back as `{ "error": "message" }` with a 4xx or 5xx status.

## Activity feed

`GET /boards/:id/activity` returns `{ items, next }`. Each item has `actor`, `user_id`, `text`, `card_id` (null for board-level entries or deleted cards), `card_title`, `created_at`, and for edits `field` (`title`, `description`, `due_date`, `start_date`, `priority`, `list`) with `old_value` and `new_value`.

Query: `limit` (1–200, default 50), `before` (pass the previous page's `next`), `user` (a user id), `cards=1` (card entries only). Viewers and above can read it.

## Workspaces

Workspaces are each person's own folders for boards; they don't change who can open a board.

- `GET /workspaces`, `POST /workspaces {name}`, `PATCH /workspaces/:id {name, collapsed, index}`, `DELETE /workspaces/:id` (its boards go back to unfiled).
- `PUT /boards/:id/workspace {workspace_id | null}` files a board you can open. `GET /boards` includes your `workspace_id` for each board.

## Board roles and guests

Roles, lowest to highest: **viewer** (read), **commenter** (read and comment), **editor** (change lists and cards), **admin** (also share, rename, archive, delete, webhooks). The board's owner has admin rights. Share with `PUT /boards/:id/shares {user_id | team_id, role}` (`owner` is accepted as an alias for `admin`). Too-low roles get `403`; no access at all gets `404`.

Server admins can make an account a **guest** (`PATCH /users/:id {role: "guest"}`). Guests only see boards shared with them and the people on those boards, are capped at editor, and get `403` when creating boards, copying or importing them, or creating teams.

## CSV export and import

- `GET /boards/:id/export.csv` (viewers and up): one row per open card with List, Title, Description, Labels, Members, Start date, Due date, Completed, Priority, Estimate, Created, Card ID. UTF-8 with a BOM; cells starting with = + - @ get a leading apostrophe so spreadsheets don't run them.
- `POST /boards/:id/import/csv {csv}` (editors and up): adds each row as a new card and returns `{cards, lists, labels, skipped}`. A Title (or Name) column is required; the others are optional and also accept common names (Status, Assignee, Deadline, Tags…). Lists and labels are matched by name or created; members are matched by username or display name among people on the board. Up to 5000 rows. Calendar feeds (iCal) are under Settings → Calendar.

## Push devices

- `GET /push/status` → `{enabled, devices}` (enabled when the server has `FCM_SERVICE_ACCOUNT`).
- `POST /push/devices {token, platform}` registers a Firebase Cloud Messaging token for you. A token belongs to one person, so registering it again moves it.
- `POST /push/devices/remove {token}` stops a device (the app calls this on sign-out).

Each inbox notification is pushed with `data`: `notification_id`, `board_id`, `card_id`.

## Mirrored cards and roadmap

- `POST /cards/:id/mirrors {list_id}`: show the card on another board too (editor on both boards). Returns the card's mirrors. `GET /cards/:id` includes `mirrors`.
- `POST /mirrors/:id/move {list_id, index}` moves a mirror on its board; `DELETE /mirrors/:id` removes it (editors of either board).
- In `GET /boards/:id`, mirrored cards carry `mirror_id`, `origin_board_id` and `origin_board_name`. They only appear for people who can open the card's home board.
- `GET /roadmap` (`?epics=1` for epics only): per visible board, dated cards and epics with `start`, `end`, `epic`, `progress`, `parent_id`.

## Intake forms

Board admins manage forms: `GET|POST /boards/:id/forms`, `PATCH /forms/:id` (`{title, intro, thanks, list_id, label_ids, fields, enabled, rotate}`), `DELETE /forms/:id`. `fields` is a list of `{label, type, required, options?, maps_to?}` where type is text, textarea, email, number, date, select or checkbox, and `maps_to` is `title` or `due_date`.

Public, no sign-in: `GET /forms/:token` returns the questions; `POST /forms/:token {answers: {key: value}}` creates a card. Limited to `FORM_HOURLY_LIMIT` (default 30) responses per hour per IP and per form.

## Automation rules

`GET|POST /boards/:id/automations`, `PATCH /automations/:id {enabled}`, `DELETE /automations/:id`, `POST /automations/:id/run` (scheduled rules only; returns `{changed}`).

A rule is `{trigger, trigger_list_id?, trigger_value?, conditions?, action, action_value?}`:

- Triggers on changes: `card_added`, `card_moved`, `card_completed`, `checklist_completed`. Scheduled (checked about every 5 minutes): `due_soon` (trigger_value = days), `overdue`, `inactive` (days without changes), and `schedule` (trigger_value = `{every: day|week|month, day, hour}`, server time). due_soon, overdue and inactive act once per card for each due date or quiet spell.
- `conditions` (all must match, up to 10): `has_label`, `lacks_label`, `in_list`, `not_in_list`, `has_member` (with a `value`), `priority_at_least` (0–4), `unassigned`, `has_due`, `no_due`, `overdue`, `completed`, `not_completed`.
- Actions: `complete`, `uncomplete`, `archive`, `move_to_list`, `add_label`, `remove_label`, `join_actor` (change triggers only), `set_due_days`, `remove_due`, `set_priority`, `notify_members` (optional message), `add_comment`.

## Live co-editing and board wikis

Documents are `card:<card id>` (its description) and `wiki:<board id>`.

- `GET /collab/:key` → `{version, text}`.
- `POST /collab/:key {version, edit: {from, to, insert}}` (editors) replaces `text[from, to)` with `insert` in the text as of `version`. Edits based on an older version are moved past the ones that landed first. Returns `{version, edit}` as applied, or `409 {version, text}` when the version is unknown (fetch the document again and resend). Each edit is saved at once and sent to the board's live stream (`GET /boards/:id/events`) as a `collab` event `{key, version, edit, by}`.
- `GET /boards/:id/wiki` → `{body, version, updated_at, updated_by_name}`.

## Slack, Discord and GitHub

Board admins only.

- `GET|POST /boards/:id/chat-hooks {url, events}`, `DELETE /boards/:id/chat-hooks/:hook`, `POST /boards/:id/chat-hooks/:hook/test`. `url` must be a Slack (`https://hooks.slack.com/services/…`) or Discord (`https://discord.com/api/webhooks/…`) incoming webhook. `events` is `cards` (default), `completed` or `all`. Activity is posted in batches about every 5 seconds (`CHAT_BATCH_MS`). The URL is never returned.
- `GET|POST|DELETE /boards/:id/github`. POST turns it on (or sets `list_id`; `rotate: true` makes a new URL and secret) and returns `{token, secret}` once. Point a GitHub repository webhook at `POST /api/github/<token>` with content type `application/json`, that secret, and the Issues and Pull requests events. Opened issues and PRs become cards (`#<number> <title>`), closing an issue or merging a PR completes its card, reopening un-completes it, and editing the title renames it. Requests without a valid `X-Hub-Signature-256` get 401.

## AI helpers

Off unless the server has `ANTHROPIC_API_KEY` (`GET /ai/status`). Limited to `AI_HOURLY_LIMIT` requests per user per hour. Nothing is changed by these calls; the app applies what the person accepts.

- `GET /cards/:id/ai/checklist` → `{items}`; `GET /boards/:id/ai/summary` → `{summary}`.
- `POST /boards/:id/ai/cards {text}` (editors) → `{cards: [{title, description, list_id, due_date, checklist}]}` proposed from pasted notes.
- `POST /boards/:id/ai/triage {list_id?}` (editors) → `{suggestions: [{card_id, title, list_id, label_ids, priority, reason}]}` for open cards without labels (or the cards in `list_id`).
- `GET /sprints/:id/ai/summary` → `{summary, stats: {cards, done, points, points_done}}`.

## Webhooks

Board owners can add up to 10 webhook URLs per board in **Settings → API & webhooks**. After each successful change to the board, Raccboard POSTs:

```json
{ "event": "board.changed", "board_id": "…", "method": "PATCH", "path": "/cards/…", "by": { "id": "…", "name": "Sam" }, "at": "2026-10-31T00:00:00.000Z" }
```

The **Test** button sends `{ "event": "ping" }`. Headers:

- `X-Raccboard-Event`: the event name
- `X-Raccboard-Signature`: `sha256=` followed by the HMAC-SHA256 of the raw body, keyed with the webhook's secret (shown once when you add it)

Verify it in Node:

```js
const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-raccboard-signature']));
```

Deliveries time out after 5 seconds and are not retried; the last status is shown next to each webhook. Fetch `GET /boards/:id` to see what changed.

## Planning endpoints

- `GET /api/my-work` — cards you're a member of on every board (`?done=1` adds ones finished this week).
- `POST /api/cards/:id/subcards {title}`; `PATCH /api/cards/:id {parent_id, priority (0–4), estimate, sprint_id}`.
- `POST /api/boards/:id/bulk {card_ids, action, value}` — actions: move, add_label, remove_label, add_member, remove_member, complete, incomplete, archive, priority, sprint, due_date.
- `GET|POST /api/boards/:id/views`, `DELETE /api/views/:id` — saved filters.
- `GET|POST /api/boards/:id/sprints`, `PATCH|DELETE /api/sprints/:id` — closing carries unfinished cards to the next planned sprint.
- `POST /api/cards/:id/timer/start|stop`, `POST /api/cards/:id/time {minutes, note}`, `DELETE /api/time/:id`, `GET /api/timer`.
- `GET /api/boards/:id/report`.
- `POST|DELETE /api/boards/:id/public-link`; `GET /api/public/:token` (no sign-in).
- `POST|DELETE /api/boards/:id/inbound {list_id, rotate}`; `POST /api/inbound/:token {subject, text, from}` (JSON or form, no sign-in) creates a card.

## AI agents (MCP)

Raccboard has a built-in [Model Context Protocol](https://modelcontextprotocol.io) server at `/api/mcp`, so Claude and other AI agents can work on your boards directly.

1. In **Settings → API & webhooks**, create a token named after the agent (for example "Claude"). Pick **Read only** if it should only look, and an expiry.
2. Add a remote MCP server in your AI app with the URL `https://board.example.com/api/mcp` and the header `Authorization: Bearer rb_...`. For Claude Code:

   ```sh
   claude mcp add --transport http raccboard https://board.example.com/api/mcp --header "Authorization: Bearer rb_..."
   ```

Tools: `list_boards`, `get_board` (the whole board as Markdown with ids), `search`, `get_card`, and with a full-access token also `create_card`, `update_card`, `move_card`, `add_comment`, `add_checklist_item` and `create_list`. Every tool goes through the normal API, so board roles apply and changes show up live and in the activity log.

`GET /boards/:id/export.md` returns the same Markdown view of a board, handy for pasting into any chat.
