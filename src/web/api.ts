import { z } from 'zod'
import {
  ApiError,
  type AutoMergeBody,
  type ChangeBody,
  type CloseBody,
  ClosedPage,
  type CommentBody,
  type DraftBody,
  type EditBody,
  type ItemKind,
  ItemReply,
  type MergeBody,
  Pickers,
  type ReopenBody,
  RepoLists,
  type UpdateBranchBody,
  Uploaded,
} from '../shared/schema.ts'

export class ApiFailure extends Error {
  readonly code: ApiError['code']
  readonly newCommits: number | undefined
  constructor(body: ApiError) {
    super(body.message)
    this.name = 'ApiFailure'
    this.code = body.code
    this.newCommits = body.newCommits
  }
}

async function request<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  let text: string
  try {
    res = await fetch(`/api${path}`, {
      method,
      ...(body instanceof Blob
        ? { headers: { 'content-type': body.type }, body }
        : body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    text = await res.text()
  } catch {
    throw new ApiFailure({ code: 'unavailable', message: "Can't reach the gitboard server" })
  }
  const json = parseJson(text)
  if (!res.ok) {
    throw new ApiFailure(
      ApiError.safeParse(json).data ?? { code: 'unavailable', message: text || `The server replied ${res.status}` },
    )
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw new ApiFailure({ code: 'unavailable', message: 'The server sent something unexpected' })
  return parsed.data
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** `owner/name` as two parts of a path. */
const path = (repo: string) => repo.split('/').map(encodeURIComponent).join('/')
const item = (repo: string, number: number) => `/items/${path(repo)}/${number}`
const act = (repo: string, number: number, action: string, body: unknown) =>
  request(ItemReply, 'POST', `${item(repo, number)}/${action}`, body)

export const api = {
  repos: () => request(RepoLists, 'GET', '/repos'),
  setRepos: async (selected: string[]): Promise<void> => {
    await request(z.undefined(), 'PUT', '/repos', { selected })
  },
  detail: (repo: string, number: number, kind: ItemKind) =>
    request(ItemReply, 'GET', `${item(repo, number)}?kind=${kind}`),
  /** `activityId` is the latest activity the user was shown. */
  viewed: async (repo: string, number: number, activityId: number): Promise<void> => {
    await request(z.undefined(), 'POST', `${item(repo, number)}/viewed`, { activityId })
  },
  closed: (repo: string, kind: ItemKind, after: string | null) => {
    const query = new URLSearchParams({ kind, ...(after !== null && { after }) })
    return request(ClosedPage, 'GET', `/closed/${path(repo)}?${query}`)
  },
  pickers: (repo: string) => request(Pickers, 'GET', `/pickers/${path(repo)}`),
  labels: (repo: string, number: number, body: ChangeBody) => act(repo, number, 'labels', body),
  assignees: (repo: string, number: number, body: ChangeBody) => act(repo, number, 'assignees', body),
  body: (repo: string, number: number, body: EditBody) => act(repo, number, 'body', body),
  comment: (repo: string, number: number, body: CommentBody) => act(repo, number, 'comment', body),
  upload: (repo: string, image: File) =>
    request(Uploaded, 'POST', `/uploads/${path(repo)}?${new URLSearchParams({ name: image.name })}`, image),
  close: (repo: string, number: number, body: CloseBody) => act(repo, number, 'close', body),
  reopen: (repo: string, number: number, body: ReopenBody) => act(repo, number, 'reopen', body),
  draft: (repo: string, number: number, body: DraftBody) => act(repo, number, 'draft', body),
  updateBranch: (repo: string, number: number, body: UpdateBranchBody) => act(repo, number, 'branch', body),
  merge: (repo: string, number: number, body: MergeBody) => act(repo, number, 'merge', body),
  autoMerge: (repo: string, number: number, body: AutoMergeBody) => act(repo, number, 'auto-merge', body),
}
