// Reads a shell line far enough to know what it would make public. No engine calls here.

export type Command = {
  words: string[]
  /** The text of a heredoc, or of the command that is piped in. */
  stdin?: string
  /** The file after `<`. */
  input?: string
  isWriting?: boolean
}

const HEREDOC = /^<<-?[ \t]*["'\\]?([\w.-]+)["']?/

type Item = Command | '(' | ')'

/** Splits a line into its commands, the ones inside $( ) first. Quoted text stays whole. */
const scan = (line: string, isPowerShell: boolean, from = 0, isNested = false): { items: Item[]; end: number } => {
  const items: Item[] = []
  const wake = isPowerShell ? '`' : '\\'
  let now: Command = { words: [] }
  let word: string | undefined
  let target: 'none' | 'out' | 'in' = 'none'
  let depth = 0
  let waiting: { tag: string; isIndented: boolean; command: Command }[] = []
  let at = from

  const endWord = () => {
    if (word === undefined) return
    if (target === 'none') now.words.push(word)
    else if (target === 'in') now.input = word
    word = undefined
    target = 'none'
  }
  const endCommand = (isPiped = false) => {
    endWord()
    const done = now
    if (done.words.length > 0) items.push(done)
    now = { words: [], ...(isPiped ? { stdin: [...done.words, done.stdin ?? ''].join('\n') } : {}) }
  }
  const nested = (start: number) => {
    const inner = scan(line, isPowerShell, start, true)
    items.push(...inner.items.length ? ['(' as const, ...inner.items, ')' as const] : [])
    return inner.end
  }

  while (at < line.length) {
    const c = line[at]!
    const rest = line.slice(at, at + 200)

    if (c === wake) {
      const skipped = /^.\r?\n/.exec(rest)
      if (skipped) at += skipped[0].length
      else {
        word = (word ?? '') + (line[at + 1] ?? '')
        at += 2
      }
    } else if (isPowerShell && /^@(["'])[ \t]*\r?\n/.test(rest) && word === undefined) {
      const close = line.indexOf(`\n${line[at + 1]}@`, at + 2)
      word = line.slice(line.indexOf('\n', at) + 1, close < 0 ? line.length : close)
      at = close < 0 ? line.length : close + 3
    } else if (c === "'") {
      word ??= ''
      for (at++; at < line.length; at++) {
        if (line[at] !== "'") word += line[at]
        else if (isPowerShell && line[at + 1] === "'") word += line[at++]
        else break
      }
      at++
    } else if (c === '"') {
      word ??= ''
      for (at++; at < line.length && line[at] !== '"'; ) {
        if (line[at] === wake && (isPowerShell || /["\\$`\n]/.test(line[at + 1] ?? ''))) {
          if (line[at + 1] !== '\n') word += line[at + 1] ?? ''
          at += 2
        } else if (line[at] === '$' && line[at + 1] === '(') {
          const end = nested(at + 2)
          word += line.slice(at, end)
          at = end
        } else word += line[at++]
      }
      at++
    } else if ((c === '$' && line[at + 1] === '(') || (isPowerShell && c === '(')) {
      const end = nested(at + (c === '$' ? 2 : 1))
      word = (word ?? '') + line.slice(at, end)
      at = end
    } else if (c === '`') {
      const close = line.indexOf('`', at + 1)
      const end = close < 0 ? line.length : close
      items.push('(', ...scan(line.slice(at + 1, end), false).items, ')')
      word = (word ?? '') + line.slice(at, end + 1)
      at = end + 1
    } else if (c === '#' && word === undefined) {
      while (at < line.length && line[at] !== '\n') at++
    } else if (!isPowerShell && HEREDOC.test(rest)) {
      const [whole, tag] = HEREDOC.exec(rest)!
      endWord()
      waiting.push({ tag: tag!, isIndented: whole.startsWith('<<-'), command: now })
      at += whole.length
    } else if (c === '>' || (c === '&' && line[at + 1] === '>')) {
      const [whole, merged] = /^&?>{1,2}\|?(&[\d-])?[ \t]*/.exec(rest)!
      if (/^(?:\d|\*)$/.test(word ?? '')) word = undefined
      endWord()
      if (!merged) {
        target = 'out'
        now.isWriting = true
      }
      at += whole.length
    } else if (c === '<' && !rest.startsWith('<<')) {
      endWord()
      target = 'in'
      at += /^<[ \t]*/.exec(rest)![0].length
    } else if (c === '\n') {
      endCommand()
      at++
      for (const one of waiting) {
        const body: string[] = []
        while (at < line.length) {
          const stop = line.indexOf('\n', at)
          const row = line.slice(at, stop < 0 ? line.length : stop).replace(/\r$/, '')
          at = stop < 0 ? line.length : stop + 1
          if ((one.isIndented ? row.replace(/^\t+/, '') : row) === one.tag) break
          body.push(row)
        }
        one.command.stdin = body.join('\n')
      }
      waiting = []
    } else if (c === ';' || c === '|' || c === '&') {
      const isPiped = c === '|' && line[at + 1] !== '|'
      endCommand(isPiped)
      at += line[at + 1] === c ? 2 : 1
    } else if (c === '(') {
      if (word !== undefined && line[at + 1] === ')') at += 2
      else {
        endCommand()
        items.push('(')
        depth++
        at++
      }
    } else if (c === ')') {
      endCommand()
      at++
      if (depth === 0 && isNested) return { items, end: at }
      if (depth > 0) {
        depth--
        items.push(')')
      }
    } else if (isPowerShell && (c === '}' || (c === '{' && !/[$@]$/.test(word ?? '')))) {
      endCommand()
      at++
    } else if (/\s/.test(c)) {
      endWord()
      at++
    } else {
      word = (word ?? '') + c
      at++
    }
  }
  endCommand()

  return { items, end: at }
}

export type Push = { remote?: string; specs: string[]; isAll: boolean; hasTags: boolean; followsTags: boolean; isNew: boolean }

/** What the commands in front of a push, on the same line, will have changed by the time it runs. */
export type Before = {
  isCommitting: boolean
  isTagging: boolean
  /** Paths given to `git add`, with the folder it ran in. Undefined paths: everything. */
  adds: { folder?: string; paths?: string[]; isForced: boolean }[]
  /** Branches and commits named in a merge, checkout, cherry-pick and so on. */
  revs: string[]
  /** Messages and names given to git. */
  texts: string[]
  /** Files the messages come from. */
  files: { path: string; folder: string }[]
  /** What the other commands write into files. */
  written: string[]
}

export type Exit = {
  kind: 'push' | 'npm' | 'text'
  what: string
  /** The folder it runs in, from the session's own. */
  folder?: string
  /** The folder is one only the shell can work out. */
  isLost: boolean
  /** Files whose text goes out. */
  files: string[]
  /** Text in the command that goes out. */
  texts: string[]
  /** What git needs in front, such as --git-dir. */
  git: string[]
  push?: Push
  before?: Before
}

const PLAIN_FRONT = new Set(['sudo', 'env', 'command', 'time', 'nohup', 'exec', 'builtin', 'nice', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}'])
const WRITERS = new Set(['set-content', 'add-content', 'out-file', 'new-item', 'tee', 'tee-object', 'sed', 'perl', 'python', 'python3', 'py', 'node'])

const isRooted = (path: string) => /^(?:[A-Za-z]:|[\\/~]|\$HOME\b|\$\{HOME\}|\$env:USERPROFILE\b)/i.test(path)
const isUnknown = (path: string) => path === '-' || path.startsWith('(') || /[$`%]/.test(path.replace(/^(?:\$HOME\b|\$\{HOME\}|\$env:USERPROFILE\b)/i, ''))
const join = (folder: string | undefined, next: string) => (folder === undefined || isRooted(next) ? next : `${folder.replace(/[\\/]+$/, '')}/${next}`)

/** Takes off what stands in front of the program: VAR=x, sudo, timeout 60, then, $out = */
const bare = (words: string[], isPowerShell: boolean) => {
  let left = [...words]
  for (;;) {
    const first = left[0]
    if (first === undefined) return left
    if (isPowerShell && /^\$[\w:]+$/.test(first) && left[1] === '=') left = left.slice(2)
    else if (isPowerShell && /^\$[\w:]+=./.test(first)) left = [first.slice(first.indexOf('=') + 1), ...left.slice(1)]
    else if (/^[A-Za-z_]\w*\+?=/.test(first)) left = left.slice(1)
    else if (/^g?timeout$/.test(first)) {
      left = left.slice(1)
      while (left[0]?.startsWith('-')) left = left.slice(/^-[ks]$/.test(left[0]) ? 2 : 1)
      left = left.slice(1)
    } else if (PLAIN_FRONT.has(first)) {
      left = left.slice(1)
      while (left[0]?.startsWith('-')) left = left.slice(1)
    } else return left
  }
}

const nameOf = (word: string) => word.replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd|ps1)$/i, '').toLowerCase()

/** Splits arguments into flags, their values and the rest. `valued` lists the flags that take a value. */
const argsOf = (words: readonly string[], valued: readonly string[]) => {
  const flags: { name: string; value?: string }[] = []
  const others: string[] = []
  for (let at = 0; at < words.length; at++) {
    const one = words[at]!
    if (one === '--') {
      others.push(...words.slice(at + 1))
      break
    }
    if (!/^-./.test(one)) others.push(one)
    else if (one.startsWith('--')) {
      const cut = one.indexOf('=')
      if (cut > 0) flags.push({ name: one.slice(0, cut), value: one.slice(cut + 1) })
      else if (valued.includes(one)) flags.push({ name: one, value: words[++at] ?? '' })
      else flags.push({ name: one })
    } else {
      // Short flags can be run together, and the last can hold its value: -am "x", -Fnotes.md
      for (let i = 1; i < one.length; i++) {
        const name = `-${one[i]}`
        if (!valued.includes(name)) flags.push({ name })
        else {
          flags.push({ name, value: one.slice(i + 1) || (words[++at] ?? '') })
          break
        }
      }
    }
  }
  const has = (...names: string[]) => flags.some(one => names.includes(one.name))
  const values = (...names: string[]) => flags.filter(one => names.includes(one.name) && one.value !== undefined).map(one => one.value!)
  return { flags, others, has, values }
}

/** `$(cat notes.md)` and `(Get-Content notes.md -Raw)` stand for the file, not for themselves. */
const FROM_FILE = /\$?\(\s*(?:cat|<|gc|type|Get-Content)\s*(?:-Raw\s+|-Path\s+|-LiteralPath\s+)*(?:"([^"$]+)"|'([^']+)'|([^\s"'()<>|;$]+))\s*(?:-Raw\s*|-Encoding\s+\w+\s*)*\)/gi

const readable = (texts: readonly string[]) => {
  const files: string[] = []
  const left = texts.map(text =>
    text.replace(FROM_FILE, (_, a?: string, b?: string, c?: string) => {
      files.push((a ?? b ?? c)!)
      return ''
    }),
  )
  return { texts: left.filter(one => one.trim() !== ''), files }
}

/** The text that a `-` for a file stands for. */
const stdinOf = (command: Command) => (command.input === undefined ? { texts: command.stdin ? [command.stdin] : [], files: [] } : { texts: [], files: [command.input] })

const GH_TEXT = ['-R', '--repo', '-t', '--title', '-b', '--body', '-F', '--body-file', '--notes-file', '-n', '--notes']
const GH_MORE = ['-B', '--base', '-H', '--head', '-l', '--label', '-a', '--assignee', '-r', '--reviewer', '-m', '--milestone', '-p', '--project', '-T', '--template', '--add-label', '--remove-label', '--add-assignee', '--remove-assignee', '--add-reviewer', '--remove-reviewer', '--add-project', '--remove-project']
const GH_VALUED = (noun: string, verb: string) =>
  noun === 'release' ? [...GH_TEXT, '--target', '--discussion-category', '--notes-start-tag', '--tag'] : verb === 'review' || verb === 'comment' ? GH_TEXT : verb === 'close' ? [...GH_TEXT, '-c', '--comment', '-r', '--reason'] : [...GH_TEXT, ...GH_MORE]
const GIST_VALUED = ['-d', '--desc', '-f', '--filename']
const REPO_VALUED = ['-d', '--description', '-h', '--homepage', '-s', '--source', '-r', '--remote', '-t', '--team', '-g', '--gitignore', '-l', '--license', '-p', '--template']
const PUSH_VALUED = ['-o', '--push-option', '--repo', '--receive-pack', '--exec']
const COMMIT_VALUED = ['-m', '--message', '-F', '--file', '-C', '--reuse-message', '-c', '--reedit-message', '--author', '--date', '--trailer', '-t', '--template', '--fixup', '--squash', '--cleanup', '--pathspec-from-file']
const NPM_VALUED = ['--tag', '--access', '--otp', '--registry', '-w', '--workspace', '--prefix', '--userconfig', '--filter', '-F', '--provenance-file', '--git-branch', '--publish-branch', '-C', '--dir', '--cwd']

const files = (names: readonly string[], command: Command) => {
  const isPiped = names.includes('-')
  const piped = isPiped ? stdinOf(command) : { texts: [], files: [] }
  return { texts: piped.texts, files: [...names.filter(one => one !== '-'), ...piped.files] }
}

const pushOf = (words: readonly string[]): Push | undefined => {
  const { others, has, values } = argsOf(words, PUSH_VALUED)
  if (has('--dry-run', '-n', '--delete', '-d')) return undefined
  const [remote, ...named] = [...values('--repo'), ...others]
  const specs: string[] = []
  for (let at = 0; at < named.length; at++) specs.push(named[at] === 'tag' && named[at + 1] ? `refs/tags/${named[++at]}` : named[at]!)
  const sent = specs.filter(one => !/^\+?:./.test(one))
  const isAll = has('--all', '--branches', '--mirror')
  if (specs.length > 0 && sent.length === 0 && !isAll && !has('--tags')) return undefined
  return { ...(remote === undefined ? {} : { remote }), specs: sent, isAll, hasTags: has('--tags', '--mirror'), followsTags: has('--follow-tags'), isNew: false }
}

/** Everything a line would make public, in order. */
export const exitsOf = (line: string, isPowerShell = false): Exit[] => {
  const exits: Exit[] = []
  const before: Before = { isCommitting: false, isTagging: false, adds: [], revs: [], texts: [], files: [], written: [] }
  const above: { folder: string | undefined; isLost: boolean }[] = []
  let folder: string | undefined
  let isLost = false

  const go = (next: string | undefined) => {
    if (next === undefined) return
    if (isUnknown(next)) isLost = true
    else {
      if (isRooted(next)) isLost = false
      folder = join(folder, next)
    }
  }

  const walk = (items: readonly Item[], isPs: boolean): void => {
    for (const item of items) {
      if (item === '(') {
        above.push({ folder, isLost })
        continue
      }
      if (item === ')') {
        const back = above.pop()
        // A subshell keeps its own folder; PowerShell has just the one.
        if (back && !isPs) ({ folder, isLost } = back)
        continue
      }
      read(item, isPs)
    }
  }

  const leave = (exit: Partial<Exit> & Pick<Exit, 'kind' | 'what'>, at: { folder: string | undefined; isLost: boolean } = { folder, isLost }) =>
    exits.push({
      ...(at.folder === undefined ? {} : { folder: at.folder }),
      isLost: at.isLost,
      files: [],
      texts: [],
      git: [],
      ...(exit.kind === 'push' ? { before: { ...before, adds: [...before.adds], revs: [...before.revs], texts: [...before.texts], files: [...before.files], written: [...before.written] } } : {}),
      ...exit,
    })

  const read = (command: Command, isPs: boolean): void => {
    const words = bare(command.words, isPs)
    if (words.length === 0) return
    const name = nameOf(words[0]!)
    const rest = words.slice(1)

    if (['cd', 'pushd', 'chdir', 'set-location', 'push-location', 'sl'].includes(name)) return go(rest.filter(one => one === '-' || !one.startsWith('-'))[0])
    if (name === 'popd' || name === 'pop-location') {
      isLost = true
      return
    }

    // A shell inside the shell.
    const inside = /^(?:ba|z|da)?sh$/.test(name) ? /^-[a-z]*c$/ : /^(?:powershell|pwsh)$/.test(name) ? /^-c(?:ommand)?$/i : name === 'cmd' ? /^\/{1,2}[ck]$/i : undefined
    if (name === 'eval' || name === 'iex' || name === 'invoke-expression') return walk(scan(rest.join(' '), isPs).items, isPs)
    if (inside) {
      const at = rest.findIndex(one => inside.test(one))
      const isInnerPs = /^p/.test(name)
      if (at >= 0) {
        above.push({ folder, isLost })
        walk(scan(isInnerPs || name === 'cmd' ? rest.slice(at + 1).join(' ') : (rest[at + 1] ?? ''), isInnerPs).items, isInnerPs)
        ;({ folder, isLost } = above.pop()!)
      } else if (command.stdin) walk(scan(command.stdin, isInnerPs).items, isInnerPs)
      return
    }

    if (name === 'git') return readGit(command, rest)

    if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
      const { others, has, values } = argsOf(rest, NPM_VALUED)
      const told = name === 'yarn' && others[0] === 'npm' ? others.slice(1) : others
      if (told[0] !== 'publish' || has('--dry-run')) return
      const inFolder = [...values('--prefix', '-C', '--dir', '--cwd'), ...told.slice(1).filter(one => !/\.t(?:ar\.)?gz$/.test(one) && !/^@[^/]+\/[^/]+$/.test(one))]
      const spaces = values('-w', '--workspace').flatMap(one => ['--workspace', one])
      const here = { folder, isLost }
      inFolder.forEach(go)
      leave({ kind: 'npm', what: 'package', git: spaces })
      ;({ folder, isLost } = here)
      return
    }
    if (name === 'gh') return readGh(command, rest)

    if (command.isWriting || WRITERS.has(name)) before.written.push([...words, command.stdin ?? ''].join('\n'))
  }

  const readGit = (command: Command, rest: readonly string[]): void => {
    const here = { folder, isLost }
    const git: string[] = []
    let at = 0
    for (; at < rest.length && rest[at]!.startsWith('-'); at++) {
      const one = rest[at]!
      if (one === '-C') go(rest[++at])
      else if (/^--(?:git-dir|work-tree)$/.test(one)) git.push(`${one}=${rest[++at] ?? ''}`)
      else if (/^--(?:git-dir|work-tree)=/.test(one)) git.push(one)
      else if (one === '-c') at++
    }
    const verb = rest[at]
    const args = rest.slice(at + 1)

    if (verb === 'push') {
      const push = pushOf(args)
      if (push) leave({ kind: 'push', what: 'push', git, push, isLost: isLost || git.some(one => isUnknown(one)) })
    } else if (verb === 'commit') {
      const { others, has, values } = argsOf(args, COMMIT_VALUED)
      const from = files(values('-F', '--file'), command)
      const said = readable([...values('-m', '--message', '--author', '--trailer'), ...from.texts])
      before.isCommitting = true
      before.texts.push(...said.texts)
      before.files.push(...[...from.files, ...said.files].map(path => ({ path, folder: folder ?? '.' })))
      if (has('-a', '--all')) before.adds.push({ ...(folder === undefined ? {} : { folder }), paths: [], isForced: false })
      if (others.length > 0) before.adds.push({ ...(folder === undefined ? {} : { folder }), paths: others, isForced: false })
    } else if (verb === 'add' || verb === 'stage') {
      const { others, has } = argsOf(args, ['--chmod', '--pathspec-from-file'])
      const isAll = others.length === 0 || others.some(isUnknown)
      before.adds.push({ ...(folder === undefined ? {} : { folder }), ...(isAll ? {} : { paths: others }), isForced: has('-f', '--force') })
    } else if (verb === 'tag') {
      const { others, has, values } = argsOf(args, ['-m', '--message', '-F', '--file', '-u', '--local-user', '--sort', '--format', '--contains', '--points-at', '-n'])
      if (has('-d', '--delete', '-l', '--list') || others.length === 0) return void ({ folder, isLost } = here)
      const from = files(values('-F', '--file'), command)
      const said = readable([...values('-m', '--message'), ...from.texts])
      before.isTagging = true
      before.texts.push(...said.texts, others[0]!)
      before.files.push(...[...from.files, ...said.files].map(path => ({ path, folder: folder ?? '.' })))
      before.revs.push(...others.slice(1))
    } else if (verb !== undefined && ['merge', 'cherry-pick', 'rebase', 'checkout', 'switch', 'reset', 'pull', 'branch', 'am'].includes(verb)) {
      const { others, has, values } = argsOf(args, ['-b', '-B', '-c', '-C', '-m', '-M', '--message', '--orphan', '--onto'])
      const made = ['merge', 'pull', 'cherry-pick', 'rebase'].includes(verb) ? values('-m', '--message') : values('-b', '-B', '-c', '-C', '-m', '-M', '--orphan')
      before.texts.push(...made, ...(verb === 'branch' && !has('-d', '-D', '--delete') ? others : []))
      before.revs.push(...others, ...values('--onto'))
    } else if (verb === 'mv') before.texts.push(...args.slice(-1))

    ;({ folder, isLost } = here)
  }

  const readGh = (command: Command, rest: readonly string[]): void => {
    const [noun = '', verb = '', ...args] = rest
    if (noun === 'repo' && verb === 'create') {
      const { others, has, values } = argsOf(args, REPO_VALUED)
      const here = { folder, isLost }
      const texts = [...others, ...values('-d', '--description', '-h', '--homepage')]
      const source = values('-s', '--source')[0]
      if (source !== undefined) go(source)
      if (has('--push')) leave({ kind: 'push', what: 'new repository', texts, push: { specs: [], isAll: false, hasTags: false, followsTags: false, isNew: true } })
      else leave({ kind: 'text', what: 'new repository', texts })
      ;({ folder, isLost } = here)
    } else if (noun === 'gist' && (verb === 'create' || verb === 'new' || verb === 'edit')) {
      const { others, values } = argsOf(args, [...GIST_VALUED, '-a', '--add'])
      const named = verb === 'edit' ? [...others.slice(1), ...values('-a', '--add')] : others
      const from = files(named.length === 0 && verb !== 'edit' ? ['-'] : named, command)
      leave({ kind: 'text', what: 'gist', files: from.files, texts: [...from.texts, ...from.files.map(one => one.replace(/^.*[\\/]/, '')), ...values(...GIST_VALUED)] })
    } else if (['pr', 'issue', 'release'].includes(noun) && ['create', 'new', 'comment', 'edit', 'review', 'close', 'merge'].includes(verb)) {
      const { flags, others } = argsOf(args, GH_VALUED(noun, verb))
      const isFile = (one: { name: string }) => ['-F', '--body-file', '--notes-file'].includes(one.name)
      const from = files(flags.filter(isFile).map(one => one.value ?? ''), command)
      const said = readable(flags.filter(one => !isFile(one) && one.value !== undefined && !['-R', '--repo', '-T', '--template'].includes(one.name)).map(one => one.value!))
      leave({ kind: 'text', what: noun === 'pr' ? 'pull request' : noun, files: [...from.files, ...said.files], texts: [...from.texts, ...said.texts, ...others.map(one => one.replace(/^.*[\\/]/, ''))] })
    }
  }

  walk(scan(line, isPowerShell).items, isPowerShell)

  return exits
}
