# Activity Tracking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remember what the user viewed, and flag PRs and issues that are new or changed since.

**Architecture:** A tracker compares each GitHub load with the last known state in SQLite and appends the differences to an activity log. Flags are computed from the log and a per-item "seen up to" position, then pushed over the existing event stream. The page reports what it showed when an item is opened.

**Tech Stack:** Node 24 `node:sqlite`, Hono, Zod, Vue 3, Vuetify, Vitest, Playwright. All already present.

**Spec:** `docs/superpowers/specs/2026-12-28-activity-tracking-design.md`

## Global Constraints

- No new dependencies. SQLite is `node:sqlite`; the file is `DATA_DIR/gitboard.db`.
- The schema is exactly the SQL in the spec.
- One viewer: no user column.
- Everything crossing a boundary is parsed with Zod.
- A tracking failure must never fail a load, an action or a page request.
- Tests use the fake GitHub and never touch real repos.
- Imports of local files keep their `.ts` extension. Style: no semicolons, single quotes.

## Review Focus

1. **Open item in a background tab:** new activity stays flagged until the tab is visible. (Task 4)
2. **Comment arriving between loading an item and marking it viewed:** stays flagged. (Task 1)
3. **Server off for days, then started:** changes flag once, and items closed meanwhile show closed or merged. (Task 3)
4. **Damaged or unwritable database:** the board still loads. (Tasks 1 and 3)
5. **Webhook during a repo's first load:** the baseline stays quiet. (Task 3)

## Files

| File | Responsibility |
|---|---|
| `src/server/database.ts` (new) | Opens the file, creates the schema, sets a damaged file aside |
| `src/server/tracker.ts` (new) | Compares, records, marks viewed, computes flags. The only file with tracking SQL |
| `src/shared/schema.ts` | `Unread`, `ViewedBody`, `ItemReply`; new fields on items and comments |
| `src/server/queries.ts` | Fetches recent comments, reviews and authorship |
| `src/server/sync.ts`, `board.ts`, `api.ts`, `index.ts` | Feed the tracker, publish flags, accept views |
| `src/web/unread.ts` (new) | Flag lookup and wording |
| `src/web/components/ActivityDot.vue` (new) | The dot |

---

### Task 1: Database and tracker

**Files:** Create `src/server/database.ts`, `src/server/tracker.ts`; modify `src/shared/schema.ts`, `test/items.ts`; test `src/server/database.test.ts`, `src/server/tracker.test.ts`

**Interfaces:**
- Consumes: `prStatus(pr: Pr): PrStatus` from `src/shared/rules.ts`.
- Produces, in `src/shared/schema.ts`:

```ts
// itemFields gains:  own: z.boolean()          (the user opened it)
// Comment gains:     id: z.string(), own: z.boolean()
export const Unread = z.object({
  number: z.number().int(),
  /** The item's latest activity. */
  activityId: z.number().int(),
  created: z.boolean(),
  comments: z.number().int(),
  reviews: z.number().int(),
  status: z.object({ from: z.string(), to: z.string() }).nullable(),
  labels: z.boolean(),
})
```

- Produces, in `src/server/database.ts`: `openDatabase(dataDir: string): DatabaseSync`
- Produces, in `src/server/tracker.ts`:

```ts
export type CommentRef = Pick<Comment, 'id' | 'author' | 'at' | 'reviewState' | 'own'>
export interface Observation { item: Pr | Issue; comments: CommentRef[] }
export interface Tracker {
  /** A full load of the open items. Returns the numbers known as open that are missing from it. */
  observeRepo(repo: string, startedAt: number, seen: Observation[], skip?: Set<number>): number[]
  /** Returns the item's latest activity id, or 0. */
  observeItem(seen: Observation, source: 'board' | 'detail'): number
  forget(repo: string, number: number): void
  markViewed(repo: string, number: number, through: number): void
  unread(repo: string): Unread[]
}
export function createTracker(deps: {
  db: DatabaseSync
  onChange(repo: string, unread: Unread[]): void
  now?: () => number
}): Tracker
```

Decisions:
- `openDatabase` creates the folder, opens the file, sets `PRAGMA journal_mode = WAL`, and creates the schema in a transaction when `PRAGMA user_version` is 0, then sets it to 1. A version above 1 throws `gitboard.db was made by a newer gitboard`. If SQLite reports the file as not a database or corrupt, rename it to `gitboard.db.broken`, delete its `-wal` and `-shm` files, warn, and open a new one. Other errors, such as a full disk, throw.
- Entity keys: repo `api`; PR and issue `api#412`; comment and review the GitHub id. A `CommentRef` is a review when `reviewState` is not null.
- States: repo `{ trackedSince }` as an ISO string, five minutes before `startedAt`; item `{ status, labels }`, with label ids sorted; comments `{}`.
- `observeRepo` on an unknown repo inserts it and saves everything silently. `skip` holds items synced during the load: they count as present but aren't compared.
- An unknown item: created after `trackedSince` → created activity (`at` = `createdAt`). Older, open and from `'board'` or `observeRepo` → status activity from `closed`. Otherwise silent. Its comments follow the comment rule below, except that a silently added item's comments are silent too.
- An unknown comment on a known item: `at` after `trackedSince` → created activity with its author, `own` and `at`; otherwise silent.
- Changed fields have `actor` null, `own` 0 and `at` = `now()`.
- `running` and `checking` are ignored when the saved status is an open one (anything but `closed` or `merged`).
- `markViewed` limits `through` to the item's latest activity, never moves backwards, and always updates `last_viewed_at`. Unknown items are ignored.
- `unread`: when `created` is true, `status` is null and `labels` false. Items with nothing left to report are omitted. Use one query for the whole repo.
- Each observing method runs in one transaction. `onChange` fires after commit: always from `observeRepo`, and from the others when activity or views changed or an item was forgotten.
- No method throws. On an error, roll back, `console.warn`, and return `[]` or `0`.

- [ ] **Step 1:** Add the schema fields. In `test/items.ts`, add `own: false` to `base` and `makeUnread(o: Partial<Unread> = {}): Unread` with defaults `{ number: 88, activityId: 1, created: false, comments: 0, reviews: 0, status: null, labels: false }`. Add `id: 'C_1', own: false` to the comments in `IssueModal.test.ts` and `PrModal.test.ts`.
- [ ] **Step 2: Write the failing database tests**

```ts
it('keeps data between opens', ...)            // insert an entity, close, reopen: still there
it('sets a damaged file aside', ...)           // write 'not a database' ×100 to gitboard.db; opens, and gitboard.db.broken exists
it('refuses a newer database', ...)            // user_version = 2 → toThrow(/newer gitboard/); file untouched
```

- [ ] **Step 3: Write the failing tracker tests.** Use a `:memory:`-like temporary folder through `openDatabase`. `T0` is a fixed time. `see(...items)` calls `observeRepo('api', T0, …)`, and `later(ms)` gives ISO times after `T0`.

```ts
it('starts quiet', () => { see(pr, issue); expect(t.unread('api')).toEqual([]) })
it('records nothing before the first full load', () => {
  expect(t.observeItem(obs(pr), 'board')).toBe(0)
  see(pr); expect(t.unread('api')).toEqual([])
})
it('flags an item created later', () => { /* created: true, status: null */ })
it('flags an old item that turns up open as reopened', () => { /* status: { from: 'closed', to: 'open' } */ })
it('does not flag an old closed item opened from View all', () => { /* source 'detail' → [] */ })
it('says how the status changed', () => { /* failing, then ready → { from: 'failing', to: 'ready' } */ })
it('ignores running and checking after a known status', () => { /* ready, running, ready → [] and no activity rows */ })
it('leaves running for the first result', () => { /* first seen running, then ready → { from: 'running', to: 'ready' } */ })
it('does not flag changes that cancelled out', () => { /* ready, failing, ready → [], with 2 activity rows */ })
it('flags labels by id', () => { /* added → labels: true; only renamed → [] */ })
it('counts new comments and reviews apart', () => { /* comments: 2, reviews: 1 */ })
it('counts a comment seen twice once', ...)
it('records own comments without flagging them', () => { /* own: true → [], one activity row with own = 1 */ })
it('clears flags once viewed, and flags only what comes after', ...)
it('keeps a comment that arrived after the item was loaded', () => {
  const through = t.observeItem(obs(issue, c1), 'detail')
  t.observeItem(obs(issue, c1, c2), 'board')
  t.markViewed('api', 88, through)
  expect(t.unread('api')).toMatchObject([{ comments: 1 }])
})
it('never moves the seen position back or past the latest activity', () => { /* markViewed 999_999, then a new comment → still flagged */ })
it('keeps the first view time and updates the last', ...)
it('returns open items missing from a load, except skipped ones', ...)
it('forgets an item with its comments and views', () => { /* all three tables empty for it */ })
it('keeps its state after reopening the database', ...)
it('warns instead of throwing when the database fails', () => { db.close(); expect(see(pr)).toEqual([]); /* console.warn called */ })
```

- [ ] **Step 4:** Run `npx vitest run src/server/database.test.ts src/server/tracker.test.ts`. Expected: FAIL, modules not found.
- [ ] **Step 5:** Implement `database.ts` and `tracker.ts`.
- [ ] **Step 6:** Run the same command. Expected: PASS. (`npm run typecheck` still fails in `queries.ts` until Task 2.)
- [ ] **Step 7:** Commit: `Add activity database and tracker`

### Task 2: Load comments and authorship from GitHub

**Files:** Modify `src/server/queries.ts`, `test/fake-github.ts`; test `src/server/queries.test.ts`

**Interfaces:**
- Consumes: `Observation`, `CommentRef` from Task 1.
- Produces:

```ts
fetchRepo(...): Promise<{ prs: Pr[]; issues: Issue[]; events: FeedEvent[]; comments: Map<number, CommentRef[]> }>
fetchItem(...): Promise<{ item: Pr | Issue; events: FeedEvent[]; comments: CommentRef[] } | null>
// fetchPrDetail and fetchIssueDetail fill Comment.id and Comment.own
```

Decisions:
- `PrFields` and `IssueFields` gain `viewerDidAuthor`, mapped to `own`.
- New fragments `PrTalk` (`comments(last: 20)` and `reviews(last: 20)`) and `IssueTalk` (`comments(last: 20)`), used only by the open lists of `RepoBoard` and by `Item`. Comments select `id author { login } createdAt viewerDidAuthor`. Reviews select `id author { login } submittedAt state body viewerDidAuthor`.
- The detail queries select `id` and `viewerDidAuthor` too. All of these exist in GitHub's public schema.
- Share the existing filter between detail and board: a review counts only when submitted and not an empty `COMMENTED` one.
- The fake fills missing values when answering: comment id `C_<item>_<index>`, review id `R_<item>_<index>`, and `viewerDidAuthor` = author is `me`. It keeps ids given by a test.

- [ ] **Step 1: Write the failing tests**

```ts
it('loads recent comments and reviews with open items', ...)   // fetchRepo: comments.get(412) has a comment (reviewState null) and an APPROVED review
it('leaves out pending and empty reviews', ...)                // submittedAt null; COMMENTED with body ''
it('knows which items and comments are the user\'s own', ...)  // author 'me' → own: true, on item and comment
it('gives a comment the same id in the board and the detail', ...)
```

- [ ] **Step 2:** Run `npx vitest run src/server/queries.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit: `Load recent comments with the board`

### Task 3: Record activity and publish flags

**Files:** Modify `src/shared/schema.ts`, `src/server/board.ts`, `sync.ts`, `api.ts`, `index.ts`; test `board.test.ts`, `sync.test.ts`, `api.test.ts`

**Interfaces:**
- Consumes: `openDatabase`, `createTracker`, `Tracker` (Task 1); the `comments` results (Task 2).
- Produces:

```ts
// schema.ts
Snapshot gains        unread: z.record(z.string(), z.array(Unread))   // by repo
ServerMessage gains   { type: 'unread', repo: string, items: Unread[] }   // replaces the repo's flags
export const ViewedBody = z.object({ activityId: z.number().int().nonnegative() })
export const ItemReply = z.intersection(Detail, z.object({ activityId: z.number().int() }))
// board.ts
setUnread(repo: string, items: Unread[]): void
// sync.ts and api.ts: createSync and createApi deps gain   tracker: Tracker
// POST /api/items/:repo/:number/viewed  ViewedBody → 204
// Every route that returned a Detail now returns an ItemReply
```

Decisions:
- `setUnread` ignores repos not on the board and unchanged values. `removeRepo` drops the repo's flags.
- `loadRepo` calls `tracker.observeRepo` right after `board.setRepo`, with the items in `synced` as `skip`. It then runs `syncItem` for each returned number, as it already does for `synced`.
- `syncItem` calls `observeItem(…, 'board')`, or `forget` when GitHub no longer has the item.
- In `api.ts`, one helper turns a `Detail` into an `ItemReply` through `observeItem(…, 'detail')`. The GET route and all action routes use it.
- `index.ts` opens the database before listening, connects `onChange` to `board.setUnread`, and closes the database last in `close()`, after `sync.stop()` and both servers. Loads still in flight then only warn.
- `openDatabase` throws only for a newer version's file, and then startup fails with its message. Otherwise it falls back to a temporary database.

- [ ] **Step 1: Write the failing tests**

```ts
// board
it('publishes flags once per change, and drops them with the repo', ...)
// sync
it('flags a comment found by a refresh', ...)              // first refresh quiet; add a comment; refreshAll → comments: 1
it('flags a comment announced by a webhook', ...)          // syncItem → comments: 1
it('stays quiet when a webhook arrives during the first load', ...)  // fake.hold('RepoBoard'); syncItem meanwhile; release → no flags
it('learns that a missing item was merged', ...)           // merged without webhook; refreshAll → status.to 'merged'
it('forgets an item GitHub no longer has', ...)
it('flags what changed while the server was off', ...)     // second tracker and sync on the same database → flagged once, not again on the next refresh
it('still loads the board when the database fails', ...)   // db.close() before refreshAll → items present, repo error null
// api
it('clears a flag when the item is viewed', ...)           // GET → activityId; POST viewed → 204; stream sends unread []
it('refuses a bad position', ...)                          // -1 and 'x' → 400
it('refuses a repo that is not on the board', ...)         // 404
it('returns the position after an action', ...)            // POST comment → activityId > 0, and no flag for the user's own comment
```

- [ ] **Step 2:** Run `npx vitest run src/server`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run check`. Expected: PASS.
- [ ] **Step 5:** Commit: `Record activity and publish flags`

### Task 4: Show flags and report views

**Files:** Create `src/web/unread.ts`, `src/web/components/ActivityDot.vue`; modify `src/web/useBoard.ts`, `useDetail.ts`, `api.ts`, `App.vue`, `components/ItemRow.vue`, `components/FeedList.vue`; test `src/web/unread.test.ts`, `src/web/components/ActivityDot.test.ts`, `useBoard.test.ts`, `useDetail.test.ts`

**Interfaces:**
- Consumes: `Unread`, `ItemReply`, the `unread` message and the viewed route (Task 3).
- Produces:

```ts
// unread.ts
export type UnreadByRepo = Record<string, Unread[]>
export const unreadKey: InjectionKey<Ref<UnreadByRepo>>
export function findUnread(all: UnreadByRepo, repo: string, number: number): Unread | undefined
export function unreadText(u: Unread): string
// useBoard.ts: BoardConnection gains   unread: Ref<UnreadByRepo>
// api.ts: item replies are parsed with ItemReply;   viewed(repo: string, number: number, activityId: number): Promise<void>
// useDetail.ts: detail is Ref<ItemReply | null>; Run's work returns Promise<ItemReply>
// ActivityDot.vue props: { repo: string; number: number }
```

Decisions:
- `App.vue` provides `unread` under `unreadKey`. `ActivityDot` injects it, with an empty default so that other component tests need no setup. It renders nothing without a flag.
- The dot is a small filled circle in the theme's primary color, before the title in `ItemRow` and before "PR" or "Issue" in `FeedList`. It has a `title` and visually hidden text, both `unreadText`. In `ItemRow` it sits above the row's link so that the tooltip works, and clicking it must still open the item.
- `unreadText` joins the parts with `, ` in this order: `New`, `1 new comment` / `2 new comments`, `1 new review` / `2 new reviews`, `failing → ready`, `labels changed`. Status names replace `_` with a space.
- `useDetail` reports a view when a detail is shown and the document is visible: always for the first, then only when `activityId` differs from the last one reported. If hidden, it reports on `visibilitychange`. A failed report is ignored and tried again with the next load.
- `useDetail` also reloads when the item's flag has an `activityId` above the shown detail's. This covers closed items, which aren't on the board.
- The page's snapshot and `unread` messages replace flags as described in Task 3.

- [ ] **Step 1:** In `test/items.ts`, add `makeReply(detail: Detail, activityId = 0): ItemReply`, and use it in tests that mock `api` replies. Add `unread: ref({})` to the `useBoard` mocks, and mock `api.viewed`.
- [ ] **Step 2: Write the failing tests**

```ts
// unread
it.each([
  [{ created: true }, 'New'],
  [{ comments: 1 }, '1 new comment'],
  [{ comments: 2, status: { from: 'failing', to: 'ready' } }, '2 new comments, failing → ready'],
  [{ reviews: 1, labels: true }, '1 new review, labels changed'],
  [{ status: { from: 'review_needed', to: 'merged' } }, 'review needed → merged'],
])('describes %o', (o, text) => expect(unreadText(makeUnread(o))).toBe(text))
// ActivityDot
it('shows nothing without a flag', ...)
it('says what changed', ...)                               // title and text
// useBoard
it('replaces one repo\'s flags', ...)                      // snapshot, then an unread message for api; web's stay
// useDetail
it('reports the first view, then only new activity', ...)  // ids 5, 5, 6 → viewed called with 5, 6
it('waits until the tab is visible', ...)                  // hidden → not called; visibilitychange → called once
it('reloads an open item when newer activity arrives', ...)
it('tries again after a failed report', ...)
```

- [ ] **Step 3:** Run `npx vitest run src/web`. Expected: the new tests FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run `npm run check`. Expected: PASS.
- [ ] **Step 6:** Commit: `Flag items with new activity`

### Task 5: Browser tests and README

**Files:** Modify `e2e/board.spec.ts`, `README.md`

- [ ] **Step 1: Write the browser tests**

```ts
test('flags a new comment until the item is opened')  // start with issue 9; comment as sam + webhook → row shows "1 new comment"; open, close → no dot
test('remembers views after a reload')                // as above, then reload → no dot
test('does not flag your own comment')                // comment through the page, close → no dot
```

- [ ] **Step 2:** Run `npm run e2e`. Expected: PASS. If one fails, fix the cause in the owning file and add a unit test there.
- [ ] **Step 3:** Update the README: the `DATA_DIR` row and the Docker note say it holds the repo selection and activity database. Add a section "New activity" after "How it stays current", covering what flags, that existing items start quiet, and the spec's known limits.
- [ ] **Step 4:** Run `npm run check && npm run e2e`. Expected: PASS.
- [ ] **Step 5:** Commit: `Test and document activity flags`
- [ ] **Step 6: Owner's live check,** on a test repo: comment from another account and watch the dot appear, open the item and watch it clear, then restart the server and confirm it stays clear. Compare the quota use per refresh with the README's "about 2 points per repo" and correct that number if it changed.
