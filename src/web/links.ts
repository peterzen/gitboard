export const itemUrl = (repo: string, kind: 'pr' | 'issue', number: number) =>
  `https://github.com/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`

export const changesUrl = (repo: string, number: number) => `${itemUrl(repo, 'pr', number)}/files`

export const repoUrl = (repo: string) => `https://github.com/${repo}`
