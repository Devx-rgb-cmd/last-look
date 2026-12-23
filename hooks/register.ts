import type { EngineInterface, Register } from 'claude-code'

import { exitOf, GREP_KEYS, inLog, inText, mask } from './find'
import type { Exit, Hit } from './find'

const WORDS = 'words'
const ONCE = 'allow-once'
const MOST_SHOWN = 12
const MOST_COMMITS = 200

const NOT_CHECKED = 'the check could not be finished'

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
    const found = exitOf(e.command)
    if (!found) return next(e)

    if (await $.store.get(ONCE)) {
      await $.store.delete(ONCE)
      return next(e)
    }

    const hits = await look($, found.exit, found.folder, e.command)
    if (hits.length === 0) return next(e)

    $.ui.toast(`Last Look stopped a ${found.exit.what}: ${count(hits.length)}`)

    return {
      deny: `Last Look stopped this ${found.exit.what} before it left the computer. ${count(hits.length)}:\n${list(hits)}\n\nTake these out first. If they are in a commit that has not been pushed yet, that commit has to be changed too, because its history is public as well. If the person is happy for this to go out as it is, they can type /last-look allow and you can try once more. Do not work around this check.`,
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'Last Look could not finish its check, so it stopped this. The person can type /last-look allow to let it through once.' },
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
      const hits = await look($, { kind: 'push', what: 'push', files: [] }, undefined, '')
      return { text: hits.length ? `${count(hits.length)} in what you have not pushed yet:\n${list(hits)}` : 'Nothing private found in what you have not pushed yet.' }
    }

    return {
      text: `Last Look is on. It watches git push, npm publish, and gh repo, gist, release, issue and pull request commands.\nPrivate words: ${words.length}. Keys and your home folder's name are always looked for.\n\n  /last-look add <word>     watch for a name, a town, a client\n  /last-look remove <word>\n  /last-look words          show the list\n  /last-look check          check now, without pushing\n  /last-look allow          let the next one through`,
    }
  })
}

const count = (n: number) => (n === 1 ? '1 private thing found' : `${n} private things found`)

const list = (hits: readonly Hit[]) => {
  const rows = [...new Set(hits.map(one => `  ${one.where}: ${one.what}`))]
  return [...rows.slice(0, MOST_SHOWN), ...(rows.length > MOST_SHOWN ? [`  and ${rows.length - MOST_SHOWN} more`] : [])].join('\n')
}

const wordsOf = async ($: EngineInterface): Promise<string[]> => {
  const held = await $.store.get(WORDS)
  return Array.isArray(held) ? held.filter((one): one is string => typeof one === 'string') : []
}

/** /c/Users/me and ~ are not folders a Windows program knows. */
const folderOf = (folder: string | undefined, home: string | undefined) =>
  folder?.replace(/^\/([a-z])(?=\/|$)/i, (all, drive: string) => (home && /^[A-Za-z]:/.test(home) ? `${drive.toUpperCase()}:` : all)).replace(/^(?:~|\$HOME|\$env:USERPROFILE)(?=[\\/]|$)/i, home ?? '~')

const look = async ($: EngineInterface, exit: Exit, folder: string | undefined, command: string): Promise<Hit[]> => {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const account = home?.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const words = await wordsOf($)
  const cwd = folderOf(folder, home)
  const at = cwd === undefined ? {} : { cwd }
  const run = (argv: string[]) => $.process.run(argv, { ...at, timeoutMs: 60_000 })
  const read = async (path: string) => $.fs.read(/^(?:[A-Za-z]:|[\\/])/.test(path) || cwd === undefined ? path : `${cwd}/${path}`)

  if (exit.kind === 'text') return inText(command, `the ${exit.what} text,`, words, account)

  if (exit.kind === 'files') {
    const hits = inText(command, `the ${exit.what} command,`, words, account)
    for (const file of exit.files) hits.push(...inText(textOf(await read(folderOf(file, home) ?? file)), file, words, account))
    return hits
  }

  if (exit.kind === 'npm') {
    const packed = await run(['npm', 'pack', '--dry-run', '--json'].map((one, i) => (i === 0 && home && /^[A-Za-z]:/.test(home) ? 'npm.cmd' : one)))
    if (packed.exitCode !== 0) return [{ where: 'the package', what: NOT_CHECKED }]
    const files = [...packed.stdout.matchAll(/"path":\s*"((?:[^"\\]|\\.)*)"/g)].map(one => JSON.parse(`"${one[1]}"`) as string)
    const hits: Hit[] = []
    for (const file of files) if (!/\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|zip|gz|wasm|mp[34])$/i.test(file)) hits.push(...inText(textOf(await read(file)), file, words, account))
    return hits
  }

  // Everything in a commit here that no copy elsewhere has.
  const mine = ['HEAD', '--not', '--remotes']
  const log = await run(['git', '-c', 'core.quotePath=false', 'log', '-p', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--format=%x01%H%n%an <%ae>%n%cn <%ce>%n%B', ...mine])
  if (log.exitCode !== 0) return [] // not a repository, or nothing committed: the push fails by itself
  if (!log.isStdoutTruncated) return inLog(log.stdout, words, account)

  // Too much to read in one go: let git search it, commit by commit.
  const commits = (await run(['git', 'rev-list', `--max-count=${MOST_COMMITS + 1}`, ...mine])).stdout.split('\n').filter(Boolean)
  const wanted = [GREP_KEYS, ...[...words, account].filter(one => one.length > 1).map(one => one.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))].flatMap(one => ['-e', one])
  const hits: Hit[] = commits.length > MOST_COMMITS ? [{ where: `commits older than the newest ${MOST_COMMITS}`, what: NOT_CHECKED }] : []
  for (const commit of commits.slice(0, MOST_COMMITS)) {
    const got = await run(['git', 'grep', '-I', '-n', '-i', '-E', ...wanted, commit])
    if (got.isStdoutTruncated || got.exitCode > 1) hits.push({ where: `commit ${commit.slice(0, 8)}`, what: NOT_CHECKED })
    for (const row of got.stdout.split('\n')) {
      const part = /^[0-9a-f]+:(.*?):(\d+):(.*)$/.exec(row)
      if (part) hits.push(...inText(part[3]!, part[1]!, words, account).map(one => ({ where: `${part[1]} line ${part[2]}`, what: one.what })))
    }
  }
  const said = await run(['git', 'log', '--format=%x01%H%n%an <%ae>%n%cn <%ce>%n%B', ...mine])

  return [...hits, ...inLog(said.stdout, words, account)]
}

const textOf = (read: unknown): string => (typeof read === 'string' ? read : read && typeof read === 'object' && 'text' in read ? String((read as { text: unknown }).text) : '')
