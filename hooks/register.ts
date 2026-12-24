import type { EngineInterface, Register } from 'claude-code'

import { finder, inLog, inNames, inText, LOG_FORMAT, mask } from './find'
import type { Finder, Hit } from './find'
import { exitsOf } from './shell'
import type { Before, Exit, Push } from './shell'

const WORDS = 'words'
const ONCE = 'allow-once'
const MOST_SHOWN = 12
const SHORT = 6
const MOST_FILES = 5000
const PIECE = 4_000_000
const MOST_BYTES = 64_000_000

const NOT_CHECKED = 'this could not be checked'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'last-look',
      description: 'Check what is about to go public: add <word>, remove <word>, words, check, allow',
    })

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool !== 'Bash' && e.tool !== 'PowerShell') return next(e)
    const exits = exitsOf(e.command, e.tool === 'PowerShell')
    if (exits.length === 0) return next(e)

    if (await $.store.get(ONCE)) {
      await $.store.delete(ONCE)
      return next(e)
    }

    const found: { exit: Exit; hits: Hit[] }[] = []
    for (const exit of exits) found.push({ exit, hits: await look($, exit) })
    const hits = found.flatMap(one => one.hits)
    if (hits.length === 0) return next(e)

    const what = found.find(one => one.hits.length > 0)!.exit.what
    const isUnsure = hits.every(one => one.what === NOT_CHECKED)
    $.ui.toast(isUnsure ? `Last Look stopped a ${what} it could not check` : `Last Look stopped a ${what}: ${count(hits)}`)

    if (isUnsure)
      return {
        deny: `Last Look stopped this ${what} before it left the computer, because part of it could not be checked:\n${list(hits)}\n\nIf the folder is the problem, run it again as a command of its own with the folder written out in full, such as git -C <folder> push. Otherwise the person can type /last-look allow to let it through once. Do not work around this check.`,
      }

    return {
      deny: `Last Look stopped this ${what} before it left the computer. ${count(hits)}:\n${list(hits)}\n\nTake these out first. If they are in a commit that has not been pushed yet, that commit has to be changed too, because its history is public as well. If the person is happy for this to go out as it is, they can type /last-look allow and you can try once more. Do not work around this check.`,
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'Last Look could not finish its check, so it stopped this. If it was given a folder the shell knows by another name, such as /tmp, try once more with the full path. Otherwise the person can type /last-look allow to let it through once.' },
  )

  on('command.run', { command: 'last-look' }, async ($, e) => {
    const [verb = '', ...rest] = e.args.trim().split(/\s+/)
    const word = rest.join(' ').replace(/^["']|["']$/g, '')
    const words = await wordsOf($)

    if (verb === 'add') {
      if (word.length < 3) return { text: 'Give a word of three letters or more: /last-look add Rivertown' }
      if (!words.some(one => one.toLowerCase() === word.toLowerCase())) await $.store.set(WORDS, [...words, word])
      return { text: `Watching for ${mask(word)}. It is kept on this computer only.` }
    }
    if (verb === 'remove') {
      const left = words.filter(one => one.toLowerCase() !== word.toLowerCase())
      await $.store.set(WORDS, left)
      return { text: left.length < words.length ? `Stopped watching for ${mask(word)}.` : 'That word was not on the list.' }
    }
    if (verb === 'words') return { text: words.length ? `Private words:\n${words.map(one => `  ${one}`).join('\n')}` : 'No private words yet. Add one: /last-look add Rivertown' }
    if (verb === 'allow') {
      if (e.origin.kind === 'plugin') return { text: 'Only the person can allow this.' }
      await $.store.set(ONCE, true)
      return { text: 'The next thing to go public will not be checked. After that, checking is back on.' }
    }
    if (verb === 'check') {
      const hits = await look($, exitsOf('git push')[0]!)
      return { text: hits.length ? `${count(hits)} in what you have not pushed yet:\n${list(hits)}` : 'Nothing private found in what you have not pushed yet.' }
    }

    return {
      text: `Last Look is on. It watches git push, npm publish, and gh repo, gist, release, issue and pull request commands.\nPrivate words: ${words.length}. Keys and your home folder's name are always looked for.\n\n  /last-look add <word>     watch for a name, a town, a client\n  /last-look remove <word>\n  /last-look words          show the list\n  /last-look check          check now, without pushing\n  /last-look allow          let the next one through`,
    }
  })
}

const rowsOf = (hits: readonly Hit[]) => [...new Set(hits.map(one => `  ${one.where}: ${one.what}`))]

const count = (hits: readonly Hit[]) => {
  const n = rowsOf(hits.filter(one => one.what !== NOT_CHECKED)).length
  return n === 1 ? '1 private thing found' : `${n} private things found`
}

const list = (hits: readonly Hit[]) => {
  const rows = rowsOf(hits)
  return [...rows.slice(0, MOST_SHOWN), ...(rows.length > MOST_SHOWN ? [`  and ${rows.length - MOST_SHOWN} more`] : [])].join('\n')
}

const wordsOf = async ($: EngineInterface): Promise<string[]> => {
  const held = await $.store.get(WORDS)
  return Array.isArray(held) ? held.filter((one): one is string => typeof one === 'string') : []
}

/** /c/Users/me and ~ are not folders a Windows program knows. */
const folderOf = (folder: string | undefined, home: string | undefined) =>
  folder?.replace(/^\/([a-z])(?=\/|$)/i, (all, drive: string) => (home && /^[A-Za-z]:/.test(home) ? `${drive.toUpperCase()}:` : all)).replace(/^(?:~|\$HOME|\$env:USERPROFILE)(?=[\\/]|$)/i, home ?? '~')

type Run = (argv: string[], stdin?: string) => ReturnType<EngineInterface['process']['run']>

const look = async ($: EngineInterface, exit: Exit): Promise<Hit[]> => {
  if (exit.isLost) return [{ where: 'the folder this runs in', what: NOT_CHECKED }]

  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const isWindows = home !== undefined && /^[A-Za-z]:/.test(home)
  const account = home?.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const words = await wordsOf($)
  const find = finder(words, account)
  const amongBytes = finder(words.filter(one => one.length >= SHORT), account)
  // Whole paths, because git reads a path from its own folder and $.fs from the session's.
  const whole = async (folder: string | undefined) => {
    const full = folderOf(folder, home)
    return full === undefined || /^(?:[A-Za-z]:|[\\/])/.test(full) ? full : `${await $.session.cwd()}/${full}`
  }
  const cwd = await whole(exit.folder)
  const run: Run = (argv, stdin) => $.process.run(argv, { ...(cwd === undefined ? {} : { cwd }), ...(stdin === undefined ? {} : { stdin }), timeoutMs: 120_000 })
  const at = async (path: string, folder?: string) => {
    const full = folderOf(path, home)!
    const from = folder === undefined ? cwd : await whole(folder)
    return /^(?:[A-Za-z]:|[\\/])/.test(full) || from === undefined ? full : `${from}/${full}`
  }
  const fileHits = async (path: string, name: string) => {
    const text = await readAll($, path)
    return text === undefined ? [{ where: find.hide(name), what: NOT_CHECKED }] : inText(text, name, find)
  }

  const hits = exit.texts.flatMap(one => inText(one, `the ${exit.what} text,`, find))
  for (const file of exit.files) hits.push(...(await fileHits(await at(file), file)))

  if (exit.kind === 'npm') {
    const packed = await run([isWindows ? 'npm.cmd' : 'npm', 'pack', '--dry-run', '--json', ...exit.git])
    if (packed.exitCode !== 0) return [...hits, { where: 'the package', what: NOT_CHECKED }]
    const files = [...packed.stdout.matchAll(/"path":\s*"((?:[^"\\]|\\.)*)"/g)].map(one => JSON.parse(`"${one[1]}"`) as string)
    hits.push(...inNames(files, find))
    for (const file of files) if (!/\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|zip|gz|wasm|mp[34])$/i.test(file)) hits.push(...(await fileHits(await at(file), file)))
  }

  if (exit.push) {
    const git: Run = (argv, stdin) => run(['git', ...exit.git, '-c', 'core.quotePath=false', '-c', 'i18n.logOutputEncoding=UTF-8', ...argv], stdin)
    if (exit.before && (exit.before.isCommitting || exit.before.isTagging)) hits.push(...(await inWaiting(git, exit.before, find, at, fileHits)))
    hits.push(...(await inPush(git, exit.push, exit.before, find, amongBytes)))
  }

  return hits
}

/** A file as text, however it is cut up on the way. Nothing when it is too big to read. */
const readAll = async ($: EngineInterface, path: string): Promise<string | undefined> => {
  const { size } = await $.fs.stat(path)
  if (size > MOST_BYTES) return undefined
  if (size <= PIECE) return textOf(await $.fs.read(path))
  let text = ''
  for (let offset = 0; offset < size; offset += PIECE) text += textOf(await $.fs.read(path, { offset, length: PIECE }))
  return text
}

const DIFF = ['-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/']

/** What a commit or a tag earlier on the same line is about to make. */
const inWaiting = async (git: Run, before: Before, find: Finder, at: (path: string, folder?: string) => Promise<string>, fileHits: (path: string, name: string) => Promise<Hit[]>): Promise<Hit[]> => {
  const hits = before.texts.flatMap(one => inText(one, 'the message or name in this command,', find))
  for (const file of before.files) hits.push(...(await fileHits(await at(file.path, file.folder), file.path)))
  if (!before.isCommitting) return hits

  const top = await git(['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return [...hits, { where: 'a repository that is not there yet: commit first, then push in a command of its own', what: NOT_CHECKED }]
  const root = top.stdout.trim()

  hits.push(...before.written.flatMap(one => inText(one, 'what this command writes,', find)).filter(one => !one.what.startsWith('your home')))
  for (const who of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) hits.push(...inText((await git(['var', who])).stdout, "git's user name or email,", find))

  const note = ', not committed yet'
  const read = async (args: string[]) => {
    const diff = await git(['diff', '--cc', ...DIFF, ...args])
    const names = await git(['diff', '--name-only', '-z', '--diff-filter=ACR', ...args])
    hits.push(...inLog(diff.stdout, find, note), ...inNames(names.stdout.split('\0').filter(Boolean), find))
    if (diff.isStdoutTruncated || names.isStdoutTruncated) hits.push({ where: 'changes too large to read before they are committed: commit first, then push in a command of its own', what: NOT_CHECKED })
  }
  await read(['--cached'])
  for (const add of before.adds) {
    const paths = add.paths === undefined || add.paths.length === 0 ? [':/'] : await Promise.all(add.paths.map(one => (one.startsWith(':') ? one : at(one, add.folder ?? '.'))))
    await read(['--', ...paths])
    if (add.paths?.length === 0) continue // commit -a leaves new files out
    const fresh = await git(['ls-files', '--others', '--full-name', '-z', ...(add.isForced ? [] : ['--exclude-standard']), '--', ...paths])
    const names = fresh.stdout.split('\0').filter(one => one !== '' && !one.endsWith('/'))
    hits.push(...inNames(names, find))
    if (fresh.isStdoutTruncated || names.length > MOST_FILES) hits.push({ where: `more than ${MOST_FILES} new files`, what: NOT_CHECKED })
    else for (const name of names) hits.push(...(await fileHits(`${root}/${name}`, name)).map(one => ({ ...one, where: one.where + note })))
  }
  return hits
}

/** Which commits, names and tags a push sends, and what is in them. */
const inPush = async (git: Run, push: Push, before: Before | undefined, find: Finder, amongBytes: Finder): Promise<Hit[]> => {
  if ((await git(['rev-parse', '--git-dir'])).exitCode !== 0) return [] // not a repository: the push fails by itself

  const settings = new Map<string, string[]>()
  for (const row of (await git(['config', '--get-regexp', '^(remote\\..*\\.(url|pushurl)|remote\\.pushdefault|branch\\..*\\.(remote|pushremote)|push\\.followtags)$'])).stdout.split('\n')) {
    const cut = row.indexOf(' ')
    if (cut > 0) settings.set(row.slice(0, cut), [...(settings.get(row.slice(0, cut)) ?? []), row.slice(cut + 1).trim()])
  }
  const setting = (name: string) => settings.get(name)?.at(-1)
  const same = (url: string) => url.replace(/\/+$/, '').replace(/\.git$/, '')
  const remotes = [...settings].flatMap(([key, urls]) => (/^remote\..*\.(?:url|pushurl)$/.test(key) ? [{ name: key.replace(/^remote\.|\.(?:url|pushurl)$/g, ''), urls: urls.map(same) }] : []))

  const branch = (await git(['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim()
  const asked = push.remote ?? setting(`branch.${branch}.pushremote`) ?? setting('remote.pushdefault') ?? setting(`branch.${branch}.remote`) ?? 'origin'
  const remote = push.isNew ? undefined : remotes.find(one => one.name === asked)?.name ?? remotes.find(one => one.urls.includes(same(asked)))?.name

  const isThere = async (rev: string) => (await git(['rev-parse', '-q', '--verify', `${rev}^{commit}`])).exitCode === 0
  const revs = new Set<string>()
  const names = new Set<string>()
  const tags = new Set<string>()

  if (push.isAll) revs.add('--branches')
  if (push.hasTags) revs.add('--tags')
  for (const spec of push.specs) {
    const [, from = '', , to] = /^\+?((?:[^:]|:(?=.*:))*)(:(.*))?$/.exec(spec) ?? []
    if (from.includes('*') || from === '') {
      revs.add('--branches').add('--tags')
      continue
    }
    const isShell = /[$`(]/.test(from)
    const rev = from === '@' ? 'HEAD' : from
    if (isShell || !(await isThere(rev))) {
      // Made earlier on this line, or known only to the shell. Most often it is the branch we are on.
      revs.add('HEAD')
      if (isShell && !/^\$\(\s*git (?:branch --show-current|rev-parse --abbrev-ref HEAD|symbolic-ref (?:-q )?--short HEAD)\s*\)$/.test(from)) revs.add('--branches')
    } else revs.add(rev)
    const short = from.replace(/^refs\/tags\//, '')
    if (!isShell && (await git(['rev-parse', '-q', '--verify', `refs/tags/${short}`])).exitCode === 0) tags.add(`refs/tags/${short}`)
    names.add((to ?? (rev === 'HEAD' || isShell ? branch : from)).replace(/^refs\/(?:heads|tags)\//, ''))
  }
  if (push.specs.length === 0 && !push.isAll) {
    revs.add('HEAD')
    names.add(branch)
  }
  for (const rev of before?.revs ?? []) if (!/[$`(]/.test(rev) && (await isThere(rev))) revs.add(rev)
  if (push.isAll) for (const one of (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).stdout.split('\n')) names.add(one)

  const hits: Hit[] = []
  for (const name of names) {
    const found = inText(name, 'the branch or tag name', find)
    if (found.length > 0 && !(remote !== undefined && (await git(['rev-parse', '-q', '--verify', `refs/remotes/${remote}/${name}`])).exitCode === 0)) hits.push(...found.map(one => ({ ...one, where: 'the branch or tag name' })))
  }

  if (revs.delete('HEAD') && (await isThere('HEAD'))) revs.add('HEAD')

  // Tags carry a name, a person and a message of their own.
  const isFollowing = push.followsTags || setting('push.followtags') === 'true'
  if (tags.size > 0 || push.hasTags || isFollowing) {
    const format = '--format=%(objecttype)%01%(refname:short)%01%(taggername) %(taggeremail)%01%(contents)%02'
    const wanted = push.hasTags ? ['refs/tags'] : [...tags]
    const told = wanted.length > 0 ? (await git(['for-each-ref', format, ...wanted])).stdout : ''
    const followed = isFollowing && revs.has('HEAD') ? (await git(['for-each-ref', '--merged=HEAD', format, 'refs/tags'])).stdout : ''
    for (const [text, isOnlyFull] of [[told, false], [followed, true]] as const)
      for (const one of text.split('\u0002')) {
        const [type = '', name = '', who = '', said = ''] = one.trimStart().split('\u0001')
        if (isOnlyFull && type !== 'tag') continue
        hits.push(...inText(type === 'tag' ? `${name}\n${who}\n${said}` : name, 'the tag', find).map(hit => ({ ...hit, where: `the name or message of tag ${find.hide(name)}` })))
      }
  }

  if (revs.size > 0) hits.push(...(await inCommits(git, [...revs, ...(remote === undefined ? [] : ['--not', `--remotes=${remote}`])], find, amongBytes)))
  return hits
}

/** Reads every commit in a range. What is too large for one go is halved until it fits. */
const inCommits = async (git: Run, range: string[], find: Finder, amongBytes: Finder): Promise<Hit[]> => {
  const list = await git(['rev-list', ...range, '--'])
  if (list.exitCode !== 0 || list.isStdoutTruncated) return [{ where: 'the commits in this push', what: NOT_CHECKED }]
  const all = list.stdout.split('\n').filter(Boolean)
  if (all.length === 0) return []

  const show = (commits: readonly string[], options: string[], paths: string[] = []) =>
    git(['--literal-pathspecs', 'log', '--no-walk=unsorted', '--no-show-signature', '--no-notes', '--cc', ...options, '--stdin', ...(paths.length > 0 ? ['--', ...paths] : [])], `${commits.join('\n')}\n`)

  const hits: Hit[] = []

  const read = async (commits: readonly string[]): Promise<void> => {
    const got = await show(commits, ['-p', ...DIFF, LOG_FORMAT])
    if (got.exitCode !== 0) return void hits.push({ where: 'the commits in this push', what: NOT_CHECKED })
    if (!got.isStdoutTruncated) return void hits.push(...inLog(got.stdout, find))
    if (commits.length > 1) {
      const half = commits.length >> 1
      await read(commits.slice(0, half))
      return read(commits.slice(half))
    }
    const commit = commits[0]!
    hits.push(...inLog((await show(commits, ['-s', LOG_FORMAT])).stdout, find))
    for (const path of (await namesOf(commits, 'ACMRT')) ?? []) {
      const one = await show(commits, ['-p', ...DIFF, '--format='], [path])
      hits.push(...(one.isStdoutTruncated ? await search(commit, path) : inLog(one.stdout, find)))
    }
  }

  /** One file too large to print: git looks for us, and prints only what it finds. */
  const search = async (commit: string, path: string): Promise<Hit[]> => {
    const look = (kind: '-P' | '-E') => git(['--literal-pathspecs', 'grep', '-a', '-n', '-o', '-i', '-h', '--no-color', kind, '-e', find.patterns.join('|'), commit, '--', path])
    const quick = await look('-P')
    const got = quick.exitCode > 1 ? await look('-E') : quick // not every git has -P, which is many times faster
    if (got.isStdoutTruncated || got.exitCode > 1) return [{ where: find.hide(path), what: NOT_CHECKED }]
    return got.stdout.split('\n').flatMap(row => {
      const [, line, text] = /^(\d+):(.*)$/.exec(row) ?? []
      return line === undefined ? [] : find.line(text!).map(what => ({ where: `${find.hide(path)} line ${line}`, what }))
    })
  }

  /** Paths in these commits, NUL between them, so no name is quoted or cut. */
  const namesOf = async (commits: readonly string[], kinds: string): Promise<string[] | undefined> => {
    const got = await show(commits, ['--name-only', '-z', `--diff-filter=${kinds}`, '--format='])
    return got.exitCode !== 0 || got.isStdoutTruncated ? undefined : got.stdout.split('\0').map(one => one.replace(/^\n+/, '')).filter(Boolean)
  }

  const names = await namesOf(all, 'ACR')
  hits.push(...(names === undefined ? [{ where: 'the file names in this push', what: NOT_CHECKED }] : inNames([...new Set(names)], find)))
  await read(all)

  // Files git calls binary are left out of a patch: pictures, but UTF-16 text too, and anything marked -diff.
  const counts = await show(all, ['--numstat', '-z', '--no-renames', '--diff-filter=AMT', '--format='])
  const binary = [...new Set([...counts.stdout.matchAll(/(?:^|[\0\n])-\t-\t([^\0]+)/g)].map(one => one[1]!))]
  if (binary.length > 0) {
    const once = await show(all, ['-p', '--text', ...DIFF, '--no-renames', '--format='], binary.slice(0, 200))
    const each = once.isStdoutTruncated || binary.length > 200 ? binary.slice(0, 1000) : []
    if (each.length === 0) hits.push(...inLog(once.stdout, find, '', amongBytes))
    // The start of each is read. That covers text; the rest of a film is not worth the wait.
    for (const path of each) hits.push(...inLog((await show(all, ['-p', '--text', ...DIFF, '--no-renames', '--format='], [path])).stdout, find, '', amongBytes))
  }

  return hits
}

const textOf = (read: unknown): string => (typeof read === 'string' ? read : read && typeof read === 'object' && 'text' in read ? String((read as { text: unknown }).text) : '')
