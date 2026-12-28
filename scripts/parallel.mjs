// Runs npm scripts at the same time. Fails if any of them fails.
import { spawn } from 'node:child_process'

const codes = await Promise.all(
  process.argv.slice(2).map(
    name =>
      new Promise(resolve => {
        const child = spawn('npm', ['run', '--silent', name], { stdio: 'inherit' })
        child.on('exit', code => {
          if (code !== 0) console.error(`${name} failed`)
          resolve(code ?? 1)
        })
      }),
  ),
)
process.exit(codes.some(c => c !== 0) ? 1 : 0)
