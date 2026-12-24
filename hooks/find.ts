// What to look for, and how to read what git says. No engine calls here.

export type Hit = { where: string; what: string }

const KEYS: readonly (readonly [string, RegExp])[] = [
  ['an AWS key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ['an Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['an OpenAI key', /\bsk-(?:[A-Za-z0-9_]{32,}|(?:proj|svcacct|admin)-[A-Za-z0-9_-]{32,})/],
  ['a Google key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['a Slack token', /\bxox[abprs]-[0-9A-Za-z-]{10,}/],
  ['a live Stripe key', /\b[sr]k_live_[0-9A-Za-z]{16,}/],
  ['an npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
]

// The same list for `git grep -o -E`, which has no \b or (?:). Each takes in the whole key.
const GREP_KEYS = [
  '(AKIA|ASIA)[0-9A-Z]{16}',
  '(gh[pousr]_|github_pat_|sk-|AIza|xox[abprs]-|[sr]k_live_|npm_)[A-Za-z0-9_-]{10,250}',
  '-----BEGIN [A-Z ]*PRIVATE KEY-----',
]

const SHARED = new Set(['user', 'username', 'you', 'me', 'name', 'yourname', 'runner', 'runneradmin', 'root', 'admin', 'ubuntu', 'vscode', 'node', 'public', 'default', 'shared', 'example', 'home', 'app', 'dev', 'linuxbrew'])

const EDGE = ['(?<![\\p{L}\\p{N}\\p{M}])', '(?![\\p{L}\\p{N}\\p{M}])'] as const
const GAP = '[\\s._-]+'

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
const isWatched = (account: string) => account.length > 1 && !SHARED.has(account.toLowerCase())
// `-` needs no escape outside a class, and the u flag refuses one there.
const loose = (word: string, gap: string) => word.trim().split(/\s+/).map(part => escape(part).replace(/\\-/g, '-')).join(gap)

/** Shows enough of a private word to know which it is, and no more. */
export const mask = (word: string) => word.slice(0, 2) + '*'.repeat(Math.max(3, Math.min(8, word.length - 2)))

/** Text as it is compared: one way of writing accents, and UTF-16 read as if it were UTF-8. */
export const plain = (text: string) => (text.includes('\0') ? text.replace(/\0/g, '') : text).normalize('NFC')

/** What stands in front of a line in a comment, a quote or a list. */
const LEADER = /^\s*(?:\/\/+|#+|\*+|--|>+|;+|"""|'''|<!--)?\s*/

export type Finder = {
  line: (text: string) => string[]
  /** Phrases that start on one line and end on the next. */
  across: (before: string, text: string) => string[]
  /** Quick, over many lines at once: false means there is nothing to find in it. */
  isWorthReading: (text: string) => boolean
  hide: (text: string) => string
  /** For `git grep -o -E`. */
  patterns: string[]
}

export const finder = (words: readonly string[], account: string): Finder => {
  const all = words.map(one => ({ word: one, text: one.normalize('NFC').trim() })).filter(one => one.text !== '')
  const tests = all.map(({ word, text }) => ({
    what: `your private word ${mask(word)}`,
    isPhrase: /\s/.test(text),
    whole: new RegExp(EDGE[0] + loose(text, GAP) + EDGE[1], 'iu'),
    any: new RegExp(loose(text, GAP), 'giu'),
    word,
  }))
  const home = isWatched(account) ? new RegExp(`(?:[\\\\/]Users[\\\\/]+|/home/)${loose(account.normalize('NFC'), '\\s+')}${EDGE[1]}`, 'iu') : undefined
  const quick = [...all.map(({ text }) => loose(text, '[^\\p{L}\\p{N}]{1,60}')), ...(home ? [`[\\\\/](?:Users|home)[\\\\/]+${loose(account.normalize('NFC'), '\\s+')}`] : [])]
  const anyWord = quick.length > 0 ? new RegExp(quick.join('|'), 'iu') : undefined
  const phrases = tests.filter(one => one.isPhrase)

  const line = (raw: string) => {
    const text = plain(raw)
    const found = KEYS.filter(([, re]) => re.test(text)).map(([name]) => name)
    for (const one of tests) if (one.whole.test(text)) found.push(one.what)
    if (home?.test(text)) found.push("your home folder's name")
    return found
  }

  return {
    line,
    across: (before, raw) => {
      if (phrases.length === 0) return []
      const [one, two] = [plain(before), plain(raw)]
      const joined = `${one.trimEnd()} ${two.replace(LEADER, '')}`
      return phrases.filter(each => each.whole.test(joined) && !each.whole.test(one) && !each.whole.test(two)).map(each => each.what)
    },
    isWorthReading: raw => {
      const text = plain(raw)
      return KEYS.some(([, re]) => re.test(text)) || (anyWord?.test(text) ?? false)
    },
    hide: raw => tests.reduce((out, one) => out.replace(one.any, mask(one.word)), raw.normalize('NFC')),
    patterns: [
      ...GREP_KEYS,
      ...all.flatMap(({ text }) => [...new Set([text, text.toLowerCase(), text.toUpperCase(), text.normalize('NFD')])]).map(one => `.?${loose(one, '[[:space:]._-]+')}.?`),
      ...(home ? [`[\\\\/](Users|home)[\\\\/]+${loose(account, ' ')}.?`] : []),
    ],
  }
}

/** The private things in one line of text. `account` is this computer's user name. */
export const inLine = (line: string, words: readonly string[], account: string): string[] => finder(words, account).line(line)

export const inText = (text: string, name: string, find: Finder): Hit[] => {
  if (!find.isWorthReading(text)) return []
  const lines = plain(text).split('\n')
  return lines.flatMap((line, at) =>
    [...find.line(line), ...(at > 0 ? find.across(lines[at - 1]!, line) : [])].map(what => ({ where: `${find.hide(name)} line ${at + 1}`, what })),
  )
}

export const inNames = (names: readonly string[], find: Finder): Hit[] => names.flatMap(name => find.line(name).map(what => ({ where: `the file name ${find.hide(name)}`, what })))

/** A git log format that `inLog` can read. The marks keep a message that quotes a diff from being taken for one. */
export const LOG_FORMAT = '--format=%x01%H%n%an <%ae>%n%cn <%ce>%n%B%x02'

const C_ESCAPES: Record<string, string> = { t: '\t', n: '\n', r: '\r', '"': '"', '\\': '\\' }

/** Reads `git log -p -U0` output, merges as `--cc` shows them: added lines, messages and authors.
 *  `amongBytes` is used for lines that are not text, where a short word turns up by chance. */
export const inLog = (log: string, find: Finder, note = '', amongBytes = find): Hit[] => {
  if (!find.isWorthReading(log)) return []

  const hits: Hit[] = []
  const add = (where: string, found: readonly string[]) => found.forEach(what => hits.push({ where, what }))
  let file = ''
  let line = 0
  let left = 0
  let parents = 1
  let commit = ''
  let isMessage = false
  let before: string | undefined

  for (const row of log.split('\n')) {
    if (row.startsWith('\u0001')) {
      commit = row.slice(1, 9)
      isMessage = true
      before = undefined
      continue
    }
    if (isMessage) {
      const text = row.replace('\u0002', '')
      add(`the author or message of commit ${commit}`, [...find.line(text), ...(before === undefined ? [] : find.across(before, text))])
      before = text
      isMessage = !row.includes('\u0002')
      continue
    }
    if (left > 0) {
      const signs = row.slice(0, parents)
      if (signs.includes('-') || row.startsWith('\\')) continue
      const text = row.slice(parents)
      if (signs.includes('+')) add(`${find.hide(file)} line ${line}${note}`, [...(text.includes('\uFFFD') ? amongBytes : find).line(text), ...(before === undefined ? [] : find.across(before, text))])
      before = signs.includes('+') ? text : undefined
      line++
      left--
      continue
    }
    if (row.startsWith('diff --')) file = ''
    else if (row.startsWith('+++ ')) file = row.slice(4).replace(/\t$/, '').replace(/^"(.*)"$/, (_, name: string) => name.replace(/\\([tnr"\\])/g, (__, c: string) => C_ESCAPES[c]!)).replace(/^b\//, '')
    const hunk = /^(@@+) .*?\+(\d+)(?:,(\d+))? @@/.exec(row)
    if (hunk) {
      parents = hunk[1]!.length - 1
      line = Number(hunk[2])
      left = hunk[3] === undefined ? 1 : Number(hunk[3])
      before = undefined
    }
  }

  return hits
}
