# gitboard: design

Date: 2026-12-28. Status: draft for owner approval.

Items marked **[call]** were chosen by the author, not stated by the owner.

## Intent

A one-page dashboard giving a single developer a near-real-time view of what is happening across a selected set of GitHub repos in one org, with a few quick actions on issues and PRs. It is a proof of concept running on an internal network.

## Goals

- See PR and issue activity within seconds of GitHub delivering it.
- See the state of every selected repo at a glance.
- Open an issue to comment, edit its description, set tags, set assignees, or close it. Open a PR to comment, edit its description or merge it.
- Reach a PR's changes tab on GitHub in one click.

## Non-goals

- Login, multiple users, multiple orgs.
- Code review in the app: no diff viewer, no approve action. Review happens elsewhere.
- Creating issues, writing reviews, editing or deleting comments, bulk actions, notifications, charts, long-term history.
- Merging in repos that require a merge queue; link to GitHub instead.

## Anti-goals

- Looking live when the data is stale.
- Merging commits the user has not been shown.

## Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| Fast polling (GraphQL about every 5s) | No GitHub setup; uses shared quota; always a few seconds behind | Rejected once a public address was available |
| Org webhook | One short form; org owner only; sends every repo's events | Viable, not chosen |
| **GitHub App webhook plus slow refresh** | Longer setup form; repos chosen at install; read-only event access | **Chosen by the owner** |

GitHub's events API was ruled out as a feed source: its documented delay is 30 seconds to 6 hours.

## Decided by the owner

- GitHub App for webhooks.
- GitHub token supplied in `.env`. No authentication in the app.
- Single user, internal network; a public address for webhook delivery is acceptable.
- Stack: Vite, Vue, Vuetify, Zod.
- No delete-branch option on merge; GitHub deletes branches automatically. (This relies on each repo's "Automatically delete head branches" setting.)
- The PR detail has a direct link to the PR's changes tab.
- The wireframes below.

## Architecture

```
GitHub App --webhook--> [public path: POST /webhook] --+
                                                       v
GitHub GraphQL/REST <--.env token-- TypeScript server (in-memory state)
                                                       |
                                     SSE + JSON API    v
                                               Vue page (internal only)
```

- **Server [call]:** one small Node + TypeScript process. It holds the token, receives webhooks, keeps state in memory, serves the built page and pushes changes to it with server-sent events. HTTP library is the builder's choice.
- **Page:** Vue 3 (Composition API, TypeScript), Vuetify components, built with Vite.
- **Zod:** schemas shared by server and page. Validate environment variables, webhook payloads (only the fields used), GitHub responses, action requests and pushed messages. A payload that fails validation is logged and triggers a refresh of that repo rather than crashing.
- **Persistence [call]:** no database. The repo selection is saved to a small JSON file on the server. The feed is rebuilt at startup.

### Data flow

1. **Startup:** GraphQL loads open PRs and issues for the selected repos and the last 24 hours of feed events.
2. **Webhook:** verify the signature, reply within 10 seconds, ignore repeated `X-GitHub-Delivery` IDs and unselected repos, add the feed event, then re-query the affected PR or issue. Re-querying makes out-of-order delivery harmless and supplies the overall check status and review decision, which the documented payloads do not include.
3. **Refresh:** every 60 seconds by default (`REFRESH_SECONDS`), re-query all selected repos and correct any drift. Missed events found this way are added to the feed with GitHub's timestamps. Slow down when remaining API quota is low.
4. **Push:** changes go to the page over SSE. On reconnect the page receives a full snapshot.

Feed events are deduplicated by repo, item, kind and GitHub timestamp, so a webhook and a refresh never produce two lines for one event. Check events that carry no PR reference (as with forks) are matched by head commit SHA.

### Scale

Sized for up to about 20 selected repos **[call]**. Queries paginate, so larger repos still load fully; with many more repos the refresh interval lengthens to protect quota.

### GitHub App

- Repository permissions, read-only: Pull requests, Issues, Checks, Commit statuses.
- Events: `pull_request`, `pull_request_review`, `issues`, `issue_comment`, `check_run`, `check_suite`, `status`.
- Installed on the chosen repos. The app only delivers webhooks. All reads and actions use the `.env` token, so actions appear under the owner's name.

### Configuration (`.env`)

| Variable | Purpose |
|---|---|
| `GITHUB_TOKEN` | Reads and actions. Classic token with `repo` and `read:org` scopes **[call]**: GitHub documents that fine-grained tokens cannot call the Checks API. The account needs write access to the repos |
| `GITHUB_ORG` | The org |
| `GITHUB_WEBHOOK_SECRET` | Verifies webhook signatures |
| `PORT`, `HOST` | Dashboard listener |
| `ALLOWED_HOSTS` | Names the dashboard may be opened by; defaults to local only |
| `REFRESH_SECONDS` | Backup refresh interval; default 60, minimum 10 |
| `WEBHOOK_PORT` | Separate listener serving only `/webhook` |

`.env` is git-ignored; an `.env.example` is committed. The server refuses to start, with a clear message, if a required value is missing.

### Network and safety

- Webhooks use their own listener, so only that port needs public exposure. How it is exposed (reverse proxy or tunnel) is a deployment choice.
- Anyone who can reach the dashboard can act as the token's owner. This is accepted for the proof of concept and stated in the README.
- Action requests must be JSON and pass `Origin` and `Host` checks, so other websites cannot trigger them.
- The token is never sent to the page or logged. Markdown from GitHub is sanitized before display.

## UX

### Main view

```
gitboard · my-org    [Repos ▾] [! Needs attention 3]    ● live · 3s ago
───────────────────────────────────────────────────────────────────────
FEED         [All ▾] │ api          4 PRs  11 issues  [View all]
                     │   PR  #412 Fix auth       ✗ checks failing     ↗
12:04 api            │   PR  #409 Bump deps      ✓ ready to merge     ↗
 PR #412 opened @ana │   ISS #88  Login loops    bug, auth
12:01 web            │ ─────────────────────────────────────────────────
 #71 closed @sam     │ web          2 PRs  7 issues   [View all]
11:58 api            │   PR  #98  New nav        ● changes requested  ↗
 PR #407 merged @ana │   PR  #95  Dark mode      ○ draft              ↗
```

Repo cards form a responsive grid (stacked above only to fit the text).

- **Feed:** newest first. PR opened, merged, closed, reopened; issue opened, closed, reopened. Filterable by repo. Capped at 500 lines **[call]**.
- **Cards:** open counts plus the 3 most recently updated PRs and 3 issues **[call]**. A caret expands a card to 15 of each. Ordered by repo name, so cards never move.
- **PR status shown,** first match wins **[call]**: draft, conflicts, checks failing (any check, required or not), changes requested, checks running, ready to merge (GitHub would accept the merge now), review needed, blocked (any other reason).
- **Needs attention:** filters to PRs with failing checks, changes requested, or ready to merge.
- **Clicks:** a row or feed line opens its modal; ↗ on a PR row opens the changes tab.
- **Repos menu:** lists the org repos the token can see, with the selection remembered. The GitHub App must also be installed on a repo for live events; a selected repo without it still updates on the 60-second refresh.
- **Connection indicator:** "live"; "webhooks quiet, refreshing every minute" when a refresh finds a missed event (see below); "disconnected" when the page loses the server or the server loses GitHub. Always shows data age.
- **Missed event rule [call]:** counts only feed-type events, only in repos that have delivered a webhook since the server started, and only if no webhook arrives within 15 seconds of the refresh finding it. The next valid webhook clears the warning. "Live" therefore means "connected, with no sign of missed webhooks"; a webhook outage while nothing changes is not detectable this way.
- Loading, no repos selected, and no open items each have their own state.

### View all

```
api                                                        GitHub ↗   ✕
[PRs 4] [Issues 11]     Search: [____________]    Tag [▾]  Assignee [▾]
───────────────────────────────────────────────────────────────────────
#412  Fix auth       @ana   2h    ✗ checks failing                    ↗
#409  Bump deps      @bot   1d    ✓ ready to merge                    ↗
```

Shows open items, with a switch to closed and merged ones, whose titles are crossed out. Those are fetched on demand, 50 at a time, most recently updated first. Search covers title, number and author **[call]**, and for closed items only those loaded so far, which the page says.

### PR detail

```
api #412 · Fix auth                 OPEN                   GitHub ↗   ✕
fix-auth → main · @ana · 2h ago
[ Review changes ↗ ]  6 files  +120 −34
───────────────────────────────────────────────────────────────────────
Description                              │ Checks     ✗ 1 failed, 11 ok
 Fixes the Safari redirect loop...       │   ✗ e2e-safari ↗
                                         │ Reviews    ✓ 1 approved
Activity                                 │ Conflicts  none
 @sam approved · 1h                      │ Tags       auth         [✎]
 @ana commented · 40m                    │ Assignees  @ana         [✎]
                                         │ Issue      #88
───────────────────────────────────────────────────────────────────────
Blocked: a required check failed     [Close PR]  [Squash and merge ▾]
                                                  (disabled)
```

"Review changes" opens `https://github.com/{org}/{repo}/pull/{number}/files` in a new tab.

### Merge confirmation

```
Squash and merge #409 into main?
Last commit: a1b2c3d "Bump deps" · 1d ago
                                             [Cancel]  [Confirm merge]
───────────────────────────────────────────────────────────────────────
If commits arrive first:
! 2 new commits since you opened this.  [Review changes ↗]  [Refresh]
```

- Only merge methods the repo allows are offered.
- Merging follows GitHub's rules **[call]**: enabled whenever GitHub would accept a normal merge. A failing optional check shows a warning in the confirmation but does not block. An approval is needed only if the repo requires one.
- When merging is blocked, the button is disabled and the reason is shown. Admin bypass of branch rules is not offered; use GitHub for that.
- The merge request includes the head SHA and target branch as they were when the user opened the PR. If either changed since, even before the merge dialog was opened, merging stops until the user refreshes.
- Unfinished checks are listed with a colored dot, as on GitHub: red for failed, amber for running.
- The action bar is tinted green when the PR can merge and amber when it can't, with no tint while GitHub is checking or once the PR is closed.
- A split button changes the PR's status: a draft offers Ready for review, then Close; any other open PR offers Close, then Convert to draft. As with the other split buttons, the menu only picks what the button does.
- When the branch is out of date with its base, a split button beside the reason updates it with a merge commit (the default) or a rebase, as on GitHub. It is refused if the branch changed from the commit shown.
- GitHub computes mergeability lazily; while unknown, show "checking" and re-query.

### Issue detail

```
api #88 · Login loops on Safari     OPEN                   GitHub ↗   ✕
@ana · opened 2d ago
───────────────────────────────────────────────────────────────────────
Description                              │ Tags       bug, auth    [✎]
 After login, Safari redirects...        │   [x] bug  [x] auth  [ ] ui
                                         │ Assignees  @peterzen    [✎]
Comments (4)                             │ Linked PR  #412
 @sam · 1d  Same on iOS...               │
───────────────────────────────────────────────────────────────────────
                                                             [Close ▾]
                         Completed / Not planned / Duplicate of #___
```

Tag picker shown open. Opening a picker focuses its search, and lists what is already selected first. Tags are the repo's existing GitHub labels.

### Shared modal behavior

- The side list (tags, assignees and, for PRs, checks, reviews and conflicts) stays in view while the rest scrolls. On narrow screens it comes first. Each label sits above its value.
- Closed issues and closed, unmerged PRs show **Reopen**.
- Edits apply to the latest state: send labels and assignees as additions and removals, never as a full replacement, so someone else's change is not overwritten.
- Images uploaded to GitHub are fetched by the server with its token, because private repos hide them from the page. The page can ask only for an attachment ID, and only raster images are passed on.
- Images pasted into a comment or description are uploaded at once, as on GitHub, through the service GitHub's own CLI uses. An upload can't be undone, even if the text is never saved.
- Descriptions are edited as Markdown source. A save is refused if the description changed on GitHub since editing started, until the user has seen the new text and chosen to replace it.
- The modal updates live without discarding a half-made edit.
- Actions show pending, then success or GitHub's actual error. Nothing is shown as done before GitHub confirms it.
- Each modal has its own URL. Esc closes it.
- Descriptions and comments render as sanitized Markdown, with the latest 50 comments and a link to GitHub for more **[call]**.

## Testing

- Unit: signature check, deduplication, out-of-order events, PR status rules, schemas.
- Server integration against a fake GitHub: startup load, webhook to push, missed event recovered by refresh, each action's success and failure, merge rejected after a new commit.
- Page: component tests for modals and connection states, plus one browser test from webhook to visible feed line.
- No automated test touches real repos.

## Done when

- With a real app installed on a test repo, opening a PR on GitHub shows it in the feed and card without a page reload.
- With webhooks stopped, the same change appears within about a minute and the indicator says so.
- Each action works from its modal and is visible on GitHub.
- The README covers creating the app, exposing the webhook port, `.env`, and running it.

## Left to the builder

HTTP library, GitHub client library, file layout, Vuetify theme and visual details, exact quota back-off thresholds.
