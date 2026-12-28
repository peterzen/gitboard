import { z } from 'zod'
import { canAutoMerge, mergeGate, NO_AUTO_MERGE } from '../shared/rules.ts'
import type { ApiError, AutoMergeBody, ChangeBody, CloseBody, CommentBody, Detail, DraftBody, EditBody, ItemKind, ItemReply, MergeBody, PrDetail, UpdateBranchBody } from '../shared/schema.ts'
import { type GitHub, GitHubError } from './github.ts'
import { fetchIssueDetail, fetchPrDetail } from './queries.ts'
import type { Sync } from './sync.ts'
import type { TrackedField, Tracker } from './tracker.ts'

/** A refusal the page can explain to the user. */
export class ActionError extends Error {
  constructor(readonly body: ApiError) {
    super(body.message)
  }
}

export interface Actions {
  detail(repo: string, number: number, kind: ItemKind): Promise<ItemReply>
  labels(repo: string, number: number, body: ChangeBody): Promise<ItemReply>
  assignees(repo: string, number: number, body: ChangeBody): Promise<ItemReply>
  body(repo: string, number: number, body: EditBody): Promise<ItemReply>
  comment(repo: string, number: number, body: CommentBody): Promise<ItemReply>
  close(repo: string, number: number, body: CloseBody): Promise<ItemReply>
  reopen(repo: string, number: number, kind: ItemKind): Promise<ItemReply>
  draft(repo: string, number: number, body: DraftBody): Promise<ItemReply>
  updateBranch(repo: string, number: number, body: UpdateBranchBody): Promise<ItemReply>
  merge(repo: string, number: number, body: MergeBody): Promise<ItemReply>
  autoMerge(repo: string, number: number, body: AutoMergeBody): Promise<ItemReply>
}

const INPUT_TYPES = {
  addLabelsToLabelable: 'AddLabelsToLabelableInput',
  removeLabelsFromLabelable: 'RemoveLabelsFromLabelableInput',
  addAssigneesToAssignable: 'AddAssigneesToAssignableInput',
  removeAssigneesFromAssignable: 'RemoveAssigneesFromAssignableInput',
  addComment: 'AddCommentInput',
  updateIssue: 'UpdateIssueInput',
  updatePullRequest: 'UpdatePullRequestInput',
  closeIssue: 'CloseIssueInput',
  reopenIssue: 'ReopenIssueInput',
  closePullRequest: 'ClosePullRequestInput',
  reopenPullRequest: 'ReopenPullRequestInput',
  convertPullRequestToDraft: 'ConvertPullRequestToDraftInput',
  markPullRequestReadyForReview: 'MarkPullRequestReadyForReviewInput',
  updatePullRequestBranch: 'UpdatePullRequestBranchInput',
  mergePullRequest: 'MergePullRequestInput',
  enablePullRequestAutoMerge: 'EnablePullRequestAutoMergeInput',
  disablePullRequestAutoMerge: 'DisablePullRequestAutoMergeInput',
} as const

export function createActions(deps: { gh: GitHub; org: string; sync: Sync; tracker: Tracker }): Actions {
  const { gh, org, sync, tracker } = deps
  const mutate = (name: keyof typeof INPUT_TYPES, input: Record<string, unknown>) =>
    gh.query(
      z.unknown(),
      `mutation ${name}($input: ${INPUT_TYPES[name]}!) { ${name}(input: $input) { clientMutationId } }`,
      { input },
    )

  async function detail(repo: string, number: number, kind: ItemKind): Promise<ItemReply> {
    const before = tracker.latest(repo, number)
    const loaded = await (kind === 'pr' ? fetchPrDetail(gh, org, repo, number) : fetchIssueDetail(gh, org, repo, number))
    const activityId = tracker.observeItem({ item: loaded, comments: loaded.comments }, 'detail', before)
    return { ...loaded, activityId }
  }

  /**
   * Runs the change, brings the board up to date, and returns the result.
   * `field` is what the change affects, so that it isn't flagged as news.
   */
  async function change(
    repo: string,
    number: number,
    kind: ItemKind,
    field: TrackedField | null,
    work: (id: string, current: Detail) => Promise<unknown>,
  ) {
    const current = await detail(repo, number, kind)
    const before = tracker.latest(repo, number)
    const claim = () => {
      if (field) tracker.claim(repo, number, before, field)
    }
    try {
      await work(current.id, current)
    } finally {
      // Even a failed change may have been partly applied.
      await sync.syncItem(repo, number)
    }
    claim()
    const result = await detail(repo, number, kind).catch(() => {
      throw new ActionError({
        code: 'unavailable',
        message: "Done on GitHub, but the result couldn't be loaded. It will show up here shortly.",
      })
    })
    // Recorded only now if the sync above failed.
    claim()
    return result
  }

  async function duplicateId(repo: string, number: number, duplicateOf: number): Promise<string> {
    if (duplicateOf === number) {
      throw new ActionError({ code: 'rejected', message: "An issue can't be a duplicate of itself" })
    }
    try {
      return (await fetchIssueDetail(gh, org, repo, duplicateOf)).id
    } catch (e) {
      if (e instanceof GitHubError && e.kind === 'not_found') {
        throw new ActionError({ code: 'rejected', message: `Issue #${duplicateOf} doesn't exist in ${repo}` })
      }
      throw e
    }
  }

  return {
    detail,

    labels: (repo, number, { kind, add, remove }) =>
      change(repo, number, kind, 'labels', async id => {
        if (add.length) await mutate('addLabelsToLabelable', { labelableId: id, labelIds: add })
        if (remove.length) await mutate('removeLabelsFromLabelable', { labelableId: id, labelIds: remove })
      }),

    assignees: (repo, number, { kind, add, remove }) =>
      change(repo, number, kind, null, async id => {
        if (add.length) await mutate('addAssigneesToAssignable', { assignableId: id, assigneeIds: add })
        if (remove.length) await mutate('removeAssigneesFromAssignable', { assignableId: id, assigneeIds: remove })
      }),

    body: (repo, number, { kind, body, was }) =>
      change(repo, number, kind, null, async (id, current) => {
        if (current.body === body) return
        if (current.body !== was) {
          throw new ActionError({
            code: 'body_changed',
            message: 'The description changed on GitHub since you started editing.',
          })
        }
        if (kind === 'pr') await mutate('updatePullRequest', { pullRequestId: id, body })
        else await mutate('updateIssue', { id, body })
      }),

    comment: (repo, number, { kind, body }) =>
      change(repo, number, kind, null, id => mutate('addComment', { subjectId: id, body })),

    close: (repo, number, body) =>
      change(repo, number, body.kind, 'status', async id => {
        if (body.kind === 'pr') return mutate('closePullRequest', { pullRequestId: id })
        const duplicateIssueId =
          body.reason === 'DUPLICATE' ? await duplicateId(repo, number, body.duplicateOf) : undefined
        return mutate('closeIssue', {
          issueId: id,
          stateReason: body.reason,
          ...(duplicateIssueId && { duplicateIssueId }),
        })
      }),

    reopen: (repo, number, kind) =>
      change(repo, number, kind, 'status', id =>
        kind === 'pr' ? mutate('reopenPullRequest', { pullRequestId: id }) : mutate('reopenIssue', { issueId: id }),
      ),

    draft: (repo, number, { draft }) =>
      change(repo, number, 'pr', 'status', id =>
        mutate(draft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview', { pullRequestId: id }),
      ),

    updateBranch: (repo, number, { method, headOid }) =>
      change(repo, number, 'pr', 'status', async (id, current) => {
        // A rebase rewrites the branch, so it must be the one the user saw.
        if (current.kind !== 'pr' || current.headOid !== headOid) {
          throw new ActionError({ code: 'head_moved', message: 'The branch changed since you opened this.' })
        }
        await mutate('updatePullRequestBranch', { pullRequestId: id, expectedHeadOid: headOid, updateMethod: method })
      }),

    async merge(repo, number, body) {
      const pr = await fetchPrDetail(gh, org, repo, number)
      checkSeen(pr, body)
      // Checked here, not only on the page: GitHub may let an admin's token skip branch rules.
      const gate = mergeGate(pr)
      if (!gate.allowed) throw new ActionError({ code: 'blocked', message: gate.reason! })
      checkMethod(pr, body)
      return change(repo, number, 'pr', 'status', id =>
        mutate('mergePullRequest', { pullRequestId: id, expectedHeadOid: body.headOid, mergeMethod: body.method }),
      ).catch(explainMoved)
    },

    async autoMerge(repo, number, body) {
      if (!body.enabled) {
        return change(repo, number, 'pr', null, id => mutate('disablePullRequestAutoMerge', { pullRequestId: id }))
      }
      const pr = await fetchPrDetail(gh, org, repo, number)
      checkSeen(pr, body)
      if (!canAutoMerge(pr)) throw new ActionError({ code: 'blocked', message: NO_AUTO_MERGE })
      checkMethod(pr, body)
      return change(repo, number, 'pr', null, id =>
        mutate('enablePullRequestAutoMerge', { pullRequestId: id, expectedHeadOid: body.headOid, mergeMethod: body.method }),
      ).catch(explainMoved)
    },
  }
}

/** The PR must still be what the user was looking at. */
function checkSeen(pr: PrDetail, { headOid, baseRef, commitCount }: MergeBody) {
  if (pr.headOid !== headOid) {
    throw new ActionError({
      code: 'head_moved',
      message: 'The branch changed since you opened this.',
      newCommits: Math.max(0, pr.commitCount - commitCount),
    })
  }
  // GitHub can retarget a PR by itself, such as when its base branch is deleted.
  if (pr.baseRef !== baseRef) {
    throw new ActionError({ code: 'head_moved', message: `This PR now targets ${pr.baseRef} instead of ${baseRef}.` })
  }
}

function checkMethod(pr: PrDetail, { method }: MergeBody) {
  if (!pr.mergeMethods.includes(method)) {
    throw new ActionError({ code: 'blocked', message: "This repo doesn't allow that merge method" })
  }
}

/** For commits that arrive after `checkSeen`, which GitHub itself refuses. */
function explainMoved(e: unknown): never {
  if (e instanceof GitHubError && /head branch was modified|expected head/i.test(e.message)) {
    throw new ActionError({ code: 'head_moved', message: 'The branch changed since you opened this.' })
  }
  throw e
}
