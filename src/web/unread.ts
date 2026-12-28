import type { InjectionKey, Ref } from 'vue'
import type { Unread } from '../shared/schema.ts'

export type UnreadByRepo = Record<string, Unread[]>
/** Provided by the app, so that every row can show its own flag. */
export const unreadKey: InjectionKey<Ref<UnreadByRepo>> = Symbol('unread')

export const findUnread = (all: UnreadByRepo, repo: string, number: number): Unread | undefined =>
  all[repo]?.find(u => u.number === number)

const count = (n: number, what: string) => `${n} new ${what}${n === 1 ? '' : 's'}`
const words = (status: string) => status.replaceAll('_', ' ')

export function unreadText(u: Unread): string {
  return [
    u.created && 'New',
    u.comments > 0 && count(u.comments, 'comment'),
    u.reviews > 0 && count(u.reviews, 'review'),
    u.status && `${words(u.status.from)} → ${words(u.status.to)}`,
    u.labels && 'labels changed',
  ]
    .filter(Boolean)
    .join(', ')
}
