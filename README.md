# ROME VI Fluxer bot

Links a member's GitHub account and gives the **Contributor** role to members who have commits on the default branch of any configured ROME VI repository. Removes the role on unlink. Optionally posts new GitHub releases to a channel.

- Node 24+, TypeScript, **no runtime dependencies** (global `fetch` and `WebSocket`, built-in `node:sqlite`).
- Talks to Fluxer's REST API (`https://api.fluxer.app/v1`, header `Authorization: Bot <token>`) and its WebSocket gateway (`wss://gateway.fluxer.app`, JSON, protocol version 1).
- Commands are **prefix commands** (`!link`), not slash commands: Fluxer's quickstart says slash commands and interactions are not yet implemented. When they ship, only `src/commands.ts` and the gateway dispatch need to change.

## How linking works (and why it is safe)

Nobody types a token or password anywhere.

1. Member sends `!link` in the link channel. The bot sends the steps and the address of its sign-in page by direct message (and only a short notice in the channel). If the member's direct messages are closed, it gives the steps in the channel instead.
2. The page sends the browser to GitHub's OAuth web flow with a random single-use `state` (stored hashed, 10 minutes, also bound to the browser by an HttpOnly cookie). No scopes are requested: it only learns the GitHub user id and login. The user token is discarded immediately.
3. The page shows a one-time 10-character code (stored hashed, 10 minutes, single use).
4. Member sends `!verify CODE` in the direct message with the bot (or in the link channel, where the bot deletes that message). The bot looks the code up, and links the GitHub account to the **Fluxer author of that message** (the gateway proves who sent it). Max 5 attempts per member per 10 minutes.
5. The bot checks the repos and grants the role.

Because the GitHub identity comes from GitHub and the Fluxer identity comes from the gateway, neither side can be spoofed by pasting a link. A GitHub account can be linked to only one member; links are keyed on the numeric GitHub id, so renames are followed.

## What counts as a contribution

A pull request the member opened in one of `GITHUB_REPOS` that was **accepted**: approved in a review, or merged (a maintainer merging counts as acceptance even without a formal review). The member needs at least `CONTRIBUTOR_MIN_PULL_REQUESTS` of them (default 1). Commits alone, open pull requests waiting for review and closed ones that were not merged do not count. The bot asks GitHub's search for `is:pr author:LOGIN review:approved` and `is:pr author:LOGIN is:merged` over those repositories.

- If GitHub or Fluxer fails during a check, the bot **keeps the current role state** and retries on the next pass. It never removes the role because of an outage.
- Re-check runs every `RECHECK_INTERVAL_MINUTES` (default 360). Members who left the server are unlinked.

## Commands

| Command | Who | What |
|---------|-----|------|
| `!link` | anyone | how to link |
| `!verify CODE` | anyone | finish linking |
| `!unlink` | anyone | remove link and role |
| `!status` | anyone | show link and last result |
| `!recheck [@user]` | staff (`FLUXER_ADMIN_ROLE_IDS` / `FLUXER_ADMIN_USER_IDS`) | recheck one member or everyone |
| `!help` | anyone | list |

If `FLUXER_COMMAND_CHANNEL_ID` is set the bot ignores everything outside that channel and its direct messages. In a direct message `!link`, `!verify`, `!unlink`, `!status` and `!help` work; `!recheck` needs the link channel, where staff roles are known.

## Setup

Step-by-step with all clicks is in `../SETUP.md`. Short version:

### 1. Fluxer bot
Create an application with a bot in Fluxer (developer settings, or `POST /v1/oauth2/applications` with a user session). Save the bot token. Invite the bot to the community with permissions: Manage Roles, View Channel, Send Messages, Read Message History, Manage Messages, Embed Links (permission integer `268528640`). Put the bot's role **above** Contributor. Copy the guild id, the Contributor role id and the link channel id (Developer Mode).

### 2. GitHub App (recommended)
Create a GitHub App owned by the account that owns the repos:

- Homepage URL: your `PUBLIC_URL`.
- Callback URL: `PUBLIC_URL/github/callback`.
- Request user authorization (OAuth) during installation: off. Expire user authorization tokens: leave default.
- Webhook: Active off.
- Repository permissions: **Contents: Read-only** (commits and releases) and **Metadata: Read-only** (automatic). Nothing else. Account permissions: none.
- Where can it be installed: Only on this account.

Then: generate a client secret, generate a private key (.pem), install the app on **only** the repos in `GITHUB_REPOS`, and read the installation id from the URL `github.com/settings/installations/<ID>`.

Alternative: a fine-grained personal access token, resource owner = the account, only those repos, Contents + Metadata read-only, as `GITHUB_TOKEN`. You still need the app's (or an OAuth app's) client id/secret for the sign-in page; an App is cleaner because tokens do not expire with a person.

### 3. Configure
```
cp .env.example .env     # fill in; never commit .env or the .pem
npm install
npm run typecheck && npm test
npm run build
npm start
```
The private key can go in `GITHUB_APP_PRIVATE_KEY` (with `\n` for newlines) or in a file named by `GITHUB_APP_PRIVATE_KEY_PATH`.

Health check: `GET /health`. SQLite file: `DATABASE_PATH` (default `./data/bot.sqlite`): back it up or keep it on a persistent volume.

### 4. Hosting
The bot needs a public HTTPS address (for the GitHub callback), one always-on process, and a persistent disk for SQLite. Run exactly **one** instance (two would both answer commands).

- **Railway** (where the portal API runs): new service from a repo or folder, build `npm ci && npm run build`, start `npm start`, add a **Volume** mounted at `/data` and set `DATABASE_PATH=/data/bot.sqlite`, generate a public domain and set `PUBLIC_URL=https://<that domain>`, add the env vars as Railway variables (not in git).
- Any small VPS with Node 24 and a reverse proxy (Caddy/nginx) for TLS, under systemd.
- Docker: `node:24-slim`, copy, `npm ci`, `npm run build`, `CMD ["npm","start"]`, mount a volume.

## Layout

```
src/config.ts    env parsing and validation
src/db.ts        SQLite (links, hashed codes and states, seen releases)
src/github.ts    installation token, contribution check, OAuth identify, releases
src/fluxer.ts    REST client (rate-limit aware) and gateway client
src/service.ts   role logic: sync, unlink, recheck
src/commands.ts  prefix commands
src/web.ts       GitHub sign-in pages
src/releases.ts  release announcements
test/            node:test with mocked GitHub and Fluxer
```

## Not yet verified against a live Fluxer

Built from Fluxer's public docs; no account was available to test. Smoke-test first, in this order, and adjust if needed:

- Gateway identify without intents delivers `MESSAGE_CREATE` including `content` (docs do not mention intents).
- `GET /guilds/{id}/members/{id}` returns `roles` (used to avoid redundant role writes).
- The gateway URL from `GET /gateway/bot` is used; `FLUXER_GATEWAY_URL` is the fallback. The bot does not use `zstd-stream` compression.
- No gateway resume: after a disconnect the bot re-identifies; messages sent during the gap are missed.

## License

Source-available, not open source: the bot is under the ROME VI Source-Available License 1.0
(`LICENSES/ROMEVI-1.0.md`). `NOTICE.md` lists its development tools; `CONTRIBUTING.md` says how
to contribute. "ROME VI" and its logos are not licensed.
