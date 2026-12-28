export const itemUrl = (org: string, repo: string, kind: 'pr' | 'issue', number: number) =>
  `https://github.com/${org}/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`

export const changesUrl = (org: string, repo: string, number: number) => `${itemUrl(org, repo, 'pr', number)}/files`

export const repoUrl = (org: string, repo: string) => `https://github.com/${org}/${repo}`
