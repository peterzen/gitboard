import { z } from 'zod'
import { mergeGate } from '../shared/rules.ts'
import type { ApiError, ChangeBody, CloseBody, CommentBody, Detail, DraftBody, EditBody, ItemKind, MergeBody, UpdateBranchBody } from '../shared/schema.ts'
import { type GitHub, GitHubError } from './github.ts'
import { fetchIssueDetail, fetchPrDetail } from './queries.ts'
import type { Sync } from './sync.ts'

/** A refusal the page can explain to the user. */
export class ActionError extends Error {
  constructor(readonly body: ApiError) {
    super(body.message)
  }
}

export interface Actions {
  detail(repo: string, number: number, kind: ItemKind): Promise<Detail>
  labels(repo: string, number: number, body: ChangeBody): Promise<Detail>
  assignees(repo: string, number: number, body: ChangeBody): Promise<Detail>
  body(repo: string, number: number, body: EditBody): Promise<Detail>
  comment(repo: string, number: number, body: CommentBody): Promise<Detail>
  close(repo: string, number: number, body: CloseBody): Promise<Detail>
  reopen(repo: string, number: number, kind: ItemKind): Promise<Detail>
  draft(repo: string, number: number, body: DraftBody): Promise<Detail>
  updateBranch(repo: string, number: number, body: UpdateBranchBody): Promise<Detail>
  merge(repo: string, number: number, body: MergeBody): Promise<Detail>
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
} as const

export function createActions({ gh, org, sync }: { gh: GitHub; org: string; sync: Sync }): Actions {
  const mutate = (name: keyof typeof INPUT_TYPES, input: Record<string, unknown>) =>
    gh.query(
      z.unknown(),
      `mutation ${name}($input: ${INPUT_TYPES[name]}!) { ${name}(input: $input) { clientMutationId } }`,
      { input },
    )

  const detail = (repo: string, number: number, kind: ItemKind): Promise<Detail> =>
    kind === 'pr' ? fetchPrDetail(gh, org, repo, number) : fetchIssueDetail(gh, org, repo, number)

  /** Runs the change, brings the board up to date, and returns the result. */
  async function change(repo: string, number: number, kind: ItemKind, work: (id: string, current: Detail) => Promise<unknown>) {
    const current = await detail(repo, number, kind)
    try {
      await work(current.id, current)
    } finally {
      // Even a failed change may have been partly applied.
      await sync.syncItem(repo, number)
    }
    return detail(repo, number, kind).catch(() => {
      throw new ActionError({
        code: 'unavailable',
        message: "Done on GitHub, but the result couldn't be loaded. It will show up here shortly.",
      })
    })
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
      change(repo, number, kind, async id => {
        if (add.length) await mutate('addLabelsToLabelable', { labelableId: id, labelIds: add })
        if (remove.length) await mutate('removeLabelsFromLabelable', { labelableId: id, labelIds: remove })
      }),

    assignees: (repo, number, { kind, add, remove }) =>
      change(repo, number, kind, async id => {
        if (add.length) await mutate('addAssigneesToAssignable', { assignableId: id, assigneeIds: add })
        if (remove.length) await mutate('removeAssigneesFromAssignable', { assignableId: id, assigneeIds: remove })
      }),

    body: (repo, number, { kind, body, was }) =>
      change(repo, number, kind, async (id, current) => {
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
      change(repo, number, kind, id => mutate('addComment', { subjectId: id, body })),

    close: (repo, number, body) =>
      change(repo, number, body.kind, async id => {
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
      change(repo, number, kind, id =>
        kind === 'pr' ? mutate('reopenPullRequest', { pullRequestId: id }) : mutate('reopenIssue', { issueId: id }),
      ),

    draft: (repo, number, { draft }) =>
      change(repo, number, 'pr', id =>
        mutate(draft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview', { pullRequestId: id }),
      ),

    updateBranch: (repo, number, { method, headOid }) =>
      change(repo, number, 'pr', async (id, current) => {
        // A rebase rewrites the branch, so it must be the one the user saw.
        if (current.kind !== 'pr' || current.headOid !== headOid) {
          throw new ActionError({ code: 'head_moved', message: 'The branch changed since you opened this.' })
        }
        await mutate('updatePullRequestBranch', { pullRequestId: id, expectedHeadOid: headOid, updateMethod: method })
      }),

    async merge(repo, number, { method, headOid, baseRef, commitCount }) {
      const pr = await fetchPrDetail(gh, org, repo, number)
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
      // Checked here, not only on the page: GitHub may let an admin's token skip branch rules.
      const gate = mergeGate(pr)
      if (!gate.allowed) throw new ActionError({ code: 'blocked', message: gate.reason! })
      if (!pr.mergeMethods.includes(method)) {
        throw new ActionError({ code: 'blocked', message: "This repo doesn't allow that merge method" })
      }
      try {
        return await change(repo, number, 'pr', id =>
          mutate('mergePullRequest', { pullRequestId: id, expectedHeadOid: headOid, mergeMethod: method }),
        )
      } catch (e) {
        if (e instanceof GitHubError && /head branch was modified|expected head/i.test(e.message)) {
          throw new ActionError({ code: 'head_moved', message: 'The branch changed since you opened this.' })
        }
        throw e
      }
    },
  }
}
