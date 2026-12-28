import { z } from 'zod'
import { Uploaded } from '../shared/schema.ts'
import { ActionError } from './actions.ts'

// No SVG: opened by itself, it could run scripts as this page.
const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']

/**
 * An image uploaded to an issue or PR. In private repos, GitHub shows these only to
 * signed-in users, so the page can't load them by itself.
 */
export async function fetchAttachment(webUrl: string, token: string, id: string): Promise<Response> {
  let res: Response
  try {
    // GitHub redirects to its file storage. fetch leaves the token out of requests to other hosts.
    res = await fetch(`${webUrl}/user-attachments/assets/${id}`, {
      headers: { authorization: `token ${token}`, 'user-agent': 'gitboard' },
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new ActionError({ code: 'unavailable', message: "Couldn't load the image from GitHub" })
  }
  const type = res.headers.get('content-type')?.split(';')[0]!.trim().toLowerCase() ?? ''
  if (!res.ok || !IMAGES.includes(type)) {
    await res.body?.cancel()
    throw new ActionError({ code: 'not_found', message: 'No such image' })
  }
  // An attachment never changes: a new upload gets a new ID.
  return new Response(res.body, {
    headers: { 'content-type': type, 'cache-control': 'private, max-age=86400, immutable' },
  })
}

/** Uploads an image the way GitHub's own CLI does. An upload can't be undone. */
export async function uploadImage(
  uploadUrl: string | null,
  token: string,
  repositoryId: number,
  image: { name: string; type: string; data: ArrayBuffer },
): Promise<Uploaded> {
  if (!uploadUrl) {
    throw new ActionError({ code: 'rejected', message: "GitHub Enterprise Server doesn't support uploading images" })
  }
  const query = new URLSearchParams({
    name: image.name,
    content_type: image.type,
    repository_id: String(repositoryId),
  })
  let res: Response
  let text: string
  try {
    res = await fetch(`${uploadUrl}/user-attachments/assets?${query}`, {
      method: 'POST',
      headers: {
        authorization: `token ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/octet-stream',
        'user-agent': 'gitboard',
      },
      body: image.data,
      signal: AbortSignal.timeout(60_000),
    })
    text = await res.text()
  } catch {
    throw new ActionError({ code: 'unavailable', message: "Couldn't upload the image to GitHub" })
  }
  const body = parseJson(text)
  if (!res.ok) {
    const reason =
      res.status === 404 // GitHub's answer to a token without write access.
        ? 'uploading needs write access to the repo'
        : res.status === 429
          ? 'too many uploads, try again later'
          : (z.object({ message: z.string() }).safeParse(body).data?.message ?? `GitHub replied ${res.status}`)
    throw new ActionError({ code: 'rejected', message: `Couldn't upload the image: ${reason}` })
  }
  const uploaded = Uploaded.safeParse(body)
  if (!uploaded.success) {
    throw new ActionError({ code: 'unavailable', message: "GitHub didn't return a link to the image" })
  }
  return uploaded.data
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
