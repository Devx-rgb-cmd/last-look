// Runs the plugin against real git, in throwaway repositories with local bare ones as the remote.
// Every push is then really made there, to see whether the private words would have arrived.
//   node --import ./tests/real-git/resolve.mjs tests/real-git/run.mjs [part of a case's name]
// P=1 prints how long each program took. GIT_BASH and PLUGIN can point elsewhere.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'last-look-'))
const plugin = path.resolve(process.env.PLUGIN ?? path.join(import.meta.dirname, '../..')), only = process.argv[2]
const { register } = await import(pathToFileURL(plugin + '/hooks/register.ts').href)
const BASH = process.env.GIT_BASH ?? (process.platform === 'win32' ? path.join(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../bin/bash.exe') : 'bash')
const WORDS = ['Rivertown', 'Jo Marsh', 'Zoë Århus', 'Приречный']
const TOKEN = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_')
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '', GIT_TERMINAL_PROMPT: '0' }

const engine = (cwd, words) => {
  const hooks = [], store = new Map(words.length ? [['words', words]] : [])
  const on = (ev, a, b) => { const h = { ev, fn: b ?? a }; hooks.push(h); return { catch: f => { h.c = f } } }
  register(on)
  const $ = {
    store: { get: async k => store.get(k), set: async (k, v) => void store.set(k, v), delete: async k => void store.delete(k) },
    env: { get: async k => (k === 'USERPROFILE' ? 'C:\\Users\\samwise' : undefined) },
    session: { cwd: async () => cwd },
    ui: { toast() {} }, command: { register: async () => {} },
    fs: { read: async (p, o) => { const f = path.resolve(cwd, p); if (o?.length) return fs.readFileSync(f).subarray(o.offset ?? 0, (o.offset ?? 0) + o.length).toString('utf8'); if (fs.statSync(f).size > 4194304) throw Error('too big'); return fs.readFileSync(f, 'utf8') },
          stat: async p => ({ size: fs.statSync(path.resolve(cwd, p)).size }) },
    process: { run: async (argv, o = {}) => {
      const t0 = Date.now()
      const r = spawnSync(argv[0], argv.slice(1), { cwd: o.cwd ? path.resolve(cwd, o.cwd) : cwd, input: o.stdin, maxBuffer: 1 << 30, timeout: o.timeoutMs ?? 30000, shell: /\.cmd$/.test(argv[0]), env: { ...ENV, ...o.env } })
      spent += Date.now() - t0
      if (process.env.P) console.log('   ', Date.now() - t0, 'ms', argv.slice(5, 9).join(' ').slice(0, 90))
      if (r.error) throw r.error
      const cut = b => b.subarray(0, 4194304).toString('utf8')
      return { exitCode: r.status ?? 1, stdout: cut(r.stdout), stderr: cut(r.stderr), isStdoutTruncated: r.stdout.length > 4194304, isStderrTruncated: false }
    } },
  }
  const h = hooks.find(x => x.ev === 'tool.call')
  return async (tool, command) => {
    const next = async () => ({ ran: true }); next.called = false
    try { return await h.fn($, { tool, command }, next) } catch (err) { return { ...(await h.c($, { tool, command }, next)), err: String(err) } }
  }
}
const sh = (cwd, s) => { const r = spawnSync(BASH, ['-c', s], { cwd, env: ENV, encoding: 'utf8', maxBuffer: 1 << 28 }); return r }
const must = (cwd, s) => { const r = sh(cwd, 'set -e\n' + s); if (r.status) throw Error(r.error ?? s + '\n' + r.stderr) }
let n = 0
let spent = 0
const fresh = () => {
  const d = path.join(T, 'r', path.basename(plugin) + '-' + process.pid + '-' + ++n)
  fs.mkdirSync(d, { recursive: true })
  must(d, `git init -q --bare origin.git; git init -q --bare other.git; git init -q -b main work; cd work
git config user.name Tester; git config user.email t@example.com; git config core.autocrlf false; git config commit.gpgsign false; git config tag.gpgsign false
git remote add origin ../origin.git; echo hi > a.txt; git add .; git commit -qm start; git push -q -u origin main`)
  return { d, w: path.join(d, 'work') }
}
// Ground truth: is any private thing in the bare repository's objects or ref names?
const leaked = bare => {
  const objs = spawnSync('git', ['cat-file', '--batch-all-objects', '--batch', '--unordered'], { cwd: bare, maxBuffer: 1 << 30 }).stdout ?? Buffer.alloc(0)
  const refs = spawnSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: bare }).stdout.toString()
  const all = (objs.toString('utf8') + objs.toString('utf16le') + objs.subarray(1).toString('utf16le') + refs).normalize('NFC').toLowerCase()
  return [...WORDS, TOKEN].some(x => all.includes(x.toLowerCase()) || all.replace(/\s+/g, ' ').includes(x.toLowerCase()))
}
const { cases } = await import('./cases.mjs')
let bad = 0, ok = 0
for (const c of cases({ TOKEN })) {
  if (c.tool === 'PowerShell' && process.platform !== 'win32') continue
  if (only && !c.name.includes(only)) continue
  const { d, w } = fresh()
  try {
    if (c.setup) must(w, c.setup)
    c.js?.(w, fs, s => must(w, s))
    const at = c.at ? path.join(w, c.at) : w
    spent = 0; const t = Date.now()
    const r = await engine(at, c.words ?? WORDS)(c.tool ?? 'Bash', c.cmd)
    const ms = Date.now() - t
    const got = r.deny ? (/could not/.test(r.deny) ? 'unsure' : 'block') : 'pass'
    let truth = ''
    if (c.real !== false) {
      const p = c.tool === 'PowerShell' ? spawnSync('powershell.exe', ['-NoProfile', '-Command', c.cmd], { cwd: at, env: ENV, encoding: 'utf8' }) : sh(at, c.cmd)
      truth = leaked(d + '/origin.git') || leaked(d + '/other.git') ? 'really leaks' : 'really clean'
      if (p.status) truth += ` (exit ${p.status}: ${p.stderr.trim().split('\n').pop()})`
    }
    const spill = r.deny && WORDS.some(x => r.deny.toLowerCase().includes(x.toLowerCase()))
    const good = (got === c.want || (c.want === 'block' && c.orUnsure && got === 'unsure')) && !spill && (!c.says || r.deny?.includes(c.says))
    good ? ok++ : bad++
    console.log(`${good ? 'ok  ' : 'BAD '} ${c.name} | want ${c.want}, got ${got} | ${truth} | ${ms}ms (own ${ms - spent})${spill ? ' | SPILLS THE WORD' : ''}${good && !process.env.V ? '' : '\n       ' + (r.err ?? '') + (r.deny ?? '').split('\n').slice(0, 5).join('\n       ')}`)
  } catch (err) { bad++; console.log('ERR ', c.name, String(err).slice(0, 400)) }
}
fs.rmSync(T, { recursive: true, force: true, maxRetries: 3 })
console.log(`\n${ok} as wanted, ${bad} not`)
process.exitCode = bad ? 1 : 0
