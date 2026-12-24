import { expect, mock, test } from 'claude-code/testing'

import type { On } from 'claude-code'

import { finder, inLine, inLog, inText } from './find'
import { exitsOf } from './shell'

const KEY = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_')
const LOG = (line: string, author = 'Bagmade <hi@example.com>', message = 'Tidy up') =>
  `\u00010123456789\n${author}\n${author}\n${message}\n\u0002\n\ndiff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -3,0 +4,2 @@\n+const ok = 1\n+${line}\n`

const pushOf = (line: string, isPowerShell = false) => exitsOf(line, isPowerShell).find(one => one.kind === 'push')

test('it knows which commands make things public', () => {
  for (const line of [
    'git push', 'git add . && git commit -m "x" && git push -q origin main', 'git -c a=b -C ../site push', 'npm publish --access public', 'gh repo create me/x --public --source . --push', 'gh gist create notes.md', 'gh pr create --title "hi" --body "there"', '"C:/Program Files/Git/cmd/git.exe" push',
    '(git push)', 'if true; then git push; fi', '{ git push; }', 'out=$(git push 2>&1)', 'echo "$(git push)"', 'bash -c "git push"', 'timeout 60 git push', 'git \\\n  push', 'git push 2>&1 | tail -3', 'git push --dry-run && git push',
  ])
    expect([line, exitsOf(line).length]).toEqual([line, 1])
  for (const line of ['git status', 'git push --dry-run', 'git push -n', 'git push origin --delete old', 'git push origin :old', 'git commit -m "git push later"', 'echo "npm publish"', 'npm publish --dry-run', 'npm view publish', 'gh pr list', 'git stash push', 'ls # git push', "cat > x <<'EOF'\ngit push\nEOF"])
    expect([line, exitsOf(line).length]).toEqual([line, 0])
  for (const line of ["& 'C:\\Program Files\\Git\\cmd\\git.exe' push", 'git push `\n  origin main', 'if ($?) { git push }', '$out = git push', 'powershell -Command "git push"'])
    expect([line, exitsOf(line, true).length]).toEqual([line, 1])
  expect(exitsOf('git push && gh pr create --title x').map(one => one.what)).toEqual(['push', 'pull request'])
})

test('it follows the folder', () => {
  expect(pushOf('cd ../site && git push')?.folder).toBe('../site')
  expect(pushOf('git -C ../site push')?.folder).toBe('../site')
  expect(pushOf('cd a && cd b && git push')?.folder).toBe('a/b')
  expect(pushOf('cd my\\ site && git push')?.folder).toBe('my site')
  expect(pushOf('(cd a && ls); git push')?.folder).toBe(undefined)
  expect(pushOf('git -C a status; git push')?.folder).toBe(undefined)
  expect(pushOf('Set-Location -Path "C:\\my site"; git push', true)?.folder).toBe('C:\\my site')
  expect(pushOf('cd "$SITE" && git push')?.isLost).toBe(true)
})

test('it knows what a push sends', () => {
  expect(pushOf('git push -u origin +a:b tag v1')?.push).toEqual({ remote: 'origin', specs: ['+a:b', 'refs/tags/v1'], isAll: false, hasTags: false, followsTags: false, isNew: false })
  expect(pushOf('git push --all origin')?.push?.isAll).toBe(true)
  expect(pushOf('git push --tags')?.push?.hasTags).toBe(true)
  const before = pushOf('git add a.txt && git commit -am "one" && git tag v2 && git push')?.before
  expect([before?.isCommitting, before?.isTagging, before?.texts, before?.adds.length]).toEqual([true, true, ['one', 'v2'], 2])
})

test('it reads the text that goes out, and not the paths on the way to it', () => {
  const [pr] = exitsOf('cd C:/Users/sam/site && gh pr create --title "x" --body-file C:/Users/sam/b.md')
  expect([pr?.texts, pr?.files]).toEqual([['x'], ['C:/Users/sam/b.md']])
  expect(exitsOf("gh pr create --title x --body-file - <<'EOF'\nit's text\nEOF")[0]?.texts).toEqual(["it's text", 'x'])
  expect(exitsOf('gh pr create --title x --body "$(cat b.md)"')[0]?.files).toEqual(['b.md'])
  expect(exitsOf('gh gist create -d "my notes" n.md')[0]?.files).toEqual(['n.md'])
})

test('it finds private words, home folders and keys, and leaves the rest', () => {
  expect(inLine('Made in Rivertown', ['rivertown'], 'sam')).toEqual(['your private word ri*******'])
  expect(inLine('Rivertownship', ['rivertown'], 'sam')).toEqual([])
  expect(inLine('C:\\Users\\Sam\\code', [], 'sam')).toEqual(["your home folder's name"])
  expect(inLine('/home/runner/work', [], 'runner')).toEqual([])
  expect(inLine('C:\\Users\\<you>\\code, sam says', [], 'sam')).toEqual([])
  expect(inLine(`token = "${KEY}"`, [], 'sam')).toEqual(['a GitHub token'])
  expect(inLine('hos ZOE\u0308 A\u030Arhus', ['Zoë Århus'], 'sam').length).toBe(1)
  expect(inLine('jo.marsh@example.com, Jo  Marsh', ['Jo Marsh'], 'sam').length).toBe(1)
  expect(inLine('R\0i\0v\0e\0r\0t\0o\0w\0n\0', ['Rivertown'], 'sam').length).toBe(1)
  expect(inText('by Jo\n// Marsh', 'a.js', finder(['Jo Marsh'], 'sam'))).toEqual([{ where: 'a.js line 2', what: 'your private word Jo******' }])
})

test('it reads a log', () => {
  const find = finder(['Rivertown', 'Jo Marsh'], 'sam')
  expect(inLog(LOG('+++ Rivertown'), find)).toEqual([{ where: 'src/a.js line 5', what: 'your private word Ri*******' }])
  expect(inLog(LOG('fine', 'Jo Marsh <jo@example.com>'), find)[0]?.where).toBe('the author or message of commit 01234567')
  expect(inLog(LOG('fine', undefined, 'x\ndiff --git a/x b/x\nRivertown'), find)[0]?.where).toBe('the author or message of commit 01234567')
  expect(inLog('diff --cc m.txt\n--- a/m.txt\n+++ b/m.txt\n@@@ -1,0 -1,0 +2,1 @@@\n++Rivertown\n', find)[0]?.where).toBe('m.txt line 2')
  expect(inLog('diff --git a/m b/m\n--- a/m\n+++ b/m\n@@ -2 +1,0 @@\n-Rivertown\n', find)).toEqual([])
})

const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

/** A git that has one commit to push. */
const setUp = (on: On, log: string) => {
  mock.store(on)
  mock.env(on, { HOME: '/home/sam' })
  on('process.run', (_, e) => {
    const has = (word: string) => e.argv.includes(word)
    const stdout = has('symbolic-ref') ? 'main\n' : has('--get-regexp') ? 'remote.origin.url https://example.com/x.git\n' : has('rev-list') ? '0123456789\n' : has('-p') && !has('--text') ? log : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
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

test('a folder only the shell knows is stopped, with a way on', async ($, on) => {
  setUp(on, LOG('const fine = 2'))
  const told = JSON.stringify(await $.tool.call({ tool: 'Bash', command: 'cd "$SITE" && git push' }))
  expect(told).toContain('could not be checked')
  expect(told).toContain('git -C')
})
