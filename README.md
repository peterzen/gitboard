# gitboard

A one-page, near-real-time view of pull requests and issues across selected GitHub repos, which can belong to any owner the token can reach: you, other users or organizations. You can comment, edit descriptions, set tags and assignees, close and reopen items, and update, merge, auto-merge, and change the draft status of pull requests.

> **There is no login.** Anyone who can open the dashboard can act on GitHub as the owner of the token. Run it only on a network you trust, and never expose the dashboard port to the internet.

## Set up

You need Node 24 or later.

### 1. Token

Create a [classic token](https://github.com/settings/tokens) with the `repo` and `read:org` scopes. Fine-grained tokens can't read check results, which the PR statuses need. The account needs write access to the repos. For organizations that use SAML single sign-on, authorize the token for each of them.

### 2. Settings

```sh
npm install
cp .env.example .env
```

| Setting | Meaning | Default |
|---|---|---|
| `GITHUB_TOKEN` | The token from step 1 | required |
| `GITHUB_WEBHOOK_SECRET` | A long random string, such as from `openssl rand -hex 32` | required |
| `HOST` | Address the dashboard listens on. Use `0.0.0.0` to reach it from other machines | `127.0.0.1` |
| `PORT` | Dashboard port | `4000` |
| `WEBHOOK_PORT` | Port that receives webhooks | `4001` |
| `ALLOWED_HOSTS` | Other names or addresses you open the dashboard by, separated by commas, such as `board.lan,10.0.0.5`. Without this, opening it by another name is refused | none |
| `REFRESH_SECONDS` | Time between backup refreshes, at least 10 | `60` |
| `DATA_DIR` | Folder for the saved repo selection and the activity database | `data` |
| `GITHUB_API_URL` | GitHub's API address | `https://api.github.com` |

### 3. Webhook address

GitHub must be able to reach `WEBHOOK_PORT` from the internet, for example through a reverse proxy or tunnel. Expose **only** that port. It accepts nothing but signed deliveries at `/webhook`.

### 4. GitHub App

The app only delivers webhooks. All reads and actions use your token.

A GitHub App must be installed on each account (user or organization) whose repos should send webhooks. To install one app on several accounts, it must be public. Otherwise make one app per account, all with the same secret.

1. In your account or organization settings, open Developer settings → GitHub Apps → New GitHub App.
2. Enter a name and any homepage URL.
3. Under Webhook, keep Active on. Set the URL to `https://<your public address>/webhook` and the secret to `GITHUB_WEBHOOK_SECRET`.
4. Under Repository permissions, choose **Read-only** for Pull requests, Issues, Checks and Commit statuses.
5. Subscribe to: Pull request, Pull request review, Issues, Issue comment, Check run, Check suite, Status.
6. Create the app. If GitHub offers a content type for its webhook, choose `application/json`.
7. Choose Install App, then select the account and the repos to watch.

A repo without the app still works, but updates only with each refresh.

## Run

```sh
npm run build
npm start
```

Open http://localhost:4000 and choose repos from the Repos menu.

## Run with Docker

`compose.yaml` runs gitboard together with a Cloudflare tunnel for webhooks. Fill in `.env` as above, and choose a tunnel there with `COMPOSE_PROFILES`:

| Value | Public address |
|---|---|
| `quick` | Temporary, no Cloudflare account needed. Find it with `docker compose logs tunnel-quick`. It changes whenever the tunnel restarts, and then the GitHub App's webhook URL needs updating |
| `named` | Permanent. Create a tunnel in Cloudflare's dashboard, put its token in `TUNNEL_TOKEN`, and point its public hostname at `http://gitboard:4001` |

```sh
docker compose up -d --build
```

- The dashboard is published at `HOST` and `PORT` from `.env`. To reach it from other machines, set `HOST` to this machine's internal address rather than `0.0.0.0`.
- The webhook port is published at 4001 on all of this machine's addresses, for use with your own reverse proxy. It accepts only signed deliveries. The tunnel doesn't need it, so if you use only the tunnel, you can remove the `4001:4001` line from `compose.yaml`.
- Never point the tunnel at port 4000: that is the dashboard, which has no login.
- `WEBHOOK_PORT` and `DATA_DIR` are fixed inside the container. The repo selection and the activity database are kept in a Docker volume.

## How it stays current

- **Webhooks** say which item changed. The server then asks GitHub for that item, so a delivery's own contents are never shown.
- **A refresh** every `REFRESH_SECONDS` catches anything webhooks missed. It costs about 2 of your 5,000 hourly GitHub points per repo, more for repos with over 25 open PRs or issues, and slows down to use at most half of what is left.

| Indicator | Meaning |
|---|---|
| connecting | Waiting for GitHub's first answer |
| live | Connected, with no sign of missed webhooks |
| webhooks quiet | A refresh found something no webhook announced. Check the app's recent deliveries on GitHub |
| disconnected | GitHub or the gitboard server can't be reached. Hover for the reason |

## Auto-merge

While something keeps a pull request from being merged, such as a running check or a missing review, Merge is replaced by "Enable auto-merge" if GitHub allows it for that PR. This needs "Allow auto-merge" in the repo's settings. Repos with a merge queue aren't covered. Once it's on, you can cancel it in the same place.

## New activity

A dot marks items that are new or changed since you last opened them. Hover over it to see what happened, such as "2 new comments, failing → ready". Opening the item clears it.

- **What counts:** new items, comments and reviews, and changes to the status or labels. Your own comments don't count, nor do changes that were undone.
- **Existing items start unmarked,** both on first use and when you add a repo. Changes made while gitboard was off are marked when it starts again.
- **Checks in progress** don't count until they finish.
- **Not covered:** comments on lines of code, which gitboard doesn't show. Changes you make on GitHub itself, such as closing an item or setting labels, are marked like anyone else's.

Views are shared by everyone who uses the dashboard, since there is no login. They are stored in `gitboard.db` in `DATA_DIR`. Deleting that file while gitboard is stopped starts over.

## Develop

| Command | Does |
|---|---|
| `npm run dev` | Runs the server and page with live reload, at http://localhost:5173. Needs `PORT=4000`, the default |
| `npm run check` | Type check and unit tests |
| `npm run e2e` | Browser tests. Run `npx playwright install chromium` once first |

Tests use a fake GitHub and never touch real repos.
