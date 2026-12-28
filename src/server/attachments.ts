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
