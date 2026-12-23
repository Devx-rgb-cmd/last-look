// What to look for, and where a command would send it. No engine calls here.

export type Hit = { where: string; what: string }

const KEYS: readonly (readonly [string, RegExp])[] = [
  ['an AWS key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ['an Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['an OpenAI key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_]{32,}/],
  ['a Google key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['a Slack token', /\bxox[abprs]-[0-9A-Za-z-]{10,}/],
  ['a live Stripe key', /\b[sr]k_live_[0-9A-Za-z]{16,}/],
  ['an npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
]

// The same list for `git grep -E`, which has no \b or (?:).
export const GREP_KEYS =
  '(AKIA|ASIA)[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_|sk-ant-|sk-[A-Za-z0-9_-]{32}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-|[sr]k_live_|npm_[A-Za-z0-9]{36}|PRIVATE KEY-----'

const SHARED = new Set(['user', 'username', 'you', 'me', 'name', 'yourname', 'runner', 'runneradmin', 'root', 'admin', 'ubuntu', 'vscode', 'node', 'public', 'default', 'shared', 'example', 'home', 'app', 'dev', 'linuxbrew'])

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Shows enough of a private word to know which it is, and no more. */
export const mask = (word: string) => word.slice(0, 2) + '*'.repeat(Math.max(3, Math.min(8, word.length - 2)))

/** The private things in one line of text. `account` is this computer's user name. */
export const inLine = (line: string, words: readonly string[], account: string): string[] => {
  const found: string[] = KEYS.filter(([, re]) => re.test(line)).map(([name]) => name)

  for (const word of words)
    if (new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'iu').test(line)) found.push(`your private word ${mask(word)}`)

  if (account.length > 1 && !SHARED.has(account.toLowerCase()) && new RegExp(`(?:[\\\\/]Users[\\\\/]+|/home/)${escape(account)}(?![\\p{L}\\p{N}])`, 'iu').test(line))
    found.push("your home folder's name")

  return found
}

export const inText = (text: string, name: string, words: readonly string[], account: string): Hit[] =>
  text.split('\n').flatMap((line, at) => inLine(line, words, account).map(what => ({ where: `${name} line ${at + 1}`, what })))

/** Reads `git log -p -U0` output: added lines, file names, messages and authors. */
export const inLog = (log: string, words: readonly string[], account: string): Hit[] => {
  const hits: Hit[] = []
  let file = ''
  let line = 0
  let commit = ''
  let isPatch = false

  for (const row of log.split('\n')) {
    if (row.startsWith('\u0001')) {
      commit = row.slice(1, 9)
      isPatch = false
      file = ''
      continue
    }
    if (row.startsWith('diff --git ')) {
      isPatch = true
      file = ''
      line = 0
      continue
    }
    if (isPatch && line === 0 && row.startsWith('+++ ')) {
      file = row.slice(4).replace(/^"?b\//, '').replace(/"?\t?$/, '')
      for (const what of inLine(file, words, account)) hits.push({ where: `the file name ${maskAll(file, words)}`, what })
      continue
    }
    const hunk = isPatch ? /^@@ -\S+ \+(\d+)/.exec(row) : null
    if (hunk) {
      line = Number(hunk[1])
      continue
    }
    if (isPatch) {
      if (line > 0 && row.startsWith('+')) {
        for (const what of inLine(row.slice(1), words, account)) hits.push({ where: `${maskAll(file, words)} line ${line}`, what })
        line++
      }
      continue
    }
    for (const what of inLine(row, words, account)) hits.push({ where: `the author or message of commit ${commit}`, what })
  }

  return hits
}

const maskAll = (text: string, words: readonly string[]) => words.reduce((out, word) => out.replace(new RegExp(escape(word), 'gi'), mask(word)), text)

export type Exit = { kind: 'push' | 'npm' | 'text' | 'files'; what: string; files: string[] }

/** Splits a shell line into its commands, leaving quoted text whole. */
export const commandsOf = (line: string): string[][] => {
  const all: string[][] = [[]]
  const token = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(&&|\|\||[;|\n&])|([^\s"';|&]+)/g
  let last = -1

  for (let m = token.exec(line); m; m = token.exec(line)) {
    const now = all[all.length - 1]!
    if (m[3] !== undefined) all.push([])
    else {
      const text = m[1] ?? m[2] ?? m[4] ?? ''
      if (m.index === last && now.length > 0) now[now.length - 1] += text
      else now.push(text)
    }
    last = token.lastIndex
  }

  return all.filter(words => words.length > 0)
}

/** What a command would make public, or nothing. `cd` in front of it is followed. */
export const exitOf = (line: string): { exit: Exit; folder?: string } | undefined => {
  let folder: string | undefined

  for (const words of commandsOf(line)) {
    while (words.length > 1 && /^(?:[A-Za-z_]\w*=.*|sudo|env|command|&|time)$/.test(words[0]!)) words.shift()
    const name = words[0]!.replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd)$/i, '').toLowerCase()
    const rest = words.slice(1)

    if (['cd', 'pushd', 'set-location', 'sl'].includes(name)) {
      folder = rest.filter(one => !/^-/.test(one))[0]
      continue
    }
    if (name === 'git') {
      let at = 0
      while (at < rest.length && rest[at]!.startsWith('-')) {
        if (rest[at] === '-C') folder = rest[at + 1]
        at += /^(?:-C|-c|--git-dir|--work-tree)$/.test(rest[at]!) ? 2 : 1
      }
      if (rest[at] === 'push' && !rest.some(one => one === '--dry-run' || one === '-n' || one === '--delete' || one === '-d')) return { exit: { kind: 'push', what: 'push', files: [] }, folder }
      continue
    }
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(name) && rest.includes('publish') && !rest.includes('--dry-run')) return { exit: { kind: 'npm', what: 'package', files: [] }, folder }
    if (name === 'gh') {
      const [noun = '', verb = ''] = rest
      if (noun === 'repo' && verb === 'create' && rest.includes('--push')) return { exit: { kind: 'push', what: 'new repository', files: [] }, folder: valueOf(rest, '--source', '-s') ?? folder }
      if (noun === 'gist' && verb === 'create') return { exit: { kind: 'files', what: 'gist', files: rest.slice(2).filter(one => !one.startsWith('-')) }, folder }
      if (['pr', 'issue', 'release'].includes(noun) && ['create', 'comment', 'edit', 'review'].includes(verb)) {
        const file = valueOf(rest, '--body-file', '-F') ?? valueOf(rest, '--notes-file', '-F')
        return { exit: { kind: file ? 'files' : 'text', what: noun, files: file ? [file] : [] }, folder }
      }
    }
  }

  return undefined
}

const valueOf = (words: readonly string[], ...names: string[]) => {
  for (const name of names) {
    const at = words.indexOf(name)
    if (at >= 0) return words[at + 1]
    const joined = words.find(one => one.startsWith(`${name}=`))
    if (joined) return joined.slice(name.length + 1)
  }
  return undefined
}
