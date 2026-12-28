# Activity tracking: design

Remember what the user has viewed and when, and flag items that changed since, so they can see what needs another look without reopening everything. One model covers PRs, issues, comments, reviews and later types.

Items marked **[call]** were settled by the builder, not discussed.

## Goals

- Flag an item when it is new, its status or labels changed, or it has new comments or reviews.
- Say what changed, not only that something did.
- Survive restarts, and catch what happened while the server was off.
- Add an entity type or a tracked field without changing the schema.

## Non-goals

- Several users. There is one viewer, as in the original design.
- A history of every visit. Only the first and last view times are kept.
- "Mark all as read", notifications, or an activity page.

## Anti-goals

- Flagging everything on first use, or whenever a repo is added.
- Flags for the user's own comments, or for changes that cancelled out.
- A database problem stopping the board from working.

## Approaches

| Approach | Trade-off |
|---|---|
| **Activity log plus a "seen up to" position (chosen)** | Can say what changed, when and by whom. Needs a saved last known state to compare with |
| Only a "last viewed" time, compared with GitHub's `updatedAt` | Smallest, but misses check results and conflicts, and can't say what changed |
| A saved copy of the item per view | Finds every difference, but not when it happened or who commented |

The user chose the first. This replaces "no database" in the original design. The repo selection stays in its JSON file.

## Model

SQLite through Node's built-in `node:sqlite`, in `DATA_DIR/gitboard.db`. No new dependency.

```sql
CREATE TABLE entity (          -- anything trackable
  id        INTEGER PRIMARY KEY,
  type      TEXT NOT NULL,     -- repo, pr, issue, comment, review
  key       TEXT NOT NULL,     -- 'api', 'api#412', or GitHub's id
  parent_id INTEGER REFERENCES entity(id) ON DELETE CASCADE,
  state     TEXT NOT NULL,     -- JSON: last known tracked fields
  UNIQUE (type, key)
);
CREATE INDEX entity_parent ON entity (parent_id);
CREATE TABLE activity (        -- what happened, append-only
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  field     TEXT,              -- status, labels; null = created
  old_value TEXT,              -- JSON
  new_value TEXT,              -- JSON
  actor     TEXT,              -- null if unknown
  own       INTEGER NOT NULL DEFAULT 0,  -- 1 = done by the user
  at        TEXT NOT NULL
);
CREATE INDEX activity_entity ON activity (entity_id, id);
CREATE TABLE view (            -- what the user has seen
  entity_id        INTEGER PRIMARY KEY REFERENCES entity(id) ON DELETE CASCADE,
  first_viewed_at  TEXT NOT NULL,
  last_viewed_at   TEXT NOT NULL,
  seen_activity_id INTEGER NOT NULL
);
```

Added since the user approved the model **[call]**: the `own` column, which keeps the user's own comments in the history without flagging them; the `entity_parent` index; and `repo` as an entity type, whose state records when tracking of that repo began.

Parents: repo → PR or issue → comment or review.

## Rules

- **Starting quiet:** a repo's first full load saves states and records no activity. Until then, nothing in that repo is recorded.
- **New:** an unknown item or comment created after tracking began is recorded as created. An unknown older item that turns up open was reopened, so it is recorded as a status change from closed.
- **Changed:** a tracked field that differs from the saved state is recorded with its old and new values.
- **Flagged:** an item is flagged when it, or its comments and reviews, have activity above `seen_activity_id` that is not the user's own. Of several changes to one field, only the first old value and last new value count. If they are equal, the field doesn't flag.
- **Viewed:** opening an item marks everything up to the activity it was shown with. The page sends that position back, so something arriving in between stays flagged. A page in a background tab marks nothing until it is looked at.
- **Actions in gitboard** are recorded as the user's own, limited to the field the action changes. They don't flag even if the item is closed before the action finishes.

**[call]** Tracked fields:

- `status`: for PRs, what the board shows (such as `failing` or `ready`), or `closed` or `merged`; for issues, `open` or `closed`. `running` and `checking` pass by themselves, so they don't replace a known open status. Nor is a conflict considered gone while GitHub is still working out whether the PR can merge.
- `labels`: label ids, so renaming a label doesn't flag every item that has it.

**[call]** Items that left the open list without a webhook are looked up one by one, to learn whether they were closed or merged. Items that no longer exist are forgotten. Unselecting a repo keeps its data, so selecting it again flags what happened meanwhile.

**[call]** An unreadable database is set aside as `gitboard.db.broken` and tracking starts over, with a warning in the log. If the file can't be opened or written, tracking lasts until the next restart. If the database fails later, the board keeps working without new flags. Only a file from a newer gitboard stops startup.

## On the page

A dot before the title in repo cards, View all and the feed. Its tooltip and screen reader text say what changed: `2 new comments, failing → ready`.

## Known limits

- Status and label changes the user makes on GitHub itself are flagged, because comparing states doesn't show who made them.
- Comments inside a code review are not counted, because gitboard doesn't show them.
- Each refresh reads the latest 20 comments and 20 reviews per item. If more arrive between two refreshes, the count is low until the item is opened.
