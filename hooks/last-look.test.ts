import { expect, mock, test } from 'claude-code/testing'

import type { On } from 'claude-code'

import { exitOf, inLine, inLog } from './find'

const KEY = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_')
const LOG = (line: string, author = 'Bagmade <hi@example.com>') => `\u00010123456789\n${author}\n${author}\nTidy up\n\ndiff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -3,0 +4,2 @@\n+const ok = 1\n+${line}\n`

test('it knows which commands make things public', () => {
  for (const line of ['git push', 'git add . && git commit -m "x" && git push -q origin main', 'git -c a=b -C ../site push', 'npm publish --access public', 'gh repo create me/x --public --source . --push', 'gh gist create notes.md', 'gh pr create --title "hi" --body "there"', '"C:/Program Files/Git/cmd/git.exe" push'])
    expect(exitOf(line) !== undefined).toBe(true)
  for (const line of ['git status', 'git push --dry-run', 'git commit -m "git push later"', 'echo "npm publish"', 'npm publish --dry-run', 'gh pr list', 'git stash push'])
    expect(exitOf(line)).toBe(undefined)
  expect(exitOf('cd ../site && git push')?.folder).toBe('../site')
  expect(exitOf('git -C ../site push')?.folder).toBe('../site')
})

test('it finds private words, home folders and keys, and leaves the rest', () => {
  expect(inLine('Made in Rivertown', ['rivertown'], 'sam')).toEqual(['your private word ri*******'])
  expect(inLine('Rivertownship', ['rivertown'], 'sam')).toEqual([])
  expect(inLine('C:\\Users\\Sam\\code', [], 'sam')).toEqual(["your home folder's name"])
  expect(inLine('/home/runner/work', [], 'runner')).toEqual([])
  expect(inLine('C:\\Users\\<you>\\code, sam says', [], 'sam')).toEqual([])
  expect(inLine(`token = "${KEY}"`, [], 'sam')).toEqual(['a GitHub token'])
  expect(inLog(LOG('+++ Rivertown'), ['Rivertown'], 'sam')).toEqual([{ where: 'src/a.js line 5', what: 'your private word Ri*******' }])
  expect(inLog(LOG('fine', 'Jo Marsh <jo@example.com>'), ['Jo Marsh'], 'sam')[0]?.where).toBe('the author or message of commit 01234567')
})

const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

const setUp = (on: On, log: string) => {
  mock.store(on)
  mock.env(on, { HOME: '/home/sam' })
  on('process.run', () => ({ value: { exitCode: 0, stdout: log, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('ui.toast', () => ({ value: undefined }))
  on('tool.call', () => ({ result: {} }))
}

test('a push with a private word is stopped, then let through once', async ($, on) => {
  setUp(on, LOG('// Rivertown office'))
  await $.command.run({ command: 'last-look', args: 'add Rivertown', ...TYPED })

  const push = { tool: 'Bash', command: 'git push' } as const
  const first = await $.tool.call(push)
  expect(JSON.stringify(first)).toContain('src/a.js line 5')
  expect(JSON.stringify(first).includes('Rivertown')).toBe(false)

  await $.command.run({ command: 'last-look', args: 'allow', ...TYPED })
  expect(JSON.stringify(await $.tool.call(push)).includes('Last Look')).toBe(false)
  expect(JSON.stringify(await $.tool.call(push))).toContain('Last Look stopped')
})

test('a clean push and other commands go through', async ($, on) => {
  setUp(on, LOG('const fine = 2'))
  for (const command of ['git push', 'ls']) expect(JSON.stringify(await $.tool.call({ tool: 'Bash', command })).includes('Last Look')).toBe(false)
})
