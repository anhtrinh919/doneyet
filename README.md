# DoneYet

A phone app a family shares to track repeating home chores. One tap marks a chore done, and everyone else gets a phone alert. It runs in English and Vietnamese, on iPhone and Android, from the home screen. There is no app store.

**Use it free at [doneyet.me](https://doneyet.me)**, or run your own copy with the steps below.

<p>
  <img src="web/landing/today.png" alt="Today: the Feed the dog card, with 7:00 done by Dad at 7:04 and 19:00 not done yet." width="342">
  <img src="web/landing/history.png" alt="History for yesterday: who did each chore, and when." width="342">
</p>

## Features

- Several families share one DoneYet, and each sees only its own.
- Repeats: every day, chosen weekdays, monthly, or every few days, weeks or months.
- A reminder at each chore's time, and a nudge an hour later if it is still not done (none after 21:00).
- The first tap wins: if two people tap at once, the second is told it is already done.
- History shows who did each chore, and when, on every past day.
- Private chores, skipped turns, and per-chore mute.
- Managers add, promote and remove members, and reset the family link.
- Each family runs on its own time zone, taken from the phone that started it: its days start at 00:00 there, and reminders follow its clock.

## Self-host with Docker

You need Docker with the `compose` plugin.

1. Copy the settings file: `cp .env.example .env`
2. Open `.env` and set `TOGGLE_PUBLIC_URL` to the address people will open. Set `TOGGLE_OPEN_SIGNUP=1` if anyone may start a family.
3. Make your family and print its link: `docker compose run --rm doneyet bun src/setup.ts "The Smiths"`
4. Start the server: `docker compose up -d`
5. Open the link from step 3.

Your data is in the `doneyet-data` Docker volume. It survives restarts and rebuilds.

## Self-host with Bun

Install [Bun](https://bun.sh), then, in this folder:

```
bun install
TOGGLE_PUBLIC_URL=http://localhost:3400 bun run setup "The Smiths"
bun run start
```

Setup prints your family link. Open it. Without a name, `bun run setup` asks for one at a terminal, and uses "My family" when there is no terminal. Running setup again prints the same link.

The server listens on port 3400 and keeps its data in `./data`. Settings are environment variables (see below).

## HTTPS

Sign-in uses a `Secure` cookie, and alerts need a secure page. Browsers count `http://localhost` as secure, and sign-in there works in Chromium. Use HTTPS for any other address, such as a phone on your network. Put the server behind a reverse proxy that serves HTTPS, and set `TOGGLE_PUBLIC_URL` to the `https://` address. On iPhone, alerts also need DoneYet added to the home screen.

## Settings

| Variable | What it does | Default |
| --- | --- | --- |
| `TOGGLE_PUBLIC_URL` | The address people open. Family links are built from it. | `https://doneyet.me` |
| `PORT` | The port the server listens on. | `3400` (Docker: `3000`) |
| `TOGGLE_DATA_DIR` | Where the database and its backups live. | `./data` (Docker: `/data`) |
| `TOGGLE_OPEN_SIGNUP` | `1` lets anyone start a family at `/start`, at most 5 per visitor address an hour, and 60 an hour across all visitors. Otherwise only new-family links start one. | off |
| `TOGGLE_VISITOR_HEADER` | Behind a proxy, the header that holds the visitor's address, like `cf-connecting-ip` for Cloudflare. It counts the 5-an-hour limit. Unset, the connection's own address counts. | none |
| `TOGGLE_ANALYTICS_TOKEN` | A Cloudflare Web Analytics site token. The landing page then counts visits; the app never loads analytics. | none |
| `RESEND_API_KEY` | A [Resend](https://resend.com) key. Emails new-family links to people who ask for an invite. | none |
| `MAIL_FROM` | The sender of those emails. | `DoneYet <hello@mail.doneyet.me>` |
| `TZ` | The server's time zone, like `America/New_York`. The family made by setup uses it, and so does a family whose phone sends no zone. Backups run at 03:00 in it. | the host's zone (Docker: UTC) |

Docker reads these from `.env`. With Bun, set them in your shell.

## Backups

The server saves a copy of the database at 03:00 in its own time zone (`TZ`), and at startup when today's copy is missing. Copies are `<data dir>/backups/toggle-YYYY-MM-DD.sqlite`. They are never deleted automatically. Before each database upgrade it also saves `toggle-pre-v<N>-<time>.sqlite`. Copy that folder somewhere else, because a backup beside the data does not survive losing the disk.

To restore, stop the server, delete `toggle.sqlite`, `toggle.sqlite-wal` and `toggle.sqlite-shm` from the data folder, copy a backup in as `toggle.sqlite`, and start the server.

## Tests

```
bun test
bunx playwright install chromium
bunx playwright test
```

`bun test` runs the unit tests. `bunx playwright test` runs the browser tests; the second line installs the browser once. Run them in a folder without a `.env` file.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE). Contact: hello@doneyet.me. Privacy: [doneyet.me/privacy](https://doneyet.me/privacy).
