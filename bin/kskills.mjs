#!/usr/bin/env node
// kskills — personal agent-skills installer (feature-parity with vercel-labs/skills).
// Single-file, zero-dependency. Node >= 18. Deliberate divergence: add defaults to
// GLOBAL scope (personal bootstrap); upstream defaults to project scope.

import { spawn, spawnSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'
import path from 'node:path'

// 버전은 package.json 이 단일 진실 — 상수 복제는 0.2.1~0.2.3 내내 --version 거짓말을
// 낳았다. 발행 패키지·리포 모두 ../package.json 이 존재한다.
const VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '0.0.0' } catch { return '0.0.0' }
})()
const DEFAULT_SOURCE = process.env.KSKILLS_SOURCE || null // 공개 도구에 개인 기본소스 내장 없음 — env 로만 고정
const KSKILLS_HOME = path.resolve(expand(process.env.KSKILLS_HOME || path.join(os.homedir(), '.kskills')))
const REPOS_DIR = path.join(KSKILLS_HOME, 'repos')
const LOCK_FILE = path.join(KSKILLS_HOME, 'installs.json')
const REGISTRIES_FILE = path.join(KSKILLS_HOME, 'registries.json')
const REGISTRY_CACHE_DIR = path.join(KSKILLS_HOME, 'registry-cache') // REPOS_DIR 밖 — update의 캐시 GC 대상 아님
// 내장 레지스트리 없음 — 카탈로그는 사용자 registries.json 이 유일한 출처다.
// Bare-command layer: a skill shipping `command.md` also gets a user-level
// omp native command (~/.omp/agent/commands/<base>.md, priority 100). The
// frontmatter `name` keeps the qualified address as the invocation name.
// (~/.codex/commands was dropped: omp 18.x does not load that user dir at
// runtime — measured 2026-09-04; project-dir codex commands still work.)
const OMP_COMMANDS_DIR = path.join(os.homedir(), '.omp', 'agent', 'commands')
// Cross-skill machine-local state convention root (~/.local/state/skills —
// also hosts shared caches (jira-meta, git-repo-sync registry, graph-wiki index)).
// The single credential .env lives at its root: one machine, one address,
// every skill reads it (`metadata.requires-env` declares the keys).
const STATE_SKILLS_DIR = path.join(os.homedir(), '.local', 'state', 'skills')
const ENV_FILE = path.join(STATE_SKILLS_DIR, '.env')

// Size caps guard against memory blow-up from untrusted remotes — not against
// legitimate skill size. They were 10MB/25MB only because 0.2.0 copied the upstream
// defaults, never measured; real skills already exceed them (archify 22.9MB tar,
// anatomy 40MB via git clone, which bypassed the caps entirely — the ticket is that
// the SAME size passed or failed by source type). 2026-12-24 — 케이: 필요한 스킬은
// 받아야 하고 크기로 막는 건 결함.
const LIMIT_DEFAULTS = { dl: 100 * 1024 * 1024, ex: 1024 * 1024 * 1024, files: 10000 }
// 두 상한은 이름대로 따로 푼다.
//   --no-dl-size-limit / SKILLS_NO_DL_SIZE_LIMIT — 다운로드 바이트 상한 해제
//   --no-ex-size-limit / SKILLS_NO_EX_SIZE_LIMIT — 해제(디스크) 바이트 상한 해제
// 해제 상한은 압축 폭탄(tarball 1MB → 해제 수 GB)의 유일한 방어선이라 1GB 백스톱을
// 기본으로 둔다. 파일 수 상한(EX_MAX_FILES)은 디스크가 아니라 inode 폭주 방지다.
const NO_DL_LIMIT = process.argv.includes('--no-dl-size-limit') || /^(1|true|yes)$/i.test(process.env.SKILLS_NO_DL_SIZE_LIMIT || '')
const NO_EX_LIMIT = process.argv.includes('--no-ex-size-limit') || /^(1|true|yes)$/i.test(process.env.SKILLS_NO_EX_SIZE_LIMIT || '')
const capOr = (envName, fallback, unbounded = false) => {
  if (unbounded) return Infinity
  const v = Number(process.env[envName])
  return Number.isFinite(v) && v > 0 ? v : fallback
}
const DL_MAX_BYTES = capOr('SKILLS_DOWNLOAD_MAX_BYTES', LIMIT_DEFAULTS.dl, NO_DL_LIMIT)
const EX_MAX_BYTES = capOr('SKILLS_EXTRACT_MAX_BYTES', LIMIT_DEFAULTS.ex, NO_EX_LIMIT)
const EX_MAX_FILES = capOr('SKILLS_EXTRACT_MAX_FILES', LIMIT_DEFAULTS.files)

const BASE_AGENT_TABLE = {
  'aider-desk': ['.aider-desk/skills', '~/.aider-desk/skills'],
  'amp': ['.agents/skills', '~/.config/agents/skills'],
  'replit': ['.agents/skills', '~/.config/agents/skills'],
  'universal': ['.agents/skills', '~/.config/agents/skills'],
  'antigravity': ['.agents/skills', '~/.gemini/antigravity/skills'],
  'antigravity-cli': ['.agents/skills', '~/.gemini/antigravity-cli/skills'],
  'astrbot': ['data/skills', '~/.astrbot/data/skills'],
  'autohand-code': ['.autohand/skills', '~/.autohand/skills'],
  'augment': ['.augment/skills', '~/.augment/skills'],
  'bob': ['.bob/skills', '~/.bob/skills'],
  'claude-code': ['.claude/skills', '~/.claude/skills'],
  'openclaw': ['skills', '~/.openclaw/skills'],
  'cline': ['.agents/skills', '~/.agents/skills'],
  'dexto': ['.agents/skills', '~/.agents/skills'],
  'kimi-code-cli': ['.agents/skills', '~/.agents/skills'],
  'loaf': ['.agents/skills', '~/.agents/skills'],
  'warp': ['.agents/skills', '~/.agents/skills'],
  'zed': ['.agents/skills', '~/.agents/skills'],
  'codearts-agent': ['.codeartsdoer/skills', '~/.codeartsdoer/skills'],
  'codebuddy': ['.codebuddy/skills', '~/.codebuddy/skills'],
  'codemaker': ['.codemaker/skills', '~/.codemaker/skills'],
  'codestudio': ['.codestudio/skills', '~/.codestudio/skills'],
  'codex': ['.agents/skills', '~/.codex/skills'],
  'command-code': ['.commandcode/skills', '~/.commandcode/skills'],
  'continue': ['.continue/skills', '~/.continue/skills'],
  'cortex': ['.cortex/skills', '~/.snowflake/cortex/skills'],
  'crush': ['.crush/skills', '~/.config/crush/skills'],
  'cursor': ['.agents/skills', '~/.cursor/skills'],
  'deepagents': ['.agents/skills', '~/.deepagents/agent/skills'],
  'devin': ['.devin/skills', '~/.config/devin/skills'],
  'droid': ['.factory/skills', '~/.factory/skills'],
  'eve': ['agent/skills', null],
  'firebender': ['.agents/skills', '~/.firebender/skills'],
  'forgecode': ['.forge/skills', '~/.forge/skills'],
  'gemini-cli': ['.agents/skills', '~/.gemini/skills'],
  'github-copilot': ['.agents/skills', '~/.copilot/skills'],
  'goose': ['.goose/skills', '~/.config/goose/skills'],
  'grok': ['.grok/skills', '~/.grok/skills'],
  'hermes-agent': ['.hermes/skills', '~/.hermes/skills'],
  'inference-sh': ['.inferencesh/skills', '~/.inferencesh/skills'],
  'jazz': ['.jazz/skills', '~/.jazz/skills'],
  'junie': ['.junie/skills', '~/.junie/skills'],
  'iflow-cli': ['.iflow/skills', '~/.iflow/skills'],
  'kilo': ['.kilocode/skills', '~/.kilocode/skills'],
  'kimchi': ['.kimchi/skills', '~/.config/kimchi/harness/skills'],
  'kiro-cli': ['.kiro/skills', '~/.kiro/skills'],
  'kode': ['.kode/skills', '~/.kode/skills'],
  'lingma': ['.lingma/skills', '~/.lingma/skills'],
  'mcpjam': ['.mcpjam/skills', '~/.mcpjam/skills'],
  'minimax-code': ['.minimax/skills', '~/.minimax/skills'],
  'mistral-vibe': ['.vibe/skills', '~/.vibe/skills'],
  'moxby': ['.moxby/skills', '~/.moxby/skills'],
  'mux': ['.mux/skills', '~/.mux/skills'],
  'opencode': ['.agents/skills', '~/.config/opencode/skills'],
  'openhands': ['.openhands/skills', '~/.openhands/skills'],
  'ona': ['.ona/skills', '~/.ona/skills'],
  'pi': ['.pi/skills', '~/.pi/agent/skills'],
  'posit-assistant': ['.posit/assistant/skills', '~/.posit/assistant/skills'],
  'qoder': ['.qoder/skills', '~/.qoder/skills'],
  'qoder-cn': ['.qoder/skills', '~/.qoder-cn/skills'],
  'qwen-code': ['.qwen/skills', '~/.qwen/skills'],
  'reasonix': ['.reasonix/skills', '~/.reasonix/skills'],
  'rovodev': ['.rovodev/skills', '~/.rovodev/skills'],
  'roo': ['.roo/skills', '~/.roo/skills'],
  'tabnine-cli': ['.tabnine/agent/skills', '~/.tabnine/agent/skills'],
  'terramind': ['.terramind/skills', '~/.terramind/skills'],
  'tinycloud': ['.tinycloud/skills', '~/.tinycloud/skills'],
  'trae': ['.trae/skills', '~/.trae/skills'],
  'trae-cn': ['.trae/skills', '~/.trae-cn/skills'],
  'windsurf': ['.windsurf/skills', '~/.codeium/windsurf/skills'],
  'zcode': ['.zcode/skills', '~/.zcode/skills'],
  'zencoder': ['.zencoder/skills', '~/.zencoder/skills'],
  'zenflow': ['.zencoder/skills', '~/.zencoder/skills'],
  'neovate': ['.neovate/skills', '~/.neovate/skills'],
  'pochi': ['.pochi/skills', '~/.pochi/skills'],
  'promptscript': ['.agents/skills', null],
  'adal': ['.adal/skills', '~/.adal/skills'],
}

// Agent dirs: [projectPath, globalPath|null]. 'agents' is a kskills alias for the
// shared ~/.agents/skills dir (cline/warp/zed family).
const AGENT_TABLE = {
  ...BASE_AGENT_TABLE,
  'agents': ['.agents/skills', '~/.agents/skills'],
}

// Default-install targets beyond the shared agents farm: market-share-leading
// harnesses (2026 order: Claude Code > Codex > Copilot CLI > Gemini CLI >
// Cursor > OpenCode > Amp) plus pi (opt-in daily-driver harness — not market-ranked).
// omp needs no entry: projectAll() feeds it from the farm on every mutation.
// A harness joins the default only when its binary is on PATH or, for desktop
// apps, its bundle exists — a skills-dir footprint is NOT proof of install
// (installSkill mkdirs it, so a dir-based check would self-perpetuate).
const MARKET_AGENTS = [
  ['claude-code', ['claude']],
  ['codex', ['codex']],
  ['github-copilot', ['copilot']],
  ['gemini-cli', ['gemini']],
  ['cursor', ['cursor-agent', 'cursor']],
  ['opencode', ['opencode']],
  ['amp', ['amp']],
  ['pi', ['pi']],
]

// Desktop-app harnesses (no PATH binary by default): the app bundle itself is
// the install proof. Bundle name per agent; roots overridable for tests.
const DESKTOP_APP_BUNDLES = { 'cursor': ['Cursor.app'] }
const APP_ROOTS = () => (process.env.KSKILLS_APPLICATIONS_DIRS ?? '/Applications:~/Applications')
  .split(':').filter(Boolean)

function hasBinary(names) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  return names.some(n => dirs.some(d => {
    const p = path.join(d, n)
    // accessSync 는 성공해도 undefined 를 반환 — boolean 으로 환원해 some 에 돌려준다
    try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile() } catch { return false }
  }))
}

function hasAppBundle(agent) {
  const bundles = DESKTOP_APP_BUNDLES[agent] ?? []
  return bundles.some(b => APP_ROOTS().some(r => fs.existsSync(path.join(expand(r), b))))
}

// Agents checked by default: the shared farm plus installed market leaders.
// KSKILLS_DEFAULT_AGENTS (comma-separated) overrides detection — CI/scripts
// pin the set; empty value forces farm-only (pre-change behavior).
function defaultAgents() {
  const pinned = (process.env.KSKILLS_DEFAULT_AGENTS ?? '').trim()
  if (pinned) return pinned.split(',').map(s => s.trim()).filter(Boolean)
  if (process.env.KSKILLS_DEFAULT_AGENTS === '') return ['agents']
  return ['agents', ...MARKET_AGENTS.filter(([a, bins]) => hasBinary(bins) || hasAppBundle(a)).map(([a]) => a)]
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '_template'])
// Agent Skills spec name: lowercase alnum segments joined by single hyphens,
// 1-64 chars (no leading/trailing/consecutive hyphens).
const SPEC_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
// Qualified identity name (cc-lib convention): `plugin:skill`. Display/matching
// only — install dir stays the normalized dirname.
const QUAL_NAME = /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', LANG: 'C', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -oBatchMode=yes' }
const GITHUB_TOKEN_ENV = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''
// 인증은 오직 두 경로뿐: (1) 명시적 env 토큰 (2) gh auth token 1회성 호출(10s).
// 앰비언트 git credential helper(git 내부에서 gh auth git-credential)는
// 간헐적 무한 대기의 원인이라 kskills git 호출에서 전부 차단한다.
let GITHUB_TOKEN_CACHE
function githubToken() {
  if (GITHUB_TOKEN_ENV) return GITHUB_TOKEN_ENV
  if (GITHUB_TOKEN_CACHE !== undefined) return GITHUB_TOKEN_CACHE
  const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 10_000, env: GIT_ENV })
  GITHUB_TOKEN_CACHE = r.status === 0 && r.stdout ? r.stdout.trim() : ''
  return GITHUB_TOKEN_CACHE
}
const NO_HELPER = ['-c', 'credential.helper=', '-c', 'credential.https://github.com.helper='] // 빈값 = 헬퍼 목록 리셋
// --- engine/CLI split ------------------------------------------------------------
// Library consumers (kskills-app) import the command engine without a terminal:
// output is captured into a per-call sink and die() raises instead of exiting.
// CLI invocations (no active sink) keep the exact original behavior.
import { AsyncLocalStorage } from 'node:async_hooks'

class KskillsError extends Error {
  constructor(msg, code = 1) { super(String(msg)); this.name = 'KskillsError'; this.code = code }
}

const logContext = new AsyncLocalStorage()

function out(...args) {
  const line = args.length === 1 ? String(args[0]) : args.join(' ')
  const ctx = logContext.getStore()
  if (ctx) { ctx.events.push(line); ctx.onEvent?.(line); return }
  console.log(...args)
}

function die(msg, code = 1) {
  const ctx = logContext.getStore()
  if (ctx) throw new KskillsError(msg, code)
  process.stderr.write(`error: ${msg}\n`)
  process.exit(code)
}

function expand(p) {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
}

// Membership comparisons need filesystem identity, not string identity:
// resolve relative args and dereference symlinks (/tmp → /private/tmp on macOS).
function normPath(p) {
  const r = path.resolve(expand(String(p)))
  try { return fs.realpathSync(r) } catch { return r }
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: GIT_ENV, timeout: 120_000, ...opts })
  const err = r.error ? String(r.error.message) : ''
  return { ok: r.status === 0 && !r.error, out: `${r.stdout || ''}${r.stderr || ''}${err}`, stdout: r.stdout || '' }
}

// scope: 'global' | 'project'. Returns absolute agent skill dirs for given ids.
// optional: skip agents with no path for this scope instead of dying.
function agentDirs(scope, ids, { optional = false } = {}) {
  const dirs = []
  for (const a of ids) {
    const t = AGENT_TABLE[a]
    if (!t) die(`unknown agent: ${a} (use -a '*' or run: kskills help)`)
    const p = scope === 'project' ? t[0] : t[1]
    if (!p) {
      if (optional) continue
      die(`agent ${a} is project-only (no global path)`)
    }
    dirs.push(scope === 'project' ? path.resolve(p) : expand(p))
  }
  return dirs
}

function readLock() {
  try { return JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')) } catch { return [] }
}

function writeLock(records) {
  fs.mkdirSync(KSKILLS_HOME, { recursive: true })
  // process-unique tmp name: concurrent kskills runs must never consume each
  // other's staging file (fixed-name rename races crashed mid-install)
  const tmp = `${LOCK_FILE}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2))
  fs.renameSync(tmp, LOCK_FILE)
}

// Serialize read-modify-write lock mutations across concurrent processes.
// O_EXCL lockfile with bounded retry; a stale lock (holder crashed) breaks
// after 30s.
function withLockFile(fn) {
  const lock = LOCK_FILE + '.lock'
  fs.mkdirSync(KSKILLS_HOME, { recursive: true })
  const STALE_MS = 30_000
  const deadline = Date.now() + STALE_MS + 5_000 // wait PAST the stale threshold — a dead holder's lock must always break before we give up
  for (;;) {
    let fd
    try { fd = fs.openSync(lock, 'wx') } catch (e) {
      if (e.code !== 'EEXIST') throw e
      const st = fs.statSync(lock, { throwIfNoEntry: false })
      if (st && Date.now() - st.mtimeMs > STALE_MS) { try { fs.rmSync(lock, { force: true }) } catch { /* racing */ } }
      if (Date.now() > deadline) throw new Error('kskills lock timeout — another kskills process holds the lock')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
      continue
    }
    fs.closeSync(fd)
    try { return fn() } finally { try { fs.rmSync(lock, { force: true }) } catch { /* already gone */ } }
  }
}

// --- 설치 원장 (0.3.0: 소유자 확정 — farm 원본 1개 + 하네스 링크) -----------
// 레코드 = (skill, source) 단위 1행:
//   skill  farm 내 정규화 dirname (name=dirname)
//   source 해소된 url/경로 — 근원(provenance)
//   links  하네스 링크 id 목록. 전역 링크 '<agentId>', 프로젝트 링크
//          '<agentId>@<absDir>' (프로젝트 dir 은 cwd 의존 — 스스로 경로를 밝힌다).
//          farm 자신은 원본 소재이므로 links 에 오지 않는다.
//   method 'original' — farm 정규화 원본 | 'live' — farm 원본이 곧 소스 live 심볼릭
//   farm   프로젝트 스코프 원본의 farm 절대경로 (전역 레코드는 생략 = 기본 farm)
// 구 스키마(레코드에 하네스별 dir 필드·method 'copy')는 update 시작 시 1회
// 자동 마이그레이션된다 (migrateLedger).

const GLOBAL_FARM = agentDirs('global', ['agents'])[0]
const farmDirOf = (rec) => rec?.farm ?? GLOBAL_FARM

// 링크 id → 실제 하네스 디렉터리. '@' 앞은 agentId, 뒤는 절대경로(프로젝트).
function linkDirOf(link) {
  const at = link.indexOf('@')
  if (at >= 0) return link.slice(at + 1)
  return agentDirs('global', [link], { optional: true })[0] ?? null
}
const linkAgentOf = (link) => (link.includes('@') ? link.slice(0, link.indexOf('@')) : link)
const linkTagOf = (link) => (link.includes('@') ? `${link.slice(0, link.indexOf('@'))}(p)` : link)

const recLinks = (rec) => (Array.isArray(rec?.links) ? rec.links : [])
const recLinkDirs = (rec) => recLinks(rec).map(linkDirOf).filter(Boolean)
// 링크 슬롯 선점 판정 — 슬롯에 foreign 실디렉터리(우리 심볼릭 아닌 것)가
// 있으면 harnessLink 는 이 링크를 만들지 못한다({ok:false}).
const linkSlotTaken = (agentDir, base) => {
  let st
  try { st = fs.lstatSync(path.join(agentDir, base)) }
  catch { return false } // ENOTDIR 등 판정 불가 — 설치 단계(harnessLink)에서 제대로 죽는다
  return Boolean(st && !st.isSymbolicLink())
}

// ours-판정: 경로가 farm 원본을 가리키는 심볼릭 링크인가. 철거(remove 계열)와
// 원장 links 정리(add)의 안전장치 — foreign 실디렉터리·타겟 심볼릭은 남의
// 자산이므로 원장의 agentId 가 가리키더라도 절대 지우지 않는다(M1 방어층).
function isOursSymlink(p, farm, skill) {
  let want
  try { want = fs.readlinkSync(p) } catch { return false }
  return path.resolve(path.dirname(p), want) === path.join(farm, skill)
}

const isLegacyRecord = (r) => r && typeof r.dir === 'string'
const lockHasLegacy = (records = readLock()) => records.some(isLegacyRecord)

// 구 원장 잔존 시 뮤테이션 명령은 마이그레이션(update) 먼저 요구한다 —
// 반쪽 제거·반쪽 설치보다 즉사가 낫다.
function requireNewLedger(cmd) {
  if (lockHasLegacy()) die(`${cmd}: 구 스키마 원장(dir 필드) 발견 — 먼저 kskills update (자동 마이그레이션)`)
}

function lockFindBySkill(skill) {
  return readLock().find(r => r.skill === skill)
}

// 멱등 upsert — (skill) 단위 1행. 재 add 는 행을 늘리지 않는다. oldSkills 는
// 이 기록이 대체하는 옛 key 행들(개명 추적) — 같은 원자적 쓰기에서 제거한다:
// 옛 행이 남으면 list phantom 행·update 이중 refresh 가 영구 재발한다(M2).
function lockUpsert(rec, oldSkills = []) {
  const gone = new Set(oldSkills)
  withLockFile(() => {
    const all = readLock().filter(r => r.skill !== rec.skill && !gone.has(r.skill))
    all.push(rec)
    writeLock(all)
  })
}

function lockDrop(skill) {
  withLockFile(() => writeLock(readLock().filter(r => r.skill !== skill)))
}

// --- args -------------------------------------------------------------------

function parseArgs(argv) {
  const flags = { agent: [], skill: [] }
  const pos = []
  const VAL_FLAGS = { '-a': 'agent', '--agent': 'agent', '-s': 'skill', '--skill': 'skill' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') flags.help = true
    else if (a === '-v' || a === '--version') flags.version = true
    else if (a === '-l' || a === '--list') flags.list = true
    else if (a === '-g' || a === '--global') flags.global = true
    else if (a === '-p' || a === '--project') flags.project = true
    else if (a === '--copy') flags.copy = true
    else if (a === '--all') flags.all = true
    else if (a === '--no-dl-size-limit') flags.noDlSizeLimit = true
    else if (a === '--no-ex-size-limit') flags.noExSizeLimit = true
    else if (a === '--no-migrate') flags.noMigrate = true
    else if (a === '--broken') flags.broken = true
    else if (a === '--emit') flags.emit = true
    else if (a === '--load') flags.load = true
    else if (a === '--check') flags.check = true
    else if (a === '--refresh') flags.refresh = true
    else if (a === '--source') {
      const v = argv[++i]
      if (!v || (v.startsWith('-') && v.length > 1)) die(`missing value for ${a}`)
      flags.source = v
    }
    else if (a.startsWith('--source=')) flags.source = a.slice(9)
    else if (a === '--') { pos.push(...argv.slice(i + 1)); break }
    else if (a in VAL_FLAGS) {
      const v = argv[++i]
      if (!v || (v.startsWith('-') && v.length > 1)) die(`missing value for ${a}`)
      flags[VAL_FLAGS[a]].push(...v.split(',').filter(Boolean))
    }
    else if (a.startsWith('--agent=')) flags.agent.push(...a.slice(8).split(',').filter(Boolean))
    else if (a.startsWith('--skill=')) flags.skill.push(...a.slice(8).split(',').filter(Boolean))
    else if (a.startsWith('-') && a !== '-') die(`unknown option: ${a}`)
    else pos.push(a)
  }
  return { flags, pos }
}

// --- skill discovery --------------------------------------------------------

function parseFrontmatter(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return {} }
  return parseFrontmatterContent(text)
}

// Identity keys a skill answers to: frontmatter name plus its v1 address
// (normalized copies keep the address in a custom field).
function frontmatterKeys(file) {
  const fm = parseFrontmatter(file)
  return [fm.name, typeof fm.address === 'string' ? fm.address : ''].filter(Boolean)
}

// Discovery contract (mirrors vercel-labs/skills v1.5.23):
// 1. root SKILL.md          → single-skill source
// 2. priority containers    → root (depth 1), skills/ (+ .curated/.experimental/.system)
//                             and plugin skill dirs (from .claude-plugin manifests),
//                             each walked 3 deep; a dir with SKILL.md is a skill root
//                             and is not descended into
// 3. fallback               → if nothing found, full recursive walk to depth 5
// Duplicate skill names are dropped (first occurrence wins).
function pluginSkillDirs(root) {
  const dirs = []
  const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null } }
  const add = (base, skills) => {
    for (const s of Array.isArray(skills) ? skills : []) {
      if (typeof s === 'string') dirs.push(path.dirname(path.join(base, s)))
    }
    dirs.push(path.join(base, 'skills'))
  }
  const marketplace = readJson(path.join(root, '.claude-plugin', 'marketplace.json'))
  if (marketplace) {
    const pluginRoot = path.join(root, marketplace.metadata?.pluginRoot ?? '')
    for (const p of marketplace.plugins ?? []) {
      if (typeof p?.source !== 'string' && p?.source !== undefined) continue
      add(path.join(pluginRoot, p?.source ?? ''), p?.skills)
    }
  }
  const plugin = readJson(path.join(root, '.claude-plugin', 'plugin.json'))
  if (plugin) add(root, plugin.skills)
  return dirs
}

function discoverSkills(root) {
  if (fs.existsSync(path.join(root, 'SKILL.md'))) return [root]

  const out = []
  const seenDirs = new Set()
  const seenNames = new Set()
  const tryAdd = (dir) => {
    if (seenDirs.has(dir) || !fs.existsSync(path.join(dir, 'SKILL.md'))) return false
    seenDirs.add(dir)
    const name = parseFrontmatter(path.join(dir, 'SKILL.md')).name || path.basename(dir)
    if (seenNames.has(name)) return true
    seenNames.add(name)
    out.push(dir)
    return true
  }
  const walkContainer = (dir, depth, maxDepth) => {
    let ents
    try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue
      const child = path.join(dir, e.name)
      if (tryAdd(child) || depth >= maxDepth) continue
      walkContainer(child, depth + 1, maxDepth)
    }
  }

  walkContainer(root, 1, 1) // direct children only
  for (const c of ['skills', 'skills/.curated', 'skills/.experimental', 'skills/.system'])
    walkContainer(path.join(root, c), 1, 3)
  for (const d of pluginSkillDirs(root)) walkContainer(d, 1, 3)

  if (!out.length) {
    const walkAll = (dir, depth) => {
      if (depth > 5) return
      tryAdd(dir)
      let ents
      try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const e of ents) {
        if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue
        walkAll(path.join(dir, e.name), depth + 1)
      }
    }
    walkAll(root, 0)
  }
  return out
}

function skillInfo(dir) {
  const fm = parseFrontmatter(path.join(dir, 'SKILL.md'))
  let base = path.basename(dir)
  let desc = fm.description || ''
  const raw = fm.name || ''
  const qual = QUAL_NAME.test(raw)
  // normalized strict-name copies keep their v1 address in a custom field;
  // identity (dedup, projections) always prefers the address
  // Prefer the explicit v1 address field; v1 sources carry the qualified
  // address in `name` itself — derive it so catalog emit (address/family)
  // covers both source shapes.
  const addr = (typeof fm.address === 'string' && QUAL_NAME.test(fm.address) ? fm.address : '')
    || (qual ? raw : '')
  // The install dir must be spec-valid. A non-spec dirname is a source-root
  // artifact (single-skill sources install the cache root, whose basename is
  // the internal cache id) — fall back to the authored name, qualified names
  // normalized to their dashed form.
  if (!SPEC_NAME.test(base)) {
    // address(qualified)도 dir명으로 쓰일 때는 dashed 정규화 필수 — 콜론 dir 방지
    // (2026-11-17 감사: root-skill 소스 + address → ks-research:tools 같은 콜론 dir 실측).
    const n = (addr || (qual ? raw.replace(/[^A-Za-z0-9-]/g, '-') : SPEC_NAME.test(raw) ? raw : '')).replace(/[^A-Za-z0-9-]/g, '-')
    if (n) base = n
  }
  const name = addr || ((SPEC_NAME.test(raw) || qual) && raw.length <= 64 ? raw : base)
  const meta = fm.metadata ?? ''
  const metaObj = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : null
  return {
    dir, name, base, address: addr, desc,
    mismatch: Boolean(raw) && raw !== base && !qual,
    internal: metaObj ? metaObj.internal === 'true' : /internal:\s*true/.test(String(meta)),
    requiresEnv: metaObj ? parseEnvList(metaObj['requires-env']) : null,
  }
}

// requires-env value: `[A, B]` bracketed or whitespace-separated — parse both
// forms up front so a source-validation fallback (brackets rejected) needs no
// CLI change. Only shell-identifier keys survive: the --load preamble emits
// them into shell guard lines verbatim.
function parseEnvList(v) {
  if (v == null) return null
  if (Array.isArray(v)) {
    const k = v.map(x => String(x).trim()).filter(x => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x))
    return k.length ? k : null
  }
  const s = String(v).trim()
  if (!s) return null
  const inner = s.match(/^\[(.*)\]$/)
  const parts = (inner ? inner[1] : s).split(inner ? ',' : /\s+/)
  const keys = parts.map(x => x.replace(/^["']|["']$/g, '').trim())
    .filter(x => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x))
  return keys.length ? keys : null
}

// --- source resolution --------------------------------------------------------

function gitId(url) {
  const clean = url.replace(/\.git$/, '')
  const parts = clean.split(/[/:]/).filter(Boolean)
  return parts.slice(-2).map(segEsc).join('__') || clean.replace(/[^A-Za-z0-9_.-]/g, '_')
}

// Escape '_' so owner/repo segments containing '__' cannot collide in cache ids.
const segEsc = (p) => p.replace(/_/g, '_u')

// 토큰을 싣을 수 있는 호스트 — github.com 과 GITHUB_URL env 이 가리키는
// GHE(엔터프라이즈 호스트). 무차별 주입은 남의 호스트에 토큰을
// 흘리는 일이라 게이트 없이는 하지 않는다(2026-10-10 farm 실측).
const GITHUB_HOSTS = (() => {
  const hosts = new Set(['github.com'])
  const u = process.env.GITHUB_URL
  if (u) { try { hosts.add(new URL(u).host) } catch { /* 비URL 값은 무시 */ } }
  return hosts
})()
function withToken(url) {
  const t = githubToken()
  if (!t) return url
  const h = /^https:\/\/([^/@]+)\//.exec(url)?.[1]
  if (!h || !GITHUB_HOSTS.has(h)) return url
  return url.replace(/^https:\/\//, `https://x-access-token:${t}@`)
}

const redact = (s) => {
  let out = s
  for (const t of [GITHUB_TOKEN_ENV, GITHUB_TOKEN_CACHE].filter(Boolean)) out = out.replaceAll(t, '***')
  return out
}

// Stream to `sink` (a writable fd/path) so the whole body never sits in memory.
// Returns bytes written. Chunks are written and dropped; peak memory is one chunk.
async function fetchToFile(url, maxBytes, dest, { fatal = true } = {}) {
  const fail = (msg) => { if (!fatal) throw new Error(msg); die(msg) }
  const ctrl = new AbortController()
  // 20s of NO PROGRESS aborts; every chunk pushes the deadline out. A total-time
  // cap was tried first and aborted healthy downloads: the same 60MB tarball
  // measured 11.8 / 15.3 / 17.7 / 29.8 / 38.1s across 5 runs (2026-12-25, same
  // link). The spread is our bandwidth, not the source, so what we refuse is a
  // stalled transfer — one that delivers nothing for 20s — not a large one.
  let timer = setTimeout(() => ctrl.abort(), 20_000)
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), 20_000) }
  const out = fs.openSync(dest, 'w')
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' })
    if (!res.ok) fail(`download failed (${res.status}): ${url}`)
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > maxBytes) fail(`download exceeds limit (${declared} > ${maxBytes} bytes): ${url}`)
    const reader = res.body.getReader()
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bump()
      total += value.length
      if (total > maxBytes) {
        try { await reader.cancel() } catch { /* already closed */ }
        fail(`download exceeds limit (${total} > ${maxBytes} bytes): ${url}`)
      }
      fs.writeSync(out, value)
    }
    return total
  } catch (e) {
    if (e && e.message && /limit|status/.test(e.message)) fail(e.message)
    fail(`fetch failed: ${url} — ${redact(String(e.message || e))}`)
  } finally { clearTimeout(timer); try { fs.closeSync(out) } catch { /* already closed */ } }
}

// Small bodies (metadata) stay in memory; the caller caps them tightly.
async function fetchWithLimits(url, maxBytes, { fatal = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kskills-fetch-'))
  const file = path.join(tmp, 'body')
  try {
    await fetchToFile(url, maxBytes, file, { fatal })
    return fs.readFileSync(file)
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* best effort */ } }
}

async function wellKnownSource(host, { fatal = true, quiet = false } = {}) {
  const fail = (msg) => { if (!fatal) throw new Error(msg); die(msg) }
  const base = host.startsWith('http') ? host.replace(/\/$/, '') : `https://${host}`
  const buf = await fetchWithLimits(`${base}/.well-known/agent-skills/metadata.json`, 1024 * 1024, { fatal })
  let meta
  try { meta = JSON.parse(buf.toString('utf8')) } catch { fail(`invalid well-known metadata from ${base}`) }
  for (const s of meta.sources ?? []) {
    if (typeof s !== 'string') continue
    try {
      const src = await resolveSource(s, { fatal: false, quiet })
      // verify ACQUISITION, not just resolution — a candidate that resolves
      // but cannot be obtained (dead .git URL) must fall through to the next.
      // quiet — emit 경로의 검증 클론 안내도 stdout 을 오염시킨다(#9 3차).
      if (src.kind === 'github' || src.kind === 'git') obtainGit(src, { fatal: false, quiet })
      return src
    } catch { /* try next candidate */ }
  }
  fail(`well-known metadata at ${base} has no usable source`)
}

function registriesConfig() {
  let cfg = { default: null, registries: {} }
  try {
    const j = JSON.parse(fs.readFileSync(REGISTRIES_FILE, 'utf8'))
    if (j && typeof j.registries === 'object') cfg.registries = { ...j.registries }
    if (j && typeof j.default === 'string') cfg.default = j.default
  } catch { /* 파일 없으면 빈 상태 — 온보딩 안내로 이어진다 */ }
  cfg.default ??= Object.keys(cfg.registries)[0] ?? null
  if (process.env.KSKILLS_REGISTRY) {
    if (cfg.default) cfg.registries[cfg.default] = process.env.KSKILLS_REGISTRY // env 는 default 의 URL 을 덮어쓴다 (기존 의미 유지)
    else { cfg.registries.default = process.env.KSKILLS_REGISTRY; cfg.default = 'default' }
  }
  if (cfg.default && !cfg.registries[cfg.default]) die(`registries.json: 알 수 없는 default '${cfg.default}' — 등록됨: ${Object.keys(cfg.registries).join(', ')}`)
  return cfg
}

// 문법: <skill>[@<registry>] — 두 형식만 있다: family:slug (bare, 콜론이 판별자)
// 와 skill@registry (@접미가 명시 신호). 그 외(선행 @ 포함)는 일반 해소
// 실패로 떨어진다. 콜론·@접미 없는 bare 단어를 열어주면 오타가 즉시 에러
// 대신 네트워크 왕복이 된다.
function parseRegistryExpr(src) {
  const m = String(src).match(/^([A-Za-z0-9_.:-]+?)(?:@([A-Za-z0-9_.-]+))?$/)
  if (!m) return null
  const [, skill, registry] = m
  if (!registry && !skill.includes(':')) return null
  return { skill, registry }
}

function registryLoad(name, { refresh = false, quiet = false } = {}) {
  const cfg = registriesConfig()
  const url = cfg.registries[name]
  if (!url) die(`알 수 없는 레지스트리: '${name}' — 등록됨: ${Object.keys(cfg.registries).join(', ')} (${REGISTRIES_FILE})`)
  const dir = path.join(REGISTRY_CACHE_DIR, name)
  const has = fs.existsSync(path.join(dir, '.git'))
  const st = fs.statSync(dir, { throwIfNoEntry: false })
  if (!has || refresh || !st || Date.now() - st.mtimeMs > 10 * 60_000) {
    const run = (args, cwd) => {
      const r = spawnSync('git', args, { encoding: 'utf8', timeout: 60_000, cwd })
      if (r.status !== 0) die(`레지스트리 가져오기 실패: git ${args[0]} (${name})\n${(r.stderr || '').trim().split('\n')[0]}`)
    }
    if (has) {
      // 캐시는 폐기 가능 — 발행 단일 리비전(force-push) 등 비-ff 원격은 폐기 후 재클론.
      const pull = spawnSync('git', ['pull', '--ff-only', url, 'HEAD'], { encoding: 'utf8', timeout: 60_000, cwd: dir })
      if (pull.status !== 0) {
        // quiet(스크립트 소비 --emit)에서는 stdout 순수성 유지 — 진행 안내는 stderr
        const notice = `! 레지스트리 캐시 비-ff (재클론): ${name} — ${(pull.stderr || '').trim().split('\n')[0]}`
        quiet ? process.stderr.write(notice + '\n') : out(notice)
        fs.rmSync(dir, { recursive: true, force: true })
        fs.mkdirSync(path.dirname(dir), { recursive: true })
        run(['clone', '--depth', '1', url, dir])
      }
    } else {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.mkdirSync(path.dirname(dir), { recursive: true })
      run(['clone', '--depth', '1', url, dir])
    }
    fs.utimesSync(dir, new Date(), new Date())
  }
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'registry.json'), 'utf8')) }
  catch { die(`registry.json 파싱 실패: ${path.join(dir, 'registry.json')} (${name})`) }
}

// 명시 레지스트리 우선, 없으면 default → 나머지 등록 순으로 찾는다.
function registryFindEntry(skill, registryName, { quiet = false } = {}) {
  const cfg = registriesConfig()
  const order = registryName ? [registryName] : [cfg.default, ...Object.keys(cfg.registries).filter((r) => r !== cfg.default)].filter(Boolean) // 미설정 default(null) 는 탐색 순서에서 배제 — 'null' 레지스트리 누출 방지(11차)
  for (const r of order) {
    const e = registryLoad(r, { quiet }).entries.find((x) => x.name === skill)
    if (e) return { entry: e, registry: r }
  }
  // 대시 형식 → 콜론 표준형 유추 (name의 ':' 를 '-'로 정규화해 유일하게 일치할 때만).
  // 여러 후보가 겹치면 추측하지 않는다 — miss 로 돌려 정확명을 요구한다.
  const cands = []
  for (const r of order) for (const e of registryLoad(r, { quiet }).entries)
    if (e.name.replace(/:/g, '-') === skill) cands.push({ entry: e, registry: r })
  return cands.length === 1 ? cands[0] : null
}

function registryResolveEntry(skill, registryName, { quiet = false } = {}) {
  const cfg = registriesConfig()
  if (!Object.keys(cfg.registries).length)
    die(`등록된 레지스트리가 없다 — "kskills registry add <이름> <git URL|경로>" 로 등록하라`) // 빈 상태 온보딩 — 무인자 add·registry 와 동일 문안(11차)
  const hit = registryFindEntry(skill, registryName, { quiet })
  if (!hit) die(`registry 항목 없음: ${skill} (${registryName ? `@${registryName}` : `default '${cfg.default}'`}) — 'kskills registry'로 목록 확인`)
  return hit
}

async function resolveSource(src, { fatal = true, quiet = false } = {}) {
  // [@]<skill>[@<registry>] / family:slug — 콜론·@ 문법은 다른 expr 공간과 불가침
  const reg = parseRegistryExpr(src)
  if (reg) {
    const { entry, registry } = registryResolveEntry(reg.skill, reg.registry, { quiet })
    const inner = await resolveSource(entry.source.url, { quiet })
    return { ...inner, subpath: entry.source.subpath ?? inner.subpath, skills: entry.source.skill ? [entry.source.skill] : undefined, label: `${reg.skill}${reg.registry ? '@' + reg.registry : ''}`, registry }
  }
  // GitHub tree URL → repo + subpath filter
  let m = src.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tree\/([^/]+)\/(.+?)(?:\/)?$/)
  if (m) return { kind: 'github', owner: m[1], repo: m[2].replace(/\.git$/, ''), id: `${segEsc(m[1])}__${segEsc(m[2].replace(/\.git$/, ''))}`, url: `https://github.com/${m[1]}/${m[2].replace(/\.git$/, '')}.git`, subpath: m[4], label: src }
  // GitHub repo URL → shorthand equivalent
  m = src.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/)
  if (m) return { kind: 'github', owner: m[1], repo: m[2], id: `${segEsc(m[1])}__${segEsc(m[2])}`, url: `https://github.com/${m[1]}/${m[2]}.git`, label: `${m[1]}/${m[2]}` }
  // host-only http(s) URL or bare domain → well-known discovery
  m = src.match(/^(https?:\/\/[^/]+)\/?$/)
  if (m && !/github\.com/.test(m[1])) return await wellKnownSource(m[1], { fatal, quiet })
  m = src.match(/^([A-Za-z0-9.-]+\.[A-Za-z]{2,})$/i)
  if (m && !/github\.com/.test(src)) return await wellKnownSource(m[1], { fatal, quiet })
  // local path → .git suffix → ssh/file git URLs → http download vs git
  const abs = path.resolve(expand(src)) // ~/ paths expand uniformly across add/use
  if (fs.existsSync(abs)) return { kind: 'local', dir: abs, id: path.basename(abs), label: abs }
  if (/\.git$/.test(src)) return { kind: 'git', url: src, id: gitId(src), label: src }
  if (/^(ssh|file):\/\//.test(src) || /^git@/.test(src))
    return { kind: 'git', url: src, id: gitId(src), label: src }
  if (/^https?:\/\//.test(src)) return { kind: 'download', url: src, id: gitId(src), label: src }
  m = src.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
  // 점 전용 owner('.','..') 는 상대경로 잔해 — GitHub owner 명명규칙(하이픈/영숫자,
  // 레거시 점 포함)에도 없다. 통과시 'https://github.com/./x.git' 쓰레기 클론을 낳는다.
  if (m && !/^[.]+$/.test(m[1])) return { kind: 'github', owner: m[1], repo: m[2], id: `${segEsc(m[1])}__${segEsc(m[2])}`, url: `https://github.com/${m[1]}/${m[2]}.git`, label: `${m[1]}/${m[2]}` }
  // bare 단어(점 없음·존재하지 않는 경로) — 카탈로그 조회가 마지막 해소다.
  // 점 없는 단어는 도메인(well-known)·owner/repo와 겹치지 않는다.
  if (fatal && /^[A-Za-z0-9_-]+$/.test(src)) {
    const hit = registryResolveEntry(src, null)
    const inner = await resolveSource(hit.entry.source.url)
    return { ...inner, subpath: hit.entry.source.subpath ?? inner.subpath, skills: hit.entry.source.skill ? [hit.entry.source.skill] : undefined, label: src, registry: hit.registry }
  }
  const msg = `cannot resolve source: ${src} (not a URL, existing path, or owner/repo shorthand)`
  if (!fatal) throw new Error(msg) // recoverable callers (well-known candidates) try the next one
  die(msg)
}

// Clone into the cache, or refresh (git pull) an existing clone.
function obtainGit(src, { fatal = true, refresh = true, dest = null, depth = 0, quiet = false } = {}) {
  const say = (msg) => quiet ? process.stderr.write(msg + '\n') : out(msg) // emit 경로 stdout 순수성(#9)
  const fail = (msg) => { if (!fatal) throw new Error(msg); die(msg) }
  const dir = dest ?? path.join(REPOS_DIR, src.id)
  if (!dest && fs.existsSync(path.join(dir, '.git'))) {
    if (!refresh) { quiet ? process.stderr.write(`→ ${src.label ?? dir} (cache: ${dir}, 캐시 사용)\n`) : out(`→ ${src.label ?? dir} (cache: ${dir}, 캐시 사용)`); return dir } // read-only scans skip the network — quiet: emit stdout 순수성(#9)
    let r = run('git', ['-C', dir, ...NO_HELPER, 'pull', '--ff-only'])
    if (!r.ok) {
      // https 원격이면 ssh 로 전환해 재시도 — 앰비언트 헬퍼 없이 인증을 종결한다
      const url = run('git', ['-C', dir, 'remote', 'get-url', 'origin']).stdout.trim()
      const m = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(\.git)?$/)
      if (m) {
        run('git', ['-C', dir, 'remote', 'set-url', 'origin', `git@github.com:${m[1]}/${m[2]}.git`])
        r = run('git', ['-C', dir, ...NO_HELPER, 'pull', '--ff-only'])
        if (r.ok) say(`→ ${src.label ?? dir} (cache: ${dir}, 갱신됨 — 원격 ssh 전환)`)
      }
    }
    if (!r.ok) say(`  ! pull failed in ${dir}, using existing clone\n${redact(r.out.trim())}`)
    else if (!/원격 ssh 전환/.test(r.stdout || '')) say(`→ ${src.label ?? dir} (cache: ${dir}, ${/Already up to date/.test(r.stdout) ? '최신' : '갱신됨'})`)
    return dir
  }
  fs.mkdirSync(REPOS_DIR, { recursive: true })
  const https = `https://github.com/${src.owner}/${src.repo}.git`
  const shallow = depth ? ['--depth', String(depth)] : [] // ephemeral scans fetch the tip only
  const attempts = src.kind === 'github'
    ? [
        ['git', ['clone', ...shallow, ...NO_HELPER, `git@github.com:${src.owner}/${src.repo}.git`, dir]], // ssh 우선 — 키가 있으면 배포 불필요
        ['git', ['clone', ...shallow, ...NO_HELPER, withToken(https), dir]], // 폴백: 명시적 토큰 https (헬퍼 차단)
      ]
    : [['git', ['clone', ...shallow, ...NO_HELPER, /^https:\/\//.test(src.url) ? withToken(src.url) : src.url, dir]]]
  let last = ''
  for (const [cmd, args] of attempts) {
    const r = run(cmd, args, { timeout: 300_000 })
    if (r.ok) { quiet ? process.stderr.write(`→ cloned ${src.label} → ${dir}\n`) : out(`→ cloned ${src.label} → ${dir}`); return dir } // quiet: emit 경로 stdout 순수성(#9)
    last = `$ ${cmd} ${args.join(' ')}\n${r.out.trim()}`
    fs.rmSync(dir, { recursive: true, force: true })
  }
  fail(`clone failed for ${src.label}:\n${redact(last)}`)
}

// Direct download: single SKILL.md or archive (tar/tar.gz/tgz/zip via system tar).
// Returns { root } — downloads land in a temp dir; install copies from there.
async function obtainDownload(src, { fatal = true } = {}) {
  const fail = (msg) => { if (!fatal) throw new Error(msg); die(msg) }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kskills-dl-'))
  // cleanup owned AT CREATION: internal die paths (failed fetch/extraction)
  // never return, so caller-side hooks can't cover them
  process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* best effort */ } })
  // Stream to disk — a 60MB tarball must not become 120MB of RSS (chunks + concat).
  // Peak memory here is one chunk; size caps are still enforced on the byte count.
  const dl = path.join(tmp, 'download')
  await fetchToFile(src.url, DL_MAX_BYTES, dl, { fatal })
  const head = Buffer.alloc(512)
  const fd = fs.openSync(dl, 'r')
  let headLen = 0
  try { headLen = fs.readSync(fd, head, 0, 512, 0) } finally { fs.closeSync(fd) }
  const startsWithFrontmatter = head.subarray(0, 4).toString('latin1') === '---\r' || /^---\n/.test(head.subarray(0, 4).toString('utf8'))
  if (startsWithFrontmatter) {
    const buf = fs.readFileSync(dl) // a lone SKILL.md — small by nature, cap still applies
    const fm = parseFrontmatterContent(buf.toString('utf8'))
    const name = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fm.name || '') ? fm.name : 'skill'
    const dir = path.join(tmp, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), buf)
    return { root: tmp, temp: tmp }
  }
  const isZip = head.subarray(0, 2).toString('latin1') === 'PK'
  const isGzip = headLen >= 2 && head[0] === 0x1f && head[1] === 0x8b
  const isTar = headLen >= 262 && head.subarray(257, 262).toString('latin1') === 'ustar'
  if (!isZip && !isGzip && !isTar) return null // not an artifact — caller falls back to git
  const file = path.join(tmp, 'dl' + (isZip ? '.zip' : isGzip ? '.tgz' : '.tar'))
  fs.renameSync(dl, file)
  const exdir = path.join(tmp, 'x')
  fs.mkdirSync(exdir, { recursive: true })
  const r = run('tar', ['-xf', file, '-C', exdir])
  if (!r.ok) fail(`extraction failed (system tar handles zip only on bsdtar/macOS):\n${r.out.trim()}`)
  // enforce extract limits
  let total = 0, files = 0
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      const st = fs.lstatSync(p)
      total += st.size
      if (++files > EX_MAX_FILES) fail(`extracted file count exceeds limit (${EX_MAX_FILES})`)
      if (total > EX_MAX_BYTES) fail(`extracted size exceeds limit (${EX_MAX_BYTES} bytes)`)
      if (e.isDirectory()) walk(p)
    }
  }
  walk(exdir)
  return { root: exdir, temp: tmp }
}

function parseFrontmatterContent(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  const fm = {}
  if (!m) return fm
  // plain scalar lines, plus block scalars (`>`, `|`, with -/+ indicators):
  // the marker line is followed by deeper-indented lines that belong to the
  // key — fold them instead of capturing only the first line.
  // Nested sub-maps (`metadata:` with empty value + indented `key: value`
  // lines) collect into an object — `metadata.requires-env` lives there.
  let blockKey = null, contentIndent = 0, literal = false, buf = []
  let mapKey = null
  const flush = () => {
    if (blockKey == null) return
    const body = buf.map(l => l.slice(contentIndent)).join('\n').trim()
    fm[blockKey] = literal ? body : body.replace(/\s*\n\s*/g, ' ')
    blockKey = null; buf = []
  }
  for (const line of m[1].split(/\r?\n/)) {
    if (blockKey != null && (line.trim() === '' || /^\s+\S/.test(line))) {
      if (!buf.length && /^\s+\S/.test(line)) contentIndent = line.match(/^\s*/)[0].length
      buf.push(line); continue
    }
    if (mapKey != null && /^\s+\S/.test(line)) {
      const sk = line.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
      if (sk) fm[mapKey][sk[1]] = sk[2].replace(/^["']|["']$/g, '').trim()
      continue // indented non-kv line inside a sub-map — ignored
    }
    mapKey = null // blank or column-0 line ends the sub-map
    flush()
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (!kv) continue
    const bs = kv[2].match(/^([>|])([+-]?\d*)\s*$/)
    if (bs) {
      blockKey = kv[1]; literal = bs[1] === '|'; buf = []
      continue
    }
    if (kv[2] === '') { mapKey = kv[1]; fm[mapKey] = {}; continue }
    fm[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim()
  }
  flush()
  for (const k of Object.keys(fm))
    if (typeof fm[k] === 'object' && fm[k] !== null && !Array.isArray(fm[k]) && !Object.keys(fm[k]).length) fm[k] = ''
  return fm
}

// obtain: resolve any source to an installable root. Returns { root }
async function obtain(src, { fatal = true, refresh = true, quiet = false } = {}) {
  const fail = (msg) => { if (!fatal) throw new Error(msg); die(msg) }
  if (src.kind === 'local') return { root: src.dir }
  if (src.kind === 'download') {
    const dl = await obtainDownload(src, { fatal })
    if (dl) return dl
    quiet ? process.stderr.write('  ! not a direct download artifact — trying git clone\n') : out('  ! not a direct download artifact — trying git clone')
    return { root: obtainGit({ ...src, kind: 'git', url: src.url }, { fatal, refresh, quiet }) }
  }
  const root = obtainGit(src, { fatal, refresh, quiet })
  if (src.subpath) {
    const sp = path.join(root, src.subpath)
    if (!fs.existsSync(sp)) fail(`subpath not found in repo: ${src.subpath}`)
  }
  return { root }
}
// Install model 0.3.0 (소유자 확정): farm(~/.agents/skills) 하나에 정규화 원본
// 1개, 선택 하네스 디렉터리에는 farm → symlink. 로컬 ./path 소스만 farm 원본이
// 곧 소스 live 심볼릭(저작 뷰 — qualified 이름 그대로). 정규화는 기존과 동일:
// name=dirname(Agent Skills 스펙), v1 주소는 사용자 정의 `address` 필드로 보존
// (스펙 검증기는 무시, skillInfo 는 정체성·중복제거에 우선 사용). 근원 저장소는
// 링크 대상이 아니라 원장(installs.json)이다.
function applyStrictName(targetDir, info) {
  if (info.name === info.base) return
  const f = path.join(targetDir, 'SKILL.md')
  let t = fs.readFileSync(f, 'utf8')
  // 기존 address 행을 소거하지 않으면 재적립(update)마다 누적된다 — frontmatter
  // 내 address 를 전부 제거한 뒤 1행만 재주입하는 멱등 정규화.
  const fm = t.match(/^---\n([\s\S]*?)\n---/)
  if (fm) {
    const cleaned = fm[1].split('\n').filter(l => !/^address:/.test(l)).join('\n')
    t = t.replace(fm[0], `---\n${cleaned}\n---`)
  }
  fs.writeFileSync(f, t.replace(/^name:.*$/m, `name: ${info.base}\naddress: ${info.name}`))
}

// farm 원본 적립 — caller 가 foreign 선점을 이미 검사했다(구 skip 로직).
// 재적립은 rm 후 정규화 원본으로 덮어쓴다.
function farmInstall(farm, s, { live }) {
  const target = path.join(farm, s.base) // 설치 dirname = 정규화 base (qualified 는 표기 전용)
  if (fs.lstatSync(target, { throwIfNoEntry: false })) fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(farm, { recursive: true })
  if (live) fs.symlinkSync(s.dir, target)
  else {
    fs.cpSync(s.dir, target, { recursive: true })
    applyStrictName(target, s)
  }
}

// 하네스 디렉터리에 farm 원본 → 상대 symlink. 같은 홈 아래 트리 이동에 견고한
// 상대경로를 쓴다 (both farms 는 항상 같은 홈 아래 — 2026-10 위험 검토).
function harnessLink(agentDir, farm, base) {
  const link = path.join(agentDir, base)
  const st = fs.lstatSync(link, { throwIfNoEntry: false })
  if (st && !st.isSymbolicLink()) return { ok: false, reason: `${link} exists and is not ours` }
  const want = path.relative(agentDir, path.join(farm, base))
  if (st) {
    try { if (fs.readlinkSync(link) === want) return { ok: true, existed: true } } catch { /* 재결성 */ }
    fs.rmSync(link)
  }
  fs.mkdirSync(agentDir, { recursive: true })
  fs.symlinkSync(want, link)
  return { ok: true, existed: false }
}

// --- harness projections --------------------------------------------------------
// Repos own skills only. Every harness artifact is a generated projection with
// a fixed pipeline: extract (harness-neutral index of installed skills) →
// project (per-harness format) → install (write ours, skip foreign, prune
// vanished). Harnesses differ in format and control surface, so projectors
// live here — not in skill repos. Regenerated on add/remove/update; no LLM.

const PROJECTION_MARKER = '# kskills:generated'
const OMP_AGENTS_DIR = path.join(os.homedir(), '.omp', 'agent', 'agents')

// All currently installed skills (farm 원본 + 하네스 링크 경유), deduped by
// authored name. Broken farm links drop out naturally (SKILL.md unreadable).
function installedSkills() {
  const out = new Map()
  const lock = readLock() // one read; project farms consult it per entry
  for (const a of Object.keys(AGENT_TABLE))
    for (const scope of ['global', 'project']) {
      const dir = agentDirs(scope, [a], { optional: true })[0]
      if (!dir) continue
      let ents
      try { ents = fs.readdirSync(dir) } catch { continue }
      for (const e of ents) {
        const p = path.join(dir, e)
        if (!fs.existsSync(path.join(p, 'SKILL.md'))) continue
        // Project farms sit inside arbitrary repos; count only what kskills
        // installed (링크 또는 원장 원본) so cwd content never leaks into
        // user-level projections (e.g. openclaw's bare `skills/` path).
        if (scope === 'project') {
          const st = fs.lstatSync(p, { throwIfNoEntry: false })
          if (st && !st.isSymbolicLink() && !lock.some(r => farmDirOf(r) === dir && r.skill === e)) continue
        }
        try { const info = skillInfo(p); if (!info.internal) out.set(info.name, info) } catch { /* unparsable */ }
      }
    }
  // 원장 순회는 cwd 독립 — 프로젝트 farm 원본도 어디서나 투영에 산다
  for (const r of lock) {
    const p = path.join(farmDirOf(r), r.skill)
    if (fs.existsSync(path.join(p, 'SKILL.md')))
      try { const info = skillInfo(p); if (!info.internal) out.set(info.name, info) } catch { /* unparsable */ }
  }
  return [...out.values()]
}

// Harness-neutral index: prefix → members. Bare skills live under ''.
function extractAgentIndex(skills) {
  const idx = new Map()
  for (const s of skills) {
    const plug = s.name.includes(':') ? s.name.split(':', 1)[0] : ''
    if (!idx.has(plug)) idx.set(plug, [])
    idx.get(plug).push(s)
  }
  return idx
}

// Projector: omp/codex bare command — frontmatter `name` overrides the
// filename; first non-empty body line is the omp tooltip.
function projectCommandOmp(s) {
  // CLI-connector skills (kskills:*) run the subcommand immediately — no
  // skill-body round trip first. Procedure knowledge stays in the skill for
  // the cases that actually need judgment.
  if (s.address?.startsWith('kskills:')) {
    return `---\n${PROJECTION_MARKER}\nname: ${s.name}\n---\n\n${s.desc}\n\nkskills CLI 연결 — 이 커맨드는 스킬 문서를 먼저 열지 않는다. 요청이 서브커맨드 실행으로 즉결되면 지체 없이 CLI를 실행해 결과만 보고한다: kskills <서브커맨드> … . 절차·함정 판단이 필요한 요청(개명 재정렬, 장부 이탈 수습 등)일 때만 ~/.agents/skills/${s.base}/SKILL.md 를 읽는다: $ARGUMENTS\n`
  }
  const envPre = s.requiresEnv
    ? `\nrequires-env 스킬이다 — 본문 절차를 시작하기 전에 아래 자격 해소를 먼저 실행한다 (실패 시 kskills가 출력한 누락 안내를 사용자에게 그대로 전달하고 중단한다):\n\n\`\`\`sh\neval "$(kskills env ${s.name} --load)"\n\`\`\`\n`
    : ''
  return `---\n${PROJECTION_MARKER}\nname: ${s.name}\n---\n\n${s.desc}\n${envPre}\n스킬 '${s.name}'를 읽어 그 지시에 따라 다음 요청을 처리한다: $ARGUMENTS\n`
}

// Projector: omp family-router agent — one per qualified prefix; the routing
// table aggregates member descriptions (no authored content beyond formula).
function projectAgentOmp(plug, members) {
  const table = members.map(m => `- ${m.name} — ${m.desc}`).join('\n')
  return `---\n${PROJECTION_MARKER}\nname: ${plug}\ndescription: ${plug} family 라우터 — 과제 성격에 맞는 ${plug}:* 스킬을 선별·채택해 실행한다. 무상태 변환·검토 작업 위임용.\n---\n\n당신은 ${plug} 스킬 family의 라우터다.\n\n## 스킬 선별\n\n과제를 읽고 아래 family 스킬 중 알맞은 것을 골라 그 지시를 채택한다:\n\n${table}\n\n선별이 모호하면 반문하지 말고 가장 가까운 것을 고르고, 결과 머리에 선택한 스킬을 명시한다.\n\n## 해소 규칙\n\n스킬 디렉터리는 주소의 콜론→하이픈 규칙: \`~/.agents/skills/<주소>.replace(':','-')/SKILL.md\` (없으면 \`~/.claude/skills/\`).\n\n## 실행 계약\n\n1. 채택한 스킬의 프로토콜·출력 형식을 그대로 따른다.\n2. 스킬에 없는 판단은 과제 문맥에서 보완하고 보완했음을 명시한다.\n3. 과제가 지정한 대상을 임의로 좁히지 않는다. 파일 수정은 과제가 명시할 때만.\n`
}

// Install a projection set into a directory: write/refresh ours, skip foreign
// (real files without our marker), prune ours that left the set.
function installProjections(dir, files) {
  let wrote = 0, pruned = 0
  if (files.length) fs.mkdirSync(dir, { recursive: true }) // no empty dirs on machines lacking the harness
  const keep = new Set(files.map(f => f.name))
  for (const f of files) {
    const p = path.join(dir, f.name)
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    // directories are never ours and never written onto; regular files are
    // foreign unless they carry our marker
    const foreign = st && !st.isSymbolicLink() && (!st.isFile() || !fs.readFileSync(p, 'utf8').includes(PROJECTION_MARKER))
    if (foreign) { out(`  ! skip ${f.name}: ${p} is not ours`); continue }
    if (st?.isSymbolicLink()) fs.rmSync(p) // never write through a legacy link into its target
    fs.writeFileSync(p, f.content)
    wrote++
  }
  let ents
  try { ents = fs.readdirSync(dir) } catch { ents = [] }
  for (const e of ents) {
    const p = path.join(dir, e)
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    if (!st) continue
    const ours = st.isSymbolicLink() || (st.isFile() && fs.readFileSync(p, 'utf8').includes(PROJECTION_MARKER))
    if (ours && !keep.has(e)) { fs.rmSync(p); pruned++ }
  }
  return { wrote, pruned }
}

// Full projection pass — call after any mutation of the installed set.
function projectAll() {
  const skills = installedSkills()
  const idx = extractAgentIndex(skills)
  if (process.env.KSKILLS_DUMP_AGENTS) { out(JSON.stringify([...idx.entries()].map(([p, m]) => ({ prefix: p, members: m.map(x => x.name) })), null, 2)); return }
  const cmds = []
  const taken = new Map() // base.md → skill name; cross-repo base collisions warn
  for (const s of skills) {
    const f = `${s.base}.md`
    if (taken.has(f)) { out(`  ! name collision: ${f} (${taken.get(f)} kept, ${s.name} skipped)`); continue }
    taken.set(f, s.name)
    cmds.push({ name: f, content: projectCommandOmp(s) })
  }
  const c = installProjections(OMP_COMMANDS_DIR, cmds)
  const agents = [...idx.entries()].filter(([plug]) => plug)
    .map(([plug, members]) => ({ name: `${plug}.md`, content: projectAgentOmp(plug, members) }))
  const a = installProjections(OMP_AGENTS_DIR, agents)
  out(`  ⚙ projected ${c.wrote} command(s), ${a.wrote} agent(s)${c.pruned || a.pruned ? `, pruned ${c.pruned + a.pruned}` : ''}`)
}

async function cmdAdd(flags, pos) {
  if (!pos.length && !DEFAULT_SOURCE) die(`no source given — kskills add <소스|스킬@레지스트리> · 카탈로그 등록: kskills registry add <이름> <git URL|경로>`)
  requireNewLedger('add') // 구 원장 잔존 시 어떤 클론보다 먼저 죽는다(선검증 원칙)
  const specs = pos.length ? pos : [DEFAULT_SOURCE]
  // 전체 선해소 — 오타·미등록 레지스트리는 어떤 클론보다 먼저 죽는다(정적 인자 선검증 원칙).
  const sources = []
  for (const p of specs) sources.push(await resolveSource(p))
  // 분류 덤프는 단일 소스 계약 — 오프라인 classification 테스트가 여기 묶여 있다.
  if (process.env.KSKILLS_DUMP_SOURCE) {
    if (specs.length > 1) die('KSKILLS_DUMP_SOURCE: single source only')
    out(JSON.stringify({ ...sources[0], url: sources[0].url ? redact(sources[0].url) : undefined }))
    return
  }

  const scope = flags.project ? 'project' : 'global'
  const wildcard = flags.agent.includes('*')
  if (!wildcard && flags.agent.length) agentDirs(scope, flags.agent)

  const failed = []
  const perSource = async (source) => {
    const { root } = await obtain(source)
    let skills = discoverSkills(root).map(skillInfo)
    if (source.subpath) {
      const prefix = path.join(root, source.subpath)
      skills = skills.filter(x => x.dir === prefix || x.dir.startsWith(prefix + path.sep))
    }
    if (!skills.length) throw new KskillsError(`no skills found under ${source.subpath ?? root}${source.subpath ? ` (in ${root})` : ''}`)
    const skillSel = [...new Set([...flags.skill, ...(source.skills ?? [])])]
    const selected = skillSel.length
      ? skills.filter(s => skillSel.includes(s.name) || skillSel.includes(s.base))
      : skills.filter(s => !s.internal)
    if (skillSel.length) {
      const missing = skillSel.filter(n => !selected.some(s => s.name === n || s.base === n))
      if (missing.length) throw new KskillsError(`skill(s) not found: ${missing.join(', ')} (available: ${skills.map(s => s.name).join(', ')})`)
    }
    out(`${source.label ?? root} — ${selected.length}/${skills.length} skill(s) [${scope}]`)
    for (const s of skills) {
      const mark = selected.includes(s) ? '*' : ' '
      out(`  ${mark} ${s.name}${s.internal ? ' (internal)' : ''}${s.mismatch ? ` (dir: ${s.base})` : ''}  ${s.desc}`.trimEnd())
    }
    if (flags.list) return
    if (flags.copy) throw new KskillsError('--copy removed — 0.3.0부터 설치는 farm 원본 1개 + 하네스 링크다 (로컬 ./path 만 라이브 심볼릭)')
    const live = source.kind === 'local'
    const farm = agentDirs(scope, ['agents'])[0]
    const agents = flags.agent.length
      ? (wildcard ? Object.keys(AGENT_TABLE) : flags.agent)
      : defaultAgents()
    // 링크 대상 하네스 — farm 자신(및 같은 dir 을 가리키는 farm 체계 추종자)은
    // 원본 소재이지 링크 소재가 아니다. 중복 dir 도 1회만.
    const linkTargets = new Map() // absDir → 링크 id
    for (const a of agents) {
      if (!(a in AGENT_TABLE)) continue
      const d = agentDirs(scope, [a], { optional: wildcard })[0]
      if (!d || d === farm) continue
      if (!linkTargets.has(d)) linkTargets.set(d, scope === 'project' ? `${a}@${d}` : a)
    }
    for (const s of selected) {
      // lock 정체성은 해소된 url/경로 — 라벨('alpha@r'·owner/repo)은 표기 전용.
      // update 의 캐시 매칭과 remove 의 소스 분류('/')는 url 계약을 가정한다.
      const sourceId = source.url ?? source.dir ?? root
      const prior = lockFindBySkill(s.base)
      if (prior && String(prior.source) !== String(sourceId)) {
        out(`  ! skip ${s.name}: farm 원본이 이미 다른 소스에서 왔다 (${prior.source})`)
        continue
      }
      // foreign 경로 선점 검사가 원장 적립보다 먼저 — 기록 없는 실디렉터리는
      // 절대 덮어쓰지 않는다(구 거부 로직). 원장 먼저(회복 가능) 적립 후 install.
      const occupied = fs.lstatSync(path.join(farm, s.base), { throwIfNoEntry: false })
      if (occupied && !occupied.isSymbolicLink() && !prior) {
        out(`  ! skip ${s.name}: ${path.join(farm, s.base)} exists and is not ours`)
        continue
      }
      // 원장 links — 성공할 링크만 담는다(M1 원인층): 실패가 확정된 슬롯(foreign
      // 실디렉터리 선점)이나 이미 foreign 에 선점된 옛 링크를 agentId 로 보유하면
      // remove 철거가 실물 없는 링크를 따라가 사용자 디렉터리를 지운다. 빈 슬롯
      // 링크는 유지 — update 의 rebuildRecordLinks 가 다시 세운다.
      const keepPrior = recLinks(prior).filter(l => {
        const d = linkDirOf(l)
        if (!d) return false
        if (linkTargets.has(d)) return false // 이번 실행이 다시 판정할 대상
        return !linkSlotTaken(d, s.base)
      })
      const okTargets = new Map([...linkTargets].filter(([d]) => !linkSlotTaken(d, s.base)))
      for (const [d, id] of linkTargets)
        if (!okTargets.has(d)) out(`  ! skip ${s.name} → ${linkTagOf(id)}: ${path.join(d, s.base)} exists and is not ours`)
      lockUpsert({
        skill: s.base, source: sourceId, method: live ? 'live' : 'original',
        links: [...new Set([...keepPrior, ...okTargets.values()])],
        ...(scope === 'project' ? { farm } : {}),
      })
      farmInstall(farm, s, { live })
      const linked = []
      for (const [d, id] of okTargets) {
        const r = harnessLink(d, farm, s.base)
        if (!r.ok) {
          // 선점 경합(판정과 설치 사이에 foreign 이 들어옴) — 실물 없는 링크를
          // 원장에 남기지 않는다.
          out(`  ! skip ${s.name} → ${linkTagOf(id)}: ${r.reason}`)
          const cur = lockFindBySkill(s.base)
          if (cur) lockUpsert({ ...cur, links: recLinks(cur).filter(l => l !== id) })
          continue
        }
        linked.push(linkTagOf(id))
      }
      out(`  ${prior ? '↻' : '→'} ${s.name} — 원본${linked.length ? ` + 링크 ${linked.join(', ')}` : ''}${live ? ' (live)' : ''}`)
    }
  }

  for (const source of sources) {
    try {
      // per-source 격리: logContext 안에서 die() 는 KskillsError 로 던져진다 —
      // clone 실패가 프로세스를 즉사시켜 이미 설치된 소스의 배치 투영 finally 를
      // 건너뛰는 일(farm/투영 불일치)이 없어야 한다. 출력은 격리와 무관하게
      // 원래 흘러가는 곳으로: runCommand 의 바깥 sink(library/web) 가 있으면
      // 거기로 forward(터미널 무쓰기 계약), CLI 면 콘솔.
      const outer = logContext.getStore()
      await logContext.run({
        events: [], onEvent: (l) => { outer ? (outer.events.push(l), outer.onEvent?.(l)) : console.log(l) },
      }, () => perSource(source))
    }
    catch (e) {
      // 소스는 독립 — 하나의 실패가 나머지를 묵살하지 않는다. 보고 후 계속.
      const msg = e instanceof KskillsError ? e.message : String(e?.message ?? e)
      out(`✗ ${source.label ?? '?'}: ${msg}`)
      failed.push(source.label ?? '?')
    }
  }
  try {
    // 투영은 배치 재생성 — N 소스 설치가 N번 프로젝션 스윕을 낳지 않는다.
    if (!flags.list) projectAll()
  } finally {
    if (failed.length) die(`add: ${failed.length}/${sources.length} source(s) failed (${failed.join(', ')})`)
  }
  return { added: sources.length - failed.length, failed: failed.length }
}

// 비원장 잔여 탐색 — 원장이 설명하지 못하는 farm/하네스 항목만 보고한다:
// foreign 실디렉터리('dir') · 사용자 소유 심볼릭('link') · 파손 링크('broken').
// 원장 기록 스킬과 farm 을 가리키는 우리 링크는 cmdList 의 원장 행이 설명한다.
function scanScope(scope, agents, found, lock) {
  const farmSet = new Set([GLOBAL_FARM, ...lock.map(farmDirOf)])
  for (const a of agents) {
    const dir = agentDirs(scope, [a], { optional: true })[0]
    if (!dir) continue
    let ents
    try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const e of ents) {
      const p = path.join(dir, e.name)
      const st = fs.lstatSync(p, { throwIfNoEntry: false })
      if (!st) continue
      const scopeTag = scope === 'project' ? `${a}(p)` : a
      if (st.isSymbolicLink()) {
        const abs = path.resolve(dir, fs.readlinkSync(p))
        if (!fs.existsSync(abs)) { // broken link — own record; never merges with a live entry
          // 원장 피관리 링크가 파손된 것(live 원본 소스 실종·farm 원본 상실 링크)도
          // 원장 행이 이미 broken 으로 대변한다 — 정상 링크 분기의 recorded 검사와
          // 대칭으로 스킵하지 않으면 같은 스킬이 2행으로 중복 적립된다(m3).
          const recorded = lock.some(r => r.skill === e.name)
          const inFarm = farmSet.has(dir)
          const targetsFarm = [...farmSet].some(f => abs.startsWith(f + path.sep))
          if (recorded && (inFarm || targetsFarm)) continue
          const key = `!${e.name}`
          const rec = found.get(key) ?? { name: e.name, agents: new Set(), kind: 'broken', source: fs.readlinkSync(p) }
          rec.agents.add(scopeTag)
          found.set(key, rec)
          continue
        }
        if (!fs.existsSync(path.join(abs, 'SKILL.md'))) continue // not a skill
        // 원장이 설명하는 심볼릭 — (a) farm 안의 live 원본 (b) farm 원본을 가리키는
        // 우리 하네스 링크. 둘 다 원장 행이 대변한다(중복 행 금지).
        const recorded = lock.some(r => r.skill === e.name)
        const inFarm = farmSet.has(dir)
        const targetsFarm = [...farmSet].some(f => abs.startsWith(f + path.sep))
        if (recorded && (inFarm || targetsFarm)) continue
        const rec = found.get(e.name) ?? { name: e.name, agents: new Set(), kind: 'link', source: abs, dir: abs }
        rec.agents.add(scopeTag)
        found.set(e.name, rec)
      } else if (st.isDirectory() && fs.existsSync(path.join(p, 'SKILL.md'))) {
        if (lock.some(r => r.skill === e.name && farmDirOf(r) === dir)) continue // farm 원본 행
        const rec = found.get(e.name) ?? { name: e.name, agents: new Set(), kind: 'dir', source: p, dir: p }
        rec.agents.add(scopeTag)
        found.set(e.name, rec)
      }
    }
  }
}

// 원장 행 — 스킬당 1행, 하네스 열은 links 기반. cmdList·cmdFind 공용.
// 행 이름은 farm dirname(=설치 단위) — 주소 정체성은 SKILL.md 확인으로.
function ledgerRows(lock, found) {
  for (const rec of lock) {
    const farm = farmDirOf(rec)
    const p = path.join(farm, rec.skill)
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    const dangling = Boolean(st?.isSymbolicLink() && !fs.existsSync(p))
    const hasDoc = !dangling && fs.existsSync(path.join(p, 'SKILL.md'))
    // 캐시(REPOS_DIR) 내부를 가리키는 live 원본은 farmInternal(kind 'kskills') —
    // UI 가 이 그룹엔 소스 버튼을 내지 않는다(8·9차 리뷰: 캐시 상대 id 가 update 로
    // 흘러 캐시를 파괴하는 사고 방지).
    let kind = rec.method === 'live' ? 'link' : 'original'
    if (dangling) kind = 'broken'
    else if (rec.method === 'live') {
      try { if (path.resolve(farm, fs.readlinkSync(p)).startsWith(REPOS_DIR + path.sep)) kind = 'kskills' } catch { /* readlink 불가면 link 취급 */ }
    }
    const row = found.get(rec.skill) ?? {
      name: rec.skill,
      kind,
      agents: new Set([farm === GLOBAL_FARM ? 'agents' : 'agents(p)', ...recLinks(rec).map(linkTagOf)]),
      source: dangling ? fs.readlinkSync(p) : String(rec.source),
      dir: hasDoc ? p : null,
      rec,
    }
    found.set(rec.skill, row)
  }
}

// list — 원장이 주 행(하네스 열은 links 기반), 탐색은 잔여만 보탠다.
function cmdList(flags, pos) {
  if (pos.length) die(`unexpected argument(s): ${pos.join(', ')}`)
  const agents = flags.agent.length
    ? (flags.agent.includes('*') ? Object.keys(AGENT_TABLE) : flags.agent)
    : Object.keys(AGENT_TABLE)
  for (const a of agents)
    if (!(a in AGENT_TABLE)) die(`unknown agent: ${a} (use -a '*' or run: kskills help)`)
  const lock = readLock()
  const found = new Map()
  ledgerRows(lock, found)
  scanScope('global', agents, found, lock)
  scanScope('project', agents, found, lock)
  if (!found.size) {
    if (flags.emit) { out('[]'); return { rows: [] } } // 계약: 빈 경우에도 stdout 은 순수 JSON(CLI-CONTRACT.md)
    out('no skills installed'); return { rows: [] }
  }
  const rows = [...found.values()].sort((x, y) => x.name.localeCompare(y.name))
  const rich = rows.map(rec => {
    const fm = rec.dir ? parseFrontmatter(path.join(rec.dir, 'SKILL.md')) : {}
    return { ...rec, agents: [...rec.agents], description: fm.description || '',
      requiresEnv: (fm.metadata && typeof fm.metadata === 'object' && !Array.isArray(fm.metadata)) ? parseEnvList(fm.metadata['requires-env']) : null }
  })
  // --emit: 순수 JSON 배열만 stdout — 프로세스 경계 소비자(kaos 등)의 계약 출력.
  // 스크립트 소비 경로의 stdout 순수성 원칙(#9)과 동일 — 낡음 마크·표 사람 출력은 건너뛴다.
  if (flags.emit) { out(JSON.stringify(rich, null, 2)); return { rows: rich } }
  const stale = staleSourceIds() // 오프라인 catalog 읽기 — 없으면 미표시(에러 아님)
  for (const rec of rows) {
    // 원장 행의 source 곧 해소된 url/경로 — cache id(=catalog key) 정규화와 함께 판정
    const mark = stale.has(rec.source) || stale.has(resolveSourceCacheOnly(rec.source) ?? gitId(rec.source)) ? ' ●낡음' : ''
    out(`${rec.name.padEnd(24)} ${rec.kind.padEnd(8)} ${[...rec.agents].join(',').padEnd(24)} ${rec.source}${mark}`)
  }
  return { rows: rich }
}
// Detect which harnesses leave a footprint on this machine. A harness counts
// as installed when its global skills root exists; a bare home dir (e.g.
// ~/.claude without skills) is reported as a trace, not an install.
function cmdHarnesses(flags) {
  const rows = []
  const lock = readLock()
  for (const [agent, [, glob]] of Object.entries(AGENT_TABLE)) {
    if (!glob) continue
    const g = expand(glob)
    if (fs.existsSync(g)) {
      const dir = agentDirs('global', [agent], { optional: true })[0]
      const managed = dir ? lock.some(r => farmDirOf(r) === dir || recLinkDirs(r).includes(dir)) : false
      rows.push({ agent, status: 'installed', dir: g, managed })
    } else {
      const home = g.replace(/\/skills\/?$/, '')
      if (home !== g && fs.existsSync(home)) rows.push({ agent, status: 'trace', dir: home, managed: false })
    }
  }
  const defs = new Set(defaultAgents())
  // 시장 상위 후보는 감지 여부와 무관하게 전원 행으로 노출한다 — 유명도가
  // '후보'를 정하고 감지가 '기본 체크'를 정하는 이중 기준(9/23 #4). 미감지
  // 시장멤버(예: amp 부재 머신)를 누락하면 유명도 신호가 UI 에서 사라진다.
  // absent 행(footprint 없음)이 그 사례다. rank = MARKET_AGENTS 순위(0~),
  // 비시장 행은 null — 소비자가 정렬 차수로 쓴다.
  const market = new Map(MARKET_AGENTS.map(([a], i) => [a, i]))
  for (const a of market.keys())
    if (!rows.some(r => r.agent === a) && AGENT_TABLE[a]?.[1])
      rows.push({ agent: a, status: 'absent', dir: expand(AGENT_TABLE[a][1]), managed: false })
  // 감지됐지만 흔적 없는 비시장 에이전트도 absent 로 노출(선택 가능 집합 보존).
  for (const a of defs)
    if (!rows.some(r => r.agent === a) && AGENT_TABLE[a]?.[1])
      rows.push({ agent: a, status: 'absent', dir: expand(AGENT_TABLE[a][1]), managed: false })
  for (const r of rows) { r.defaultTarget = defs.has(r.agent); r.rank = market.has(r.agent) ? market.get(r.agent) : null }
  // 정렬 = 시장 순위(rank) 우선 → 나머지 알파벳(farm 포함, 예외 없음).
  // 모든 소비자(CLI 출력·emit·web UI)가 같은 차수를 본다.
  rows.sort((a, b) => ((a.rank ?? 99) - (b.rank ?? 99)) || a.agent.localeCompare(b.agent))
  if (flags.emit) { out(JSON.stringify(rows, null, 2)); return { rows } }
  for (const r of rows) out(`${r.agent.padEnd(20)} ${r.status.padEnd(10)} ${r.dir}${r.managed ? '  (kskills farm)' : ''}`)
  return { rows }
}

// --- remove ----------------------------------------------------------------------

// A source arg names a repo (owner/repo, URL) or directory (./dir, /abs) —
// anything with '/', which a skill name can never contain. Membership:
// farm links resolving into the source's cache checkout (or the source dir
// for local installs) plus copies whose lock record carries the source.
// Resolution stays offline — cache dir names and lock records only.
function sourceMembership(arg) {
  const roots = []
  const lockSources = new Set()
  // 레지스트리 라벨('alpha@r')은 해소된 url/경로로 정규화한다 — 이후 경로 판정은
  // 원본 인자가 아니라 해소값 기준(6차 리뷰: 경로 항목=live 심볼릭 설치의 주소 공간).
  // 미해소 라벨은 registryResolveEntry 가 즉시 실패시킨다.
  let a = arg
  const expr = parseRegistryExpr(arg)
  if (expr) a = registryResolveEntry(expr.skill, expr.registry).entry.source.url
  const isPath = String(a).startsWith('/') || String(a).startsWith('./') || String(a).startsWith('../') || String(a).startsWith('~')
  if (isPath) {
    const dir = normPath(String(a)) // filesystem identity — relative/symlinked args must match
    if (fs.existsSync(dir)) roots.push(dir)
    for (const r of readLock())
      if (normPath(String(r.source)) === dir) lockSources.add(r.source)
  } else {
    // tree URL 인자는 gitId 로 두 세그먼트 해시가 된다(main__alpha) — update 의
    // sameSource 와 같은 캐시 정규화 매처로 통일한다 (7차 리뷰: 비대칭 회귀).
    const want = resolveSourceCacheOnly(String(a)) ?? gitId(a)
    let ents
    try { ents = fs.readdirSync(REPOS_DIR, { withFileTypes: true }) } catch { ents = [] }
    for (const e of ents) if (e.isDirectory() && e.name === want) roots.push(path.join(REPOS_DIR, e.name))
    // 잠금기록측도 같은 정규화 — legacy 기록(main 이 tree-URL 라벨로 남김)이
    // 어느 인자형과도 불일치해 조용한 미제거가 되던 것을 막는다 (8차 리뷰).
    const sid = (s) => resolveSourceCacheOnly(s) ?? gitId(s.replace(/\.git$/, ''))
    for (const r of readLock())
      if (sid(String(r.source)) === want) lockSources.add(r.source)
  }
  return { roots, lockSources }
}

// 레코드 완전 철거 — 모든 하네스 링크 unlink + farm 원본 제거 + 레코드 삭제.
// 링크 철거는 farm 원본을 가리키는 ours 심볼릭으로 한정한다(M1 방어층): 원장이
// 실물과 어긋난 agentId 를 남기고 있어도 foreign 실디렉터리·타겟 심볼릭은
// 절대 삭제하지 않는다.
function removeRecordArtifacts(rec) {
  const farm = farmDirOf(rec)
  for (const link of recLinks(rec)) {
    const d = linkDirOf(link)
    if (!d) continue
    const p = path.join(d, rec.skill)
    if (!isOursSymlink(p, farm, rec.skill)) continue
    fs.rmSync(p, { recursive: true, force: true })
  }
  const farmP = path.join(farm, rec.skill)
  if (fs.lstatSync(farmP, { throwIfNoEntry: false })) fs.rmSync(farmP, { recursive: true, force: true })
  lockDrop(rec.skill)
}

function cmdRemove(flags, pos) {
  requireNewLedger('remove')
  for (const a of flags.agent)
    if (!(a in AGENT_TABLE)) die(`unknown agent: ${a} (use -a '*' or run: kskills help)`)
  // '@' 포함 인자는 절대 스킬 이름이 아니다(name charset [A-Za-z0-9:-]) — 레지스트리
  // 라벨 소스로 분류한다. 못 찾으면 sourceMembership 이 즉시 실패시킨다(조용한 성공 없음).
  const sources = pos.filter(p => p.includes('/') || p.includes('@'))
  if (flags.all && flags.broken) die('remove: --all and --broken cannot be combined')
  if ((flags.all || flags.broken) && pos.length) die(`remove: --${flags.all ? 'all' : 'broken'} cannot be combined with skill name or source arguments`)
  let names = flags.all || flags.broken ? null : pos.filter(p => !p.includes('/') && !p.includes('@'))
  if (!names?.length && !sources.length && !flags.all && !flags.broken) {
    // bare remove defaults to the broken sweep — dangling links are drift and
    // cleaning them needs no argument
    flags.broken = true
    names = null // broken mode must not carry an empty-name filter
  }
  // 스코프(-p/-g)는 원본 farm 기준 — 프로젝트 farm 원본은 -p, 전역 farm 원본은
  // 기본/-g. 레코드 단위 소유자 모델에서 부분 스코프 철거는 원본 고아를 만든다.
  const scopeMatch = (rec) => flags.project
    ? farmDirOf(rec) !== GLOBAL_FARM
    : farmDirOf(rec) === GLOBAL_FARM
  const memberships = sources.map(sourceMembership)
  for (const [i, s] of sources.entries())
    if (!memberships[i].roots.length && !memberships[i].lockSources.size)
      die(`remove: no installed skills match source: ${s}`)
  const matchName = (rec) => {
    const p = path.join(farmDirOf(rec), rec.skill)
    return names.includes(rec.skill) || frontmatterKeys(path.join(p, 'SKILL.md')).some(k => names.includes(k))
  }
  const matchSource = (rec) => memberships.some(m => m.lockSources.has(String(rec.source)))
  let removed = 0
  let unlinked = 0
  const removedSources = new Set()
  const lock = readLock().filter(scopeMatch)
  if (flags.broken) {
    removed = sweepBrokenLinks()
  } else if (flags.all) {
    for (const rec of lock) {
      const n = recLinks(rec).length
      removeRecordArtifacts(rec)
      if (rec.source) removedSources.add(String(rec.source))
      out(`  ✗ ${rec.skill} (원본 + 링크 ${n})`)
      removed++
    }
  } else {
    for (const rec of lock) {
      if (sources.length ? !matchSource(rec) : !matchName(rec)) continue
      if (flags.agent.length) {
        // -a <agent>: 해당 하네스 링크만 제거 — farm 원본은 상시 로드면이므로 유지.
        // farm('agents') 자신은 원본 소재라 링크 대상이 아니다.
        const drop = recLinks(rec).filter(l => flags.agent.includes('*') || flags.agent.includes(linkAgentOf(l)))
        for (const l of drop) {
          const p = path.join(linkDirOf(l), rec.skill)
          // ours 심볼릭만 철거(M1 방어층) — 슬롯이 foreign 으로 바뀌었으면
          // 원장에서 링크만 뺀다(실물은 건드리지 않는다).
          if (isOursSymlink(p, farmDirOf(rec), rec.skill)) fs.rmSync(p, { recursive: true, force: true })
          out(`  ✗ ${rec.skill}: ${linkTagOf(l)} 링크 제거 (원본 유지)`)
        }
        unlinked += drop.length
        lockUpsert({ ...rec, links: recLinks(rec).filter(l => !drop.includes(l)) })
      } else {
        const n = recLinks(rec).length
        removeRecordArtifacts(rec)
        if (rec.source) removedSources.add(String(rec.source))
        out(`  ✗ ${rec.skill} (원본 + 링크 ${n})`)
        removed++
      }
    }
    // 원장 밖 잔여 — 이름으로 지워달람이 걸린 미기록 항목: 사용자 심볼릭은 제거,
    // foreign 실디렉터리는 보호(구 거부 로직 유지).
    if (names?.length && !flags.agent.length) for (const a of Object.keys(AGENT_TABLE)) {
      for (const scope of flags.project ? ['project'] : ['global']) {
        const dir = agentDirs(scope, [a], { optional: true })[0]
        if (!dir) continue
        let ents
        try { ents = fs.readdirSync(dir) } catch { continue }
        for (const e of ents) {
          if (lock.some(r => r.skill === e)) continue
          const p = path.join(dir, e)
          const st = fs.lstatSync(p, { throwIfNoEntry: false })
          if (!st) continue
          if (st.isSymbolicLink()) {
            if (!names.includes(e) && !frontmatterKeys(path.join(p, 'SKILL.md')).some(k => names.includes(k))) continue
            fs.rmSync(p)
            out(`  ✗ ${e} (${scope}/${path.basename(dir)})`)
            removed++
          } else if (st.isDirectory() && names.includes(e)) {
            out(`  ! skip ${e}: directory not installed by kskills (no lock record)`)
          }
        }
      }
    }
  }
  out(removed || unlinked ? `removed ${removed} skill(s)${unlinked ? `, unlinked ${unlinked} link(s)` : ''}` : 'nothing to remove')

  // 원장이 장부 — 소스의 마지막 레코드가 사라지면 캐시는 더 이상 유도할 것이
  // 없는 파생물이다. 함께 제거한다.
  const remaining = new Set(readLock().map(r => String(r.source)))
  for (const src of removedSources) {
    if (remaining.has(src)) continue
    // 청소도 같은 정규화 매처 — legacy tree-URL 기록의 gitId 는 캐시명과 불일치해
    // 고아가 남았다 (9차 리뷰).
    const want = resolveSourceCacheOnly(src) ?? gitId(src)
    const cache = path.join(REPOS_DIR, want)
    if (fs.existsSync(path.join(cache, '.git'))) {
      // 캐시는 파생물이지만 실무에선 편집 워킹트리로도 쓰인다 — 커밋 안 된
      // 변경이 있으면 삭제하지 않고 사용자 손에 맡긴다(2026-10-24 사고:
      // 마지막 스킬 제거 시 미커밋 수정물이 경고 없이 소실).
      const dirty = run('git', ['-C', cache, 'status', '--porcelain'])
      if (dirty.ok && dirty.stdout.trim()) {
        out(`  ! 소스 캐시 보존 — 커밋 안 된 변경 있음: ${want} (${src}) · 정리 후 재실행하거나 직접 삭제`)
        continue
      }
      fs.rmSync(cache, { recursive: true, force: true })
      out(`  - 소스 캐시 제거: ${want} (${src})`)
    }
  }
  if (removed || unlinked) projectAll()
  return { removed } // 와이어(UI)는 이 값으로 성공/노오퍼를 판별한다 (9차 리뷰)
}
// Lock skill names predate spec normalization (cache-id dirnames on
// root-SKILL.md sources) — match a record to discovery results through the
// INSTALLED original's identity keys as well. Shared by update duties.
function lockSkillMatch(rec, discovered) {
  const installedKeys = frontmatterKeys(path.join(farmDirOf(rec), rec.skill, 'SKILL.md'))
  return discovered.find(s => s.base === rec.skill || s.name === rec.skill || installedKeys.includes(s.name)) ?? null
}

// farm 전역 파손 스윕 — 어떤 하네스 dir 든 dangling 심볼릭은 드리프트다.
// 우리 live 원본이 파손(소스 실종)이면 링크 전부와 레코드가 함께 간다.
// update 기본 의무이자 remove --broken 의 본체.
function sweepBrokenLinks() {
  let swept = 0
  const lock = readLock()
  const handled = new Set()
  for (const a of Object.keys(AGENT_TABLE)) {
    for (const scope of ['global', 'project']) {
      const dir = agentDirs(scope, [a], { optional: true })[0]
      if (!dir) continue
      let ents
      try { ents = fs.readdirSync(dir) } catch { continue }
      for (const e of ents) {
        const p = path.join(dir, e)
        const st = fs.lstatSync(p, { throwIfNoEntry: false })
        if (!st?.isSymbolicLink() || fs.existsSync(p)) continue // resolves fine — not broken
        const rec = handled.has(e) ? null : lock.find(r => r.skill === e && farmDirOf(r) === dir)
        if (rec) {
          handled.add(e)
          const n = recLinks(rec).length
          removeRecordArtifacts(rec)
          out(`  ✗ broken link removed: ${p} — 원본 상실, 링크 ${n}개·레코드 동반 제거`)
        } else {
          fs.rmSync(p)
          out(`  ✗ broken link removed: ${p}`)
        }
        swept++
      }
    }
  }
  return swept
}

// 원장에 없는 고아 하네스 링크 제거 — 전역 farm 원본을 가리키는 심볼릭인데 그
// 스킬 레코드가 없다면 이미 제거된 스킬의 잔해다. foreign 실디렉터리는 절대
// 건드리지 않는다(심볼릭만, 대상은 farm/<skill> 정확 일치만).
function removeOrphanLinks() {
  let removed = 0
  const lock = readLock()
  for (const a of Object.keys(AGENT_TABLE)) {
    const dir = agentDirs('global', [a], { optional: true })[0]
    if (!dir || dir === GLOBAL_FARM) continue
    let ents
    try { ents = fs.readdirSync(dir) } catch { continue }
    for (const e of ents) {
      const p = path.join(dir, e)
      const st = fs.lstatSync(p, { throwIfNoEntry: false })
      if (!st?.isSymbolicLink()) continue
      let abs
      try { abs = path.resolve(dir, fs.readlinkSync(p)) } catch { continue }
      if (abs !== path.join(GLOBAL_FARM, e)) continue
      if (lock.some(r => r.skill === e)) continue
      fs.rmSync(p)
      out(`  ✗ orphan link removed: ${p}`)
      removed++
    }
  }
  return removed
}

// --- update ----------------------------------------------------------------------

// 파손·실종된 하네스 링크 재결성. foreign 실디렉터리가 자리를 차지한 링크는
// 원장에서 제외된다(결코 덮어쓰지 않는다). 재결성 수를 반환.
function rebuildRecordLinks(rec) {
  const farm = farmDirOf(rec)
  const keep = []
  let rebuilt = 0
  for (const link of recLinks(rec)) {
    const d = linkDirOf(link)
    if (!d) continue
    const p = path.join(d, rec.skill)
    const want = path.relative(d, path.join(farm, rec.skill))
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    if (st && !st.isSymbolicLink()) continue // foreign occupied — 원장에서 제외만
    if (st) {
      try {
        if (fs.readlinkSync(p) === want) { keep.push(link); continue } // 건재
      } catch { /* 재결성 */ }
      fs.rmSync(p)
    }
    fs.mkdirSync(d, { recursive: true })
    fs.symlinkSync(want, p)
    keep.push(link)
    rebuilt++
  }
  rec.links = keep
  return rebuilt
}

// 레코드 하나 갱신 — update 전경과 __bg-sync 공용(의미가 갈라지면 안 된다):
//  - original: 원본 1회 재적립(스펙 재정규화 포함)·상류 이탈 시 완전 철거
//  - live: 원본은 소스 그대로 — 링크만 돌본다
//  - 공통: 파손 링크 재결성 + 원장 반영. 스킬당 정확히 1줄.
function refreshOriginalRecord(rec, skills) {
  const farm = farmDirOf(rec)
  let line = `  · ${rec.skill} (live — nothing to refresh)`
  let changed = false
  let prevDropped = null // 개명 추적 시 upsert 와 함께 제거할 옛 key 행(M2)
  if (rec.method !== 'live') {
    const match = lockSkillMatch(rec, skills)
    if (!match) {
      // 소스가 진실 — 상류에 더 없는 스킬은 드리프트다. 링크·원본·레코드 동반 철거.
      removeRecordArtifacts(rec)
      return { line: `  ✗ ${rec.skill}: no longer in source — removed`, changed: true }
    }
    const target = path.join(farm, match.base)
    const renamed = match.base !== rec.skill
    const prevSkill = rec.skill
    fs.rmSync(path.join(farm, rec.skill), { recursive: true, force: true })
    if (renamed) fs.rmSync(target, { recursive: true, force: true })
    fs.cpSync(match.dir, target, { recursive: true })
    applyStrictName(target, match) // 원격 설치는 항상 정규화 원본
    if (renamed) rec.skill = match.base
    changed = true
    line = `  ↻ ${rec.skill} (원본${renamed ? ', 설치명 재정규화' : ''})`
    if (renamed) {
      // 개명 추적 — 새 key 로 upsert 할 때 옛 key 행을 같은 원자적 쓰기에서
      // 제거한다: 옛 행이 남으면 filter(r.skill !== rec.skill) 에 걸리지 않아
      // 고아 2행·bySource 이중 refresh 로 영구 재발한다(M2).
      prevDropped = prevSkill
    }
  }
  const rebuilt = rebuildRecordLinks(rec)
  if (rebuilt) { changed = true; line += ` — 링크 ${rebuilt} 재결성` }
  lockUpsert({ ...rec }, prevDropped ? [prevDropped] : [])
  return { line, changed }
}

// --- upgrade: CLI 자신의 갱신 — 설치 방식 감지 후 각각에 맞는 경로만 제안/실행 ---
// 자동 자가변이는 하지 않는다(선례: bun/mise 알림만, brew 만 자기갱신 — 우리 원칙: 조용한 돌연변이 금지).
// npx 실행은 매번 최신을 해소하므로 대상 아님.
export function detectInstallMode(cliPath = fileURLToPath(import.meta.url)) {
  // import.meta.url 은 Node 가 이미 실경로로 해소해 준다 — 추가 realpathSync 불필요.
  // 호출자가 준 경로 형태(macOS /var 등)를 그대로 보존해 경로 비교 이식성을 유지한다.
  const real = path.resolve(cliPath)
  const seg = real.split(path.sep)
  if (seg.includes('_npx')) return { mode: 'npx', path: real }
  // node_modules 안의 CLI 는 상위에 .git 이 있어도(Homebrew·nvm 관리 트리 등) npm 소관 —
  // .git 폭업보다 먼저 판정해 패키지매니저 저장소를 checkout 으로 오판하지 않는다.
  if (seg.includes('node_modules')) return { mode: 'npm-global', path: real }
  let dir = path.dirname(real)
  while (true) {
    if (fs.existsSync(path.join(dir, '.git'))) return { mode: 'checkout', path: dir }
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return { mode: 'unknown', path: real }
}

function cmdUpgrade() {
  const inst = detectInstallMode()
  if (inst.mode === 'npx') {
    out('npx 로 실행 중 — 매 실행 최신을 해소하므로 upgrade 가 필요 없습니다.')
    return { command: 'upgrade', mode: 'npx' }
  }
  if (inst.mode === 'checkout') {
    out(`repo 체크아웃에서 실행 중(${inst.path}) — git pull 로 갱신하세요.`)
    return { command: 'upgrade', mode: 'checkout' }
  }
  if (inst.mode !== 'npm-global') die(`설치 방식을 특정할 수 없음(${inst.path}) — npm install -g kskills@latest 로 갱신하세요.`)
  const latest = run('npm', ['view', 'kskills', 'version'])
  if (!latest.ok) die(`npm registry 조회 실패: ${latest.out.trim()}`)
  const v = latest.stdout.trim()
  if (v === VERSION) {
    out(`이미 최신 — ${VERSION}`)
    return { command: 'upgrade', mode: 'npm-global', version: VERSION, latest: v, updated: false }
  }
  out(`${VERSION} → ${v} 갱신 중…`)
  const r = spawnSync('npm', ['install', '-g', `kskills@${v}`], { stdio: 'inherit' })
  if (r.status !== 0) die('npm install -g 실패 — 위 npm 출력 참고')
  out(`${v} 설치 완료 — kskills --version 으로 확인하세요.`)
  return { command: 'upgrade', mode: 'npm-global', version: VERSION, latest: v, updated: true }
}

// 마이그레이션 임시이름 접미 — 사본→링크 교체의 원자화에 쓰는 우리 소유 이름.
const MIG_TMP = '.kskills-mig'

// 구 원장(하네스별 dir 레코드·method 'copy') → 신 스키마 1회 자동 마이그레이션.
// 실기기 farm 을 다루는 파괴적 절차다 — dry-run 판정 → 백업 → 단계별 로그,
// 실패 시 즉시 중단 + 원장·FS 롤백. 원장이 아는 경로만 건드린다(foreign 무손상).
function migrateLedger() {
  const legacy = readLock()
  if (!lockHasLegacy(legacy)) return false
  const farm = GLOBAL_FARM
  const backup = `${LOCK_FILE}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
  out(`마이그레이션: 구 스키마 원장 발견 (${legacy.filter(isLegacyRecord).length}레코드) — dry-run 판정`)
  // 링크 id 복원 — 전역 dir 은 agentId, 프로젝트 dir 은 '<agentId>@<absDir>'
  const agentIdFor = (dir) => {
    for (const [a, [, glob]] of Object.entries(AGENT_TABLE)) if (glob && expand(glob) === dir) return a
    for (const [a, [proj]] of Object.entries(AGENT_TABLE)) if (dir.endsWith(proj)) return `${a}@${dir}`
    return `@${dir}`
  }
  const groups = new Map() // skill → { source, dirs }
  for (const r of legacy) {
    if (!isLegacyRecord(r)) continue
    const g = groups.get(r.skill) ?? { source: String(r.source), dirs: [] }
    if (!g.dirs.includes(r.dir)) g.dirs.push(r.dir)
    groups.set(r.skill, g)
  }
  const plan = []
  const dropped = []
  for (const [skill, g] of groups) {
    const farmP = path.join(farm, skill)
    const fst = fs.lstatSync(farmP, { throwIfNoEntry: false })
    const farmOk = Boolean(fst && (fst.isSymbolicLink() || fs.existsSync(path.join(farmP, 'SKILL.md'))))
    let from = null
    if (farmOk) from = farmP
    else {
      // farm 원본 부재 — 하네스 사본 중 최신(mtime) 을 farm 으로 승격한다
      const copies = g.dirs.filter(d => d !== farm && fs.existsSync(path.join(d, skill, 'SKILL.md')))
      if (copies.length) from = copies.map(d => ({ d, m: fs.statSync(path.join(d, skill)).mtimeMs })).sort((x, y) => y.m - x.m)[0].d
    }
    if (!from) { dropped.push(skill); continue }
    if (!farmOk && fst && !fst.isSymbolicLink())
      die(`마이그레이션 불가: ${farmP} 이(가) 스킬 아닌 실디렉터리로 점유 — 직접 확인 후 재실행 (${skill})`)
    plan.push({ skill, source: g.source, dirs: g.dirs, from, promote: from !== farmP })
  }
  fs.mkdirSync(KSKILLS_HOME, { recursive: true })
  fs.copyFileSync(LOCK_FILE, backup)
  out(`마이그레이션: 원장 백업 → ${backup}`)
  // 교체 원자화(m4): 임시 이름 링크 생성 → 사본을 통째로 대피(rename) → 링크
  // 안착. 대피본은 성공 확정 후에 청소한다 — 청소(rm)는 부분삭제 될 수 있어
  // 롤백 경로에 두면 '반쯤 지워진 사본'이 되살아난다. 실패 시 원장뿐 아니라
  // 이미 교체한 슬롯도 무결한 대피본 rename 으로 역연산 복구한다.
  const doneLinks = [] // { d, skill } — 교체 완료분(롤백 역연산 대상)
  const asides = [] // 대피했던 사본 경로 — 성공 확정 후 best-effort 청소
  const made = [] // 마이그레이션이 mkdir 한 dir(롤백 시 비어있으면 제거)
  const swapIn = (staged, dest) => { // staged → dest 원자 안착(안착 실패 시 되돌림)
    const stale = dest + MIG_TMP + '-old'
    const fst = fs.lstatSync(dest, { throwIfNoEntry: false })
    if (fst) fs.renameSync(dest, stale)
    try { fs.renameSync(staged, dest) }
    catch (e) {
      fs.rmSync(staged, { recursive: true, force: true })
      if (fst) { try { fs.renameSync(stale, dest) } catch { /* 최선 복구 */ } }
      throw e
    }
    if (fst) asides.push(stale) // 청소는 성공 확정 후
  }
  const replaceWithLink = (d, skill, farmP) => {
    if (!fs.existsSync(d)) { fs.mkdirSync(d, { recursive: true }); made.push(d) }
    const entry = path.join(d, skill)
    const tmp = entry + MIG_TMP
    const aside = entry + MIG_TMP + '-old'
    fs.rmSync(tmp, { recursive: true, force: true }) // 지난 실패 잔해(우리 임시 이름)
    fs.symlinkSync(path.relative(d, farmP), tmp) // ① 임시 이름 링크 — 실패해도 실물 무상
    try {
      const st = fs.lstatSync(entry, { throwIfNoEntry: false })
      if (st) fs.renameSync(entry, aside) // ② 사본 통째로 대피(원자적 — 부분 삭제 불가)
      fs.renameSync(tmp, entry) // ③ 링크 안착
      if (st) asides.push(aside)
    } catch (e) {
      // 역연산 — ①~③ 사이에서 무너져도 대피본은 무결하다: ours 링크만 치우고
      // 통째 rename 으로 원위치. 슬롯은 언제나 원 상태로 돌아간다.
      try {
        if (fs.lstatSync(tmp, { throwIfNoEntry: false })) fs.rmSync(tmp, { force: true })
        else if (fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) fs.rmSync(entry, { force: true })
        if (fs.lstatSync(aside, { throwIfNoEntry: false })) fs.renameSync(aside, entry)
      } catch { /* 최선 복구 */ }
      throw e
    }
    doneLinks.push({ d, skill })
  }
  try {
    const next = legacy.filter(r => !isLegacyRecord(r))
    for (const p of plan) {
      const farmP = path.join(farm, p.skill)
      if (p.promote) {
        const staged = farmP + MIG_TMP
        fs.rmSync(staged, { recursive: true, force: true })
        fs.cpSync(path.join(p.from, p.skill), staged, { recursive: true })
        swapIn(staged, farmP)
        out(`마이그레이션: ${p.skill} — 하네스 사본(${p.from})을 farm 원본으로 승격`)
      } else out(`마이그레이션: ${p.skill} — farm 원본 확인`)
      const links = []
      for (const d of p.dirs) {
        if (d === farm) continue // farm 은 원본 소재 — 링크 아님
        replaceWithLink(d, p.skill, farmP)
        links.push(agentIdFor(d))
        out(`마이그레이션: ${p.skill} — ${path.join(d, p.skill)} 사본 → farm 링크 교체`)
      }
      const prior = next.find(r => r.skill === p.skill) // 혼합 원장: 신 레코드와 병합
      if (prior) prior.links = [...new Set([...recLinks(prior), ...links])]
      else next.push({ skill: p.skill, source: p.source, links, method: 'original' })
    }
    for (const s of dropped) out(`마이그레이션: ${s} — 원본·사본 모두 없음, 레코드 폐기`)
    writeLock(next)
    out(`마이그레이션: 완료 — ${plan.length}스킬 신 스키마 (${next.length}레코드)`)
    // 대피본 청소 — 교체·원장 전부 성공 확정 뒤. 못 지우는 잔해(읽기전용
    // 하위dir 등)는 이름 그대로 남기고 경고한다(원장·링크 정합에는 무관).
    for (const a of asides) {
      try { fs.rmSync(a, { recursive: true, force: true }) }
      catch { out(`  ! ${a} 제거 실패 — 직접 확인 후 삭제`) }
    }
  } catch (e) {
    // 역연산 복구(m4): 원장만 되돌리면 이미 링크로 교체한 하네스 슬롯이 legacy
    // 원장(사본 주장)과 어긋난 채 남는다. 교체 완료분은 무결한 대피본을 통째
    // rename 으로 되돌리고(대피본이 없으면 farm 원본에서 사본 재적립), 우리가
    // 만든 빈 dir 을 치운 뒤 원장을 복원한다.
    for (const done of doneLinks) {
      const entry = path.join(done.d, done.skill)
      const aside = entry + MIG_TMP + '-old'
      try {
        if (!fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) continue
        fs.rmSync(entry, { force: true })
        if (fs.lstatSync(aside, { throwIfNoEntry: false })) fs.renameSync(aside, entry)
        else if (fs.existsSync(path.join(farm, done.skill, 'SKILL.md')))
          fs.cpSync(path.join(farm, done.skill), entry, { recursive: true })
      } catch { /* 최선 복구 */ }
    }
    for (const d of made) { try { fs.rmdirSync(d) } catch { /* 비어있지 않으면 유지 */ } }
    try { fs.copyFileSync(backup, LOCK_FILE) } catch { /* 최선 복구 */ }
    die(`마이그레이션 실패 — 원장·FS 롤백(${backup} 복원): ${redact(String(e.message || e))}`)
  }
  return true
}

// 소스의 미설치 스킬 안내 — 캐시 repo 가 있는 소스만(다운로드 임시 루트 제외).
// 스킬당 1줄 원칙: 이미 갱신 줄이 나온 스킬은 다시 안내하지 않는다.
function reportAvailable(label, skills) {
  const id = resolveSourceCacheOnly(String(label))
  if (!id || !fs.existsSync(path.join(REPOS_DIR, id, '.git'))) return
  const recs = readLock().filter(r => String(r.source) === String(label) || resolveSourceCacheOnly(String(r.source)) === id)
  for (const s of skills) {
    if (s.internal) continue
    if (recs.some(rec => lockSkillMatch(rec, [s]))) continue
    out(`  + available: ${s.name} — kskills add 로 설치`)
  }
}

// ff pull 로 들어온 커밋 목록 — 캐시 repo 의 ORIG_HEAD..HEAD (clone 직후엔 없다)
function printIncomingLog(label) {
  const id = resolveSourceCacheOnly(String(label))
  if (!id || !fs.existsSync(path.join(REPOS_DIR, id, '.git'))) return
  const log = run('git', ['-C', path.join(REPOS_DIR, id), 'log', '--oneline', 'ORIG_HEAD..HEAD'])
  if (log.ok) for (const l of log.stdout.trim().split('\n')) if (l) out(`    ${l}`)
}

async function cmdUpdate(flags, pos) {
  if (flags.skill.length) die(`update: -s does not apply here (per-skill refresh is not supported; got: ${flags.skill.join(', ')})`)
  if (flags.list || flags.copy) die('update: -l/--copy do not apply here (they belong to add/use)')
  if (flags.check) {
    if (pos.length) die(`update --check: source args do not apply (full sweep only; got: ${pos.join(', ')})`)
    return await checkNow()
  }
  // 구 스키마 감지 시 1회 자동 마이그레이션 — --no-migrate 로 회피(이번 실행 중단)
  if (flags.noMigrate) {
    if (lockHasLegacy()) die('update: 구 스키마 원장(dir 필드) 발견 — --no-migrate 상태로는 update 를 진행할 수 없다 (플래그 제거 시 자동 마이그레이션)')
  } else migrateLedger()
  let changed = false
  // source args scope BOTH stages — a named source must never trigger work
  // the user did not ask for (and an unmatched name is an error, not a no-op)
  const wanted = pos.length ? pos : null
  // [@]<skill>[@<registry>] 인자는 레지스트리 해소 후 url로 정규화 — 설치 기록은 url로 매칭된다
  if (wanted) for (let i = 0; i < wanted.length; i++) {
    const p = parseRegistryExpr(String(wanted[i]))
    if (!p) continue
    wanted[i] = registryResolveEntry(p.skill, p.registry).entry.source.url
  }
  const sameSource = (a, b) => String(a) === String(b)
    || resolveSourceCacheOnly(String(a)) === resolveSourceCacheOnly(String(b))
    || (fs.existsSync(String(a)) && fs.existsSync(String(b)) && normPath(String(a)) === normPath(String(b)))
  const allRecords = readLock()
  fs.mkdirSync(REPOS_DIR, { recursive: true })
  const repos = fs.readdirSync(REPOS_DIR, { withFileTypes: true })
    .filter(e => e.isDirectory() && fs.existsSync(path.join(REPOS_DIR, e.name, '.git')))
    .map(e => path.join(REPOS_DIR, e.name))
  // 원장이 장부 — 레코드 없는 캐시는 드리프트(카탈로그 둘러보기 잔해 등):
  // 조용히 지우되 보고는 하고, 절대 pull 하지 않는다
  const managed = new Set(allRecords.map(r => resolveSourceCacheOnly(String(r.source)) ?? gitId(String(r.source))))
  for (const r of repos.filter(r => !managed.has(path.basename(r)))) {
    fs.rmSync(r, { recursive: true, force: true })
    out(`  - 미설치 캐시 제거: ${path.basename(r)}`)
  }
  const managedRepos = repos.filter(r => managed.has(path.basename(r)))
  // Validate EVERY named source BEFORE any mutation — a static argument error
  // must never leave refreshed originals with skipped projections behind
  const hasLiveTarget = (p) => {
    const target = normPath(p)
    if (!fs.existsSync(target)) return false
    for (const a of Object.keys(AGENT_TABLE)) {
      for (const dir of [agentDirs('global', [a], { optional: true })[0], agentDirs('project', [a], { optional: true })[0]].filter(Boolean)) {
        let ents
        try { ents = fs.readdirSync(dir) } catch { continue }
        for (const e of ents) {
          const q = path.join(dir, e)
          if (!fs.lstatSync(q, { throwIfNoEntry: false })?.isSymbolicLink()) continue
          const t = normPath(fs.readlinkSync(q))
          if (t === target || t.startsWith(target + path.sep)) return true
        }
      }
    }
    return false
  }
  const liveNoop = []
  if (wanted) {
    const unmatched = wanted.filter(p => {
      const hitRec = allRecords.some(rec => sameSource(p, rec.source))
      const hitRepo = managedRepos.some(r => resolveSourceCacheOnly(p) === path.basename(r))
      const hitLive = hasLiveTarget(p)
      if (!hitRec && !hitRepo && hitLive) liveNoop.push(p)
      return !hitRec && !hitRepo && !hitLive
    })
    if (liveNoop.length) for (const s of liveNoop) out(`  ${s}: live install — nothing to refresh`)
    if (unmatched.length) die(`no cached repo or installed skill matches: ${unmatched.join(', ')}`)
  }
  const records = allRecords
    .filter(rec => !wanted || wanted.some(p => sameSource(p, rec.source)))
  if (!records.length) {
    if (wanted) return // live-only args — honest no-op (validation passed above)
    out('nothing to update — run: kskills add'); return
  }
  // 소스별 1회 obtain — 한 소스가 여러 레코드를 먹여도 클론/풀은 1번이다.
  // 출력은 스킬당 정확히 1줄.
  const bySource = new Map()
  for (const rec of records) {
    const k = String(rec.source)
    if (!bySource.has(k)) bySource.set(k, [])
    bySource.get(k).push(rec)
  }
  const srcCache = new Map()
  const sourceOnce = async (label) => {
    if (!srcCache.has(label)) {
      try {
        const src = await resolveSource(String(label), { fatal: false }) // dead source records isolate too
        const { root } = await obtain(src, { fatal: false })
        srcCache.set(label, { skills: discoverSkills(root).map(skillInfo) })
      } catch (e) { srcCache.set(label, { error: e }) }
      const s = srcCache.get(label)
      if (!s.error) { out(`→ ${label} (cache refreshed once)`); printIncomingLog(label) }
    }
    const s = srcCache.get(label)
    if (s.error) throw s.error
    return s.skills
  }
  // 카탈로그 동기화 — update 가 소스를 끝까지 성공했을 때만 syncedSha 를 받은 HEAD 로
  // 옮긴다. 옮기지 않으면 remoteSha !== syncedSha 가 남아 `list` 가 계속 ●낡음 을
  // 띄운다(0.3.5 결함: syncedSha 를 옮기는 곳이 자동 sync 경로 하나뿐이었다).
  const syncedIds = new Set()
  for (const [label, recs] of bySource) {
    let skills = null
    let failed = false
    if (recs.some(r => r.method !== 'live')) {
      try { skills = await sourceOnce(label) }
      catch (e) {
        failed = true
        for (const rec of recs) out(`  ! ${rec.skill}: update failed — ${redact(String(e.message || e))}`)
        continue
      }
    }
    for (const rec of recs) {
      try {
        const r = refreshOriginalRecord(rec, skills)
        out(r.line)
        if (r.changed) changed = true
      } catch (e) {
        failed = true
        out(`  ! ${rec.skill}: update failed — ${redact(String(e.message || e))}`)
      }
    }
    if (skills) reportAvailable(label, skills)
    // 부분 실패는 옮기지 않는다 — 다음 update 가 같은 일을 다시 하도록.
    if (!failed) syncedIds.add(resolveSourceCacheOnly(String(label)) ?? gitId(String(label)))
  }
  if (syncedIds.size) syncCatalogAfterUpdate(syncedIds)
  // 파손 스윕 + 고아 링크 청소 — 캐시 유무와 무관한 기본 의무
  if (sweepBrokenLinks()) changed = true
  if (removeOrphanLinks()) changed = true
  if (changed) projectAll()
}

// update 가 성공한 소스의 카탈로그 판을 받은 HEAD 로 맞춘다 — 자동 sync 경로가 쓰는
// 것과 같은 필드지만, 이쪽은 «이번 실행이 그 소스를 끝까지 갱신했다» 는 사실을 근거로
// 한다. 카탈로그가 없으면(자동 스윕 전) 조용히 넘어간다.
function syncCatalogAfterUpdate(ids) {
  let cat
  try { cat = readCatalog() } catch { return }
  if (!cat || !cat.sources) return
  let dirty = false
  for (const id of ids) {
    const s = cat.sources[id]
    if (!s) continue
    let head = s.remoteSha
    try {
      head = execFileSync('git', ['-C', path.join(REPOS_DIR, id), 'rev-parse', 'HEAD'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim() || head
    } catch { /* 캐시가 없거나 git 실패 — 장부의 remoteSha 를 그대로 쓴다 */ }
    if (!head) continue
    if (s.syncedSha === head && (s.changesSinceSync || 0) === 0) continue
    s.syncedSha = head
    s.changesSinceSync = 0
    s.lastError = null
    dirty = true
    logAuto(`update sync: ${id} → ${String(head).slice(0, 7)}`)
  }
  if (dirty) writeCatalog(cat)
}

function resolveSourceCacheOnly(p) {
  try {
    const s = resolveSourceSync(p)
    return s.id
  } catch { return null }
}

function resolveSourceSync(src) {
  // 레지스트리 라벨도 동기 해소 — 매처 정규화가 전 소스 형식에 전근이다.
  // 실패는 null 반환(캐시 전용 계약) — 미등록 레지스트리·항목 없음은 상위 ?? gitId 폴백.
  const expr = parseRegistryExpr(src)
  if (expr) {
    const cfg = registriesConfig()
    const rn = expr.registry ?? cfg.default
    if (cfg.registries[rn]) {
      try { return resolveSourceSync(registryResolveEntry(expr.skill, expr.registry).entry.source.url) } catch { return { id: null } }
    }
  }
  let m = src.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tree\/([^/]+)\/(.+?)(?:\/)?$/)
  if (m) return { id: `${segEsc(m[1])}__${segEsc(m[2].replace(/\.git$/, ''))}` }
  m = src.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/)
  if (m) return { id: `${segEsc(m[1])}__${segEsc(m[2])}` }
  if (/^(https?|git|ssh|file):\/\//.test(src) || /^git@/.test(src) || /\.git$/.test(src)) return { id: gitId(src) }
  m = src.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
  if (m) return { id: `${segEsc(m[1])}__${segEsc(m[2])}` }
  return { id: null }
}

// --- auto-update: lazy 2-tier on invoke (0.2.8) ---------------------------------
// Tier 1 (catalog check): every CLI run reads catalog.json offline; a detached
// sweep child spawns only when the last complete sweep is >12h old — git
// ls-remote per source, pool 6, atomic write. 12h sliding TTL == at most two
// sweeps a day (user cadence: morning + afternoon); no cron, no fixed window.
// Tier 2 (surgical farm sync): when a fresh complete sweep shows drift
// (changesSinceSync >= trigger, or >= 1 past the backstop), a detached child
// Tunables (lazy reads — env per call keeps tests and per-invocation overrides honest):
//   KSKILLS_SWEEP_MAX_AGE_H  sweep ceiling, default 12h (== ≤2 sweeps/day), floor 1
//   KSKILLS_SYNC_BACKSTOP_H  days-without-sync backstop, default 168h, floor 12
//   KSKILLS_SYNC_TRIGGER     drift observations before sync, default 2, floor 1
//   KSKILLS_AUTO_UPDATE=0    master off (same as KSKILLS_NO_BACKGROUND for spawning)
const envNum = (name, def, min) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v >= min ? v : def
}
const sweepMaxAgeMs = () => envNum('KSKILLS_SWEEP_MAX_AGE_H', 12, 1) * 3600 * 1000
const syncBackstopMs = () => envNum('KSKILLS_SYNC_BACKSTOP_H', 168, 12) * 3600 * 1000
const syncTriggerCount = () => envNum('KSKILLS_SYNC_TRIGGER', 2, 1)
const AUTO_STATE_DIR = path.resolve(expand(process.env.KSKILLS_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'skills')))
const CATALOG_FILE = path.join(AUTO_STATE_DIR, 'catalog.json')
const AUTO_LOG = path.join(AUTO_STATE_DIR, 'update.log')

function readCatalog() {
  try {
    const j = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'))
    if (j && j.version === 1) return j
  } catch { /* 없음·깨짐 = 최초 상태 */ }
  return { version: 1, sources: {}, lastCompleteSweep: null, lastSync: null }
}

// temp+rename — a truncated catalog must never replace a readable one.
function writeCatalog(cat) {
  fs.mkdirSync(AUTO_STATE_DIR, { recursive: true })
  const tmp = `${CATALOG_FILE}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  fs.writeFileSync(tmp, JSON.stringify(cat, null, 2) + '\n')
  fs.renameSync(tmp, CATALOG_FILE)
}

function catalogNeedsSweep(cat, now = Date.now()) {
  return !cat.lastCompleteSweep || now - Date.parse(cat.lastCompleteSweep) > sweepMaxAgeMs()
}

// Tier-2 trigger — only judged on a FRESH complete sweep (stale data is no data).
function catalogNeedsSync(cat, now = Date.now()) {
  if (catalogNeedsSweep(cat, now)) return false
  const counts = Object.values(cat.sources).map(s => s.changesSinceSync || 0)
  const lastSync = cat.lastSync ? Date.parse(cat.lastSync) : 0
  return counts.some(c => c >= syncTriggerCount()) || (counts.some(c => c >= 1) && (!lastSync || now - lastSync > syncBackstopMs()))
}

// 완전 스윝 계약: counters/lastCompleteSweep move ONLY on an all-success sweep
// (flapping sources must not inflate drift). Partial failure updates
// checkedAt/lastError for the successes and leaves everything else untouched.
// A source's FIRST observation seeds syncedSha = remoteSha — a fresh install
// is in sync by definition, and there is no prior observation to diff against.
function applySweepResult(cat, results, now = new Date()) {
  const allOk = results.every(r => r.ok) // vacuous true: zero sources = complete
  for (const r of results) {
    const prev = cat.sources[r.id]
    if (!prev) {
      cat.sources[r.id] = { remoteSha: r.sha, syncedSha: r.sha, changesSinceSync: 0, checkedAt: now.toISOString(), lastError: null }
      continue
    }
    prev.checkedAt = now.toISOString()
    prev.lastError = r.ok ? null : String(r.error)
    if (!allOk) continue
    if (r.sha && r.sha !== prev.remoteSha && r.sha !== prev.syncedSha) prev.changesSinceSync = (prev.changesSinceSync || 0) + 1
    if (r.sha && r.sha === prev.syncedSha) prev.changesSinceSync = 0 // drift resolved elsewhere — re-arm
    prev.remoteSha = r.sha
  }
  if (allOk) cat.lastCompleteSweep = now.toISOString()
  return cat
}

// Observable git sources from the lock ledger: id (same normalization as
// update's managed-set matcher) → ls-remote-able URL. Local paths and plain
// download URLs have no remote HEAD — they are not catalog subjects.
function catalogSources() {
  const map = new Map()
  for (const r of readLock()) {
    const src = String(r.source)
    let url = null
    const expr = parseRegistryExpr(src)
    if (expr) {
      try { url = registryResolveEntry(expr.skill, expr.registry).entry.source.url } catch { /* 레지스트리 소실 — 관측 불가 */ }
    }
    if (!url) {
      if (/^(ssh|git|file):\/\//.test(src) || /^git@/.test(src) || /\.git$/.test(src)) url = src
      else {
        const m = src.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/)
        if (m) url = `https://github.com/${m[1]}/${m[2]}.git`
      }
    }
    if (!url) continue
    const id = resolveSourceCacheOnly(src) ?? gitId(src)
    if (id && !map.has(id)) map.set(id, url)
  }
  return map
}

// async island (child_process pool) — this file is spawnSync-styled, but a
// parallel ls-remote sweep is the one place async pays for itself
function lsRemote(url) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('git', ['ls-remote', url, 'HEAD'], { env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) { return resolve({ ok: false, error: String(e.message || e) }) }
    let buf = '', err = ''
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* already gone */ } }, 30_000)
    child.stdout.on('data', d => { buf += d })
    child.stderr.on('data', d => { err += d })
    child.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: String(e.message || e) }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      const sha = buf.trim().split('\t')[0]?.trim() || ''
      if (code === 0 && sha) resolve({ ok: true, sha })
      else resolve({ ok: false, error: redact((err || buf || `exit ${code}`).trim()) })
    })
  })
}

async function pooled(items, limit, worker) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await worker(items[i], i)
    }
  }))
  return out
}

async function runCatalogSweep() {
  const sources = [...catalogSources().entries()]
  const results = await pooled(sources, 6, async ([id, url]) => {
    const r = await lsRemote(url)
    return { id, ok: r.ok, sha: r.sha, error: r.error }
  })
  const cat = applySweepResult(readCatalog(), results)
  writeCatalog(cat)
  return { cat, results }
}

function logAuto(msg) {
  try {
    fs.mkdirSync(AUTO_STATE_DIR, { recursive: true })
    fs.appendFileSync(AUTO_LOG, `${new Date().toISOString()} ${msg}\n`)
  } catch { /* 로그 실패는 본문이 아님 */ }
}

// One-shot O_EXCL acquisition (no waiting): background work never queues
// behind a live holder. A stale lock (holder crashed) breaks after staleMs.
function acquireBgLock(lockPath, staleMs) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const st = fs.statSync(lockPath, { throwIfNoEntry: false })
  if (st && Date.now() - st.mtimeMs > staleMs) { try { fs.rmSync(lockPath, { force: true }) } catch { /* racing */ } }
  try { fs.closeSync(fs.openSync(lockPath, 'wx')) } catch (e) {
    if (e.code === 'EEXIST') return null
    throw e
  }
  return () => { try { fs.rmSync(lockPath, { force: true }) } catch { /* already gone */ } }
}

function bgSpawn(sub) {
  if (process.env.KSKILLS_NO_BACKGROUND === '1') return // kill switch — tests/CI
  try {
    // env 플래그로 백그라운드 자식 안에서의 재귀 spawn 차단
    spawn(process.execPath, [fileURLToPath(import.meta.url), sub],
      { detached: true, stdio: 'ignore', env: { ...process.env, KSKILLS_NO_BACKGROUND: '1' } }).unref()
  } catch { /* 조용히 — 전경 오염 금지 */ }
}

// 메인 진입 훅: catalog 오프라인 판정만 하고 필요한 티어를 detached 로 띄운다
let entrySpawnedSync = false // 출구 훅의 이중 spawn 방지 — 같은 catalog 를 다시 판정하지 않는다
function maybeAutoUpdate() {
  try {
    if (autoUpdateOff()) return
    const cat = readCatalog()
    if (catalogNeedsSweep(cat)) return bgSpawn('__bg-catalog')
    if (catalogNeedsSync(cat)) { entrySpawnedSync = true; bgSpawn('__bg-sync') }
  } catch { /* 조용히 — 전경 오염 금지 */ }
}
const autoUpdateOff = () => ['0', 'false', 'off'].includes(String(process.env.KSKILLS_AUTO_UPDATE || '').toLowerCase()) || process.env.KSKILLS_NO_BACKGROUND === '1'

async function bgCatalogCommand() {
  const release = acquireBgLock(CATALOG_FILE + '.lock', 60_000) // 단일비행 — 잡혀 있으면 조용히 스킵
  if (!release) return { command: '__bg-catalog', skipped: true }
  try {
    const { results } = await runCatalogSweep()
    const fails = results.filter(r => !r.ok)
    logAuto(`catalog sweep: ${results.length - fails.length}/${results.length} ok${fails.length ? ` — ${fails.map(f => `${f.id}: ${f.error}`).join('; ')}` : ''}`)
    // 티어2 트리거는 메인 진입 판정이 유일 — 여기서 연쇄 spawn 하지 않는다
    // (직렬 계약: sweep 결과를 다음 전경 실행이 읽고 판정한다. 연쇄는
    // 전경과 배경 sync 의 lock 경합을 만든다)
  } catch (e) { logAuto(`catalog sweep failed: ${String(e.message || e)}`) }
  finally { release() }
  return { command: '__bg-catalog' }
}

async function bgSyncCommand() {
  // 전역 lock 획득 실패 시 즉시 종료 — 이 repo의 lock은 데이터 소실을 막는 유일선
  const release = acquireBgLock(LOCK_FILE + '.lock', 30_000)
  if (!release) { logAuto('sync skipped — foreground kskills holds the lock'); return { command: '__bg-sync', skipped: true } }
  try {
    const cat = readCatalog()
    const stale = Object.entries(cat.sources)
      .filter(([, s]) => (s.changesSinceSync || 0) >= 1 && s.remoteSha && s.remoteSha !== s.syncedSha)
      .map(([id]) => id)
    if (!stale.length) return { command: '__bg-sync', idle: true }
    const urls = catalogSources()
    const srcCache = new Map() // obtain once per source label — pull은 소스당 1회면 족하다
    const sourceOnce = async (label) => {
      if (!srcCache.has(label)) {
        try {
          const src = await resolveSource(String(label), { fatal: false, quiet: true })
          const { root } = await obtain(src, { fatal: false, quiet: true })
          srcCache.set(label, { skills: discoverSkills(root).map(skillInfo) })
        } catch (e) { srcCache.set(label, { error: e }) }
      }
      const s = srcCache.get(label)
      if (s.error) throw s.error
      return s.skills
    }
    await pooled(stale, 4, async (id) => {
      const recs = readLock().filter(r => (resolveSourceCacheOnly(String(r.source)) ?? gitId(String(r.source))) === id)
      try {
        let changed = false
        if (recs.length || fs.existsSync(path.join(REPOS_DIR, id, '.git'))) {
          const label = recs[0] ? String(recs[0].source) : urls.get(id)
          if (label) await sourceOnce(label) // pull/clone the cache repo
          for (const rec of recs) {
            if (refreshOriginalRecord(rec, await sourceOnce(String(rec.source))).changed) changed = true
          }
          if (changed) projectAll()
        } // no records + no cache = nothing installed from this source — nothing to sync
        const s = cat.sources[id]
        s.syncedSha = s.remoteSha
        s.changesSinceSync = 0
        logAuto(`sync: ${id} → ${String(s.syncedSha).slice(0, 7)}`)
      } catch (e) {
        if (cat.sources[id]) cat.sources[id].lastError = String(e.message || e)
        logAuto(`sync failed: ${id} — ${redact(String(e.message || e))}`)
      }
    })
    cat.lastSync = new Date().toISOString()
    writeCatalog(cat)
  } catch (e) { logAuto(`sync failed: ${String(e.message || e)}`) }
  finally { release() }
  return { command: '__bg-sync' }
}

// update --check: run the tier-1 sweep RIGHT NOW (no lock), list drift, exit 1 on drift
async function checkNow() {
  if (!catalogSources().size) { out('관측 대상 git 소스 없음 — 설치 기록에 원격 소스가 없다'); return { command: 'update', check: true, drift: 0 } }
  const { cat, results } = await runCatalogSweep()
  let drift = 0
  for (const r of results) {
    const s = cat.sources[r.id]
    if (!r.ok) { out(`! ${r.id}: ${r.error}`); continue }
    if (s.remoteSha !== s.syncedSha) { drift++; out(`${r.id}: 낡음 (로컬 ${String(s.syncedSha).slice(0, 7) || '없음'} → 원격 ${String(s.remoteSha).slice(0, 7)})`) }
    else out(`${r.id}: 최신`)
  }
  if (drift) process.exitCode = 1
  return { command: 'update', check: true, drift }
}

// list marker: offline catalog read — remoteSha !== syncedSha 인 스킬에 ●낡음
function staleSourceIds() {
  const cat = readCatalog()
  return new Set(Object.entries(cat.sources)
    .filter(([, s]) => s.remoteSha && s.syncedSha && s.remoteSha !== s.syncedSha)
    .map(([id]) => id))
}

// --- find ------------------------------------------------------------------------

async function cmdFind(flags, pos) {
  if (pos.length > 1) die(`unexpected argument(s): ${pos.slice(1).join(', ')} (one query per find)`)
  const q = (pos[0] ?? '').toLowerCase()
  const results = []
  const lock = readLock()
  const found = new Map()
  ledgerRows(lock, found)
  scanScope('global', Object.keys(AGENT_TABLE), found, lock)
  scanScope('project', Object.keys(AGENT_TABLE), found, lock)
  for (const rec of found.values()) {
    // search installed skills by their IDENTITY (authored name/address +
    // description via skillInfo), not just the farm dirname — same model as
    // remove's frontmatterKeys and the cache-side search
    const info = rec.dir && fs.existsSync(path.join(rec.dir, 'SKILL.md')) ? skillInfo(rec.dir) : { name: rec.name, desc: '' }
    const keys = [rec.name, info.name, info.desc].filter(Boolean).map(s => s.toLowerCase())
    if (!q || keys.some(k => k.includes(q))) results.push({ where: 'installed', name: rec.name, desc: rec.kind, source: rec.source })
  }
  fs.mkdirSync(REPOS_DIR, { recursive: true })
  for (const e of fs.readdirSync(REPOS_DIR, { withFileTypes: true })) {
    const repo = path.join(REPOS_DIR, e.name)
    if (!e.isDirectory() || !fs.existsSync(path.join(repo, '.git'))) continue
    for (const s of discoverSkills(repo).map(skillInfo))
      if (!q || s.name.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q))
        results.push({ where: 'cache', name: s.name, desc: s.desc, source: e.name })
  }
  if (!results.length) { out(q ? `no match for: ${q}` : 'no skills found'); return }
  for (const r of results)
    out(`${r.where.padEnd(10)} ${r.name.padEnd(24)} ${r.desc}`.trimEnd())
}

// --- use -------------------------------------------------------------------------

async function cmdUse(flags, pos) {
  if (!pos.length) die('use: give a source (e.g. kskills use <owner/repo> --skill <skill>)')
  if (pos.length > 1) die(`unexpected argument(s): ${pos.slice(1).join(', ')} (one source per use)`)
  if (flags.skill.length > 1) die(`use: exactly one skill per invocation (got ${flags.skill.length}: ${flags.skill.join(', ')})`)
  const source = await resolveSource(pos[0])
  const { root } = await obtain(source)
  const skills = discoverSkills(root).map(skillInfo)
  if (!skills.length) die(`no skills found under ${source.subpath ?? root}${source.subpath ? ` (in ${root})` : ''}`)
  let pick = skills[0]
  const regSel = source.skills ?? [] // 레지스트리 단일 스킬 항목 — use도 자동 선택된다
  if (flags.skill.length || regSel.length) {
    const want = flags.skill.length ? flags.skill : regSel
    pick = skills.find(s => want.includes(s.name) || want.includes(s.base))
    if (!pick) die(`skill(s) not found: ${want.join(', ')} (available: ${skills.map(s => s.name).join(', ')})`)
  } else if (skills.length > 1) {
    out(`multiple skills in source — pick one with -s:`)
    for (const s of skills) out(`  - ${s.name}  ${s.desc}`)
    return
  }
  const text = fs.readFileSync(path.join(pick.dir, 'SKILL.md'), 'utf8')
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const extras = fs.readdirSync(pick.dir).filter(f => f !== 'SKILL.md')
  const prompt = [
    `You now have access to the skill "${pick.name}": ${pick.desc}`,
    ``,
    `<skill name="${pick.name}">`,
    body.trim(),
    `</skill>`,
    extras.length ? `\nAdditional files in the skill directory (${pick.dir}): ${extras.join(', ')}` : '',
  ].filter(x => x !== '').join('\n')
  if (flags.agent && typeof flags.agent[0] === 'string') {
    const r = spawnSync(flags.agent[0], { input: prompt, shell: true, stdio: ['pipe', 'inherit', 'inherit'], env: process.env })
    process.exit(r.status ?? 1)
  }
  out(prompt)
}

// --- init ------------------------------------------------------------------------

function cmdInit(pos) {
  if (pos.length > 1) die(`unexpected argument(s): ${pos.slice(1).join(', ')} (one directory per init)`)
  const dir = pos.length ? path.resolve(expand(pos[0])) : process.cwd()
  const name = path.basename(dir)
  const file = path.join(dir, 'SKILL.md')
  if (fs.existsSync(file)) die(`${file} already exists`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: What this skill does. Use when <trigger condition>.\n---\n\n# ${name}\n\nInstructions here.\n`)
  out(`created ${file}`)
}

// --- env -------------------------------------------------------------------------
// Skill credential expectations: `metadata.requires-env` declares the keys a
// skill needs; the machine has ONE source of truth (~/.local/state/skills/.env)
// managed via the web admin. Values never reach stdout — only key presence.

function envSource(flags) {
  return flags.source ? path.resolve(expand(flags.source)) : ENV_FILE
}

// KEY= lines of an env file → Set of keys (values stay in the file; unreadable
// or absent → null so callers can distinguish "no source" from "empty source").
function envFileKeys(src) {
  try {
    const keys = new Set()
    for (const line of fs.readFileSync(src, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^export\s+([A-Za-z_][A-Za-z0-9_]*)=/) || line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/)
      if (m) keys.add(m[1])
    }
    return keys
  } catch { return null }
}

const envHasKey = (k, fileKeys) => Boolean(process.env[k]) || Boolean(fileKeys && fileKeys.has(k))

function cmdEnv(flags, pos) {
  const src = envSource(flags)
  const fileKeys = envFileKeys(src)
  if (flags.check) {
    if (pos.length) die(`unexpected argument(s): ${pos.join(', ')} (--check audits every skill)`)
    const rows = installedSkills().filter(s => s.requiresEnv)
    if (!rows.length) { out('requires-env 선언 스킬 없음'); return }
    out(`source: ${fileKeys ? src : `${src} (없음 — 프로세스 env만 검사)`}`)
    let missing = 0
    for (const s of rows) {
      const miss = s.requiresEnv.filter(k => !envHasKey(k, fileKeys))
      missing += miss.length
      out(`  ${miss.length ? '✗' : '✓'} ${s.name}  ${s.requiresEnv.join(', ')}${miss.length ? ` — 누락: ${miss.join(', ')}` : ''}`)
    }
    if (missing) die(`${missing} key(s) missing — 채우려면: kskills web (env 패널) 또는 직접 ${src} 편집`, 1)
    return
  }
  const q = pos[0]
  if (!q) die('env: give a skill name (kskills env <skill-name>), or --check for the full audit')
  if (pos.length > 1) die(`unexpected argument(s): ${pos.slice(1).join(', ')}`)
  const s = installedSkills().find(x => x.name === q || x.base === q)
  if (!s) die(`skill not installed: ${q}`)
  if (!s.requiresEnv) { out(`${s.name}: requires-env 선언 없음`); return }
  if (flags.load) {
    const lines = []
    if (fileKeys) lines.push(`set -a; . "${src}"; set +a`)
    for (const k of s.requiresEnv)
      lines.push(`[ -n "\${${k}:-}" ] || { echo 'kskills: ${k} 누락 (${fileKeys ? src : '프로세스 env'})' >&2; exit 1; }`)
    out(lines.join('\n'))
    return
  }
  out(`${s.name} requires-env: ${s.requiresEnv.join(', ')}`)
  out(`source: ${fileKeys ? src : `${src} 없음 — 프로세스 env만 검사`}`)
  for (const k of s.requiresEnv) out(`  ${envHasKey(k, fileKeys) ? '✓' : '✗'} ${k}`)
}

// --- web-ui ------------------------------------------------------------------------
// `kskills` with no args (interactive TTY) boots the kskills-app web admin in
// the foreground: Ctrl-C stops it. Non-TTY contexts (CI, pipes) get help.
async function cmdWebUi(flags, pos) {
  if (pos.length) die(`unexpected argument(s): ${pos.join(', ')}`)
  if (flags.skill.length || flags.agent.length || flags.list || flags.copy || flags.all || flags.broken) die('web-ui: install/remove options do not apply here')
  // 번들 app/ → KSKILLS_APP → legacy 개발 체크아웃. 발행본은 자체 수반(app/)으로
  // 어디서나 뜬다; env 는 개발 오버라이드, legacy 는 kskills-app 사설 리포 폴백.
  const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app')
  // || 체인 — 빈 문자열 env(프로파일의 빈 export)은 미설정 취급해 번들을 우회하지 않게.
  // 개발 체크아웃 폴백은 폐지(개인 경로 내장 금지) — 개발 앱은 KSKILLS_APP env 로 지정.
  const appDir = process.env.KSKILLS_APP || (fs.existsSync(path.join(bundled, 'server.mjs')) ? bundled : '')
  if (!appDir || !fs.existsSync(path.join(appDir, 'server.mjs'))) {
    out(`kskills-app 미설치 — 웹 어드민은 별도 앱이 필요하다 (KSKILLS_APP 경로 지정 또는 설치). looked: ${appDir}`)
    out(HELP)
    return { command: 'web-ui', fallback: 'help' }
  }
  out(`kskills-app 기동 (${appDir}) — 종료는 Ctrl-C`)
  const { spawnSync } = await import('node:child_process')
  const r = spawnSync('node', ['server.mjs'], { cwd: appDir, stdio: 'inherit' })
  return { command: 'web-ui', exit: r.status ?? 1 }
}

// --- catalog ----------------------------------------------------------------------
// Source-scoped index emission (docs/plans/catalog-ecosystem.md): the source
// repo is the single source of truth; the catalog is a derived signpost.
// Consumption (lookup, alias add) is deliberately out of scope until demand.
async function cmdCatalog(flags, pos) {
  if (!flags.emit) die('catalog: --emit required — emits a catalog.json fragment for one source')
  if (pos.length !== 1) die(`catalog: exactly one source required (got ${pos.length})`)
  if (flags.skill.length || flags.agent.length || flags.list || flags.copy) die('catalog: -s/-a/-l/--copy do not apply here')
  const srcSpec = pos[0]
  const src = await resolveSource(srcSpec, { quiet: flags.emit })
  // Read-only index. Cached source → scan the cache (zero network). Uncached
  // git source → throwaway shallow clone under os.tmpdir(): browsing must not
  // populate the install cache (update would start pulling a source you never
  // installed). The real acquisition happens at add-time, from the origin.
  let root, ephemeral = null
  const isGit = src.kind === 'github' || src.kind === 'git'
  if (isGit && !fs.existsSync(path.join(REPOS_DIR, src.id, '.git'))) {
    ephemeral = fs.mkdtempSync(path.join(os.tmpdir(), 'kskills-catalog-'))
    flags.emit ? process.stderr.write(`→ ${src.label} — 임시 shallow 클론으로 색인 (설치 시점에 origin에서 획득)\n`) : out(`→ ${src.label} — 임시 shallow 클론으로 색인 (설치 시점에 origin에서 획득)`)
    root = obtainGit(src, { dest: ephemeral, depth: 1, quiet: flags.emit })
  } else {
    ;({ root } = await obtain(src, { refresh: false, quiet: flags.emit }))
  }
  const items = discoverSkills(root).map(skillInfo)
    .filter(s => !s.internal) // internal skills stay hidden unless explicitly -s'd at install time
    .map(s => ({
      name: s.base, // normalized install unit (dirname-derived, spec-valid)
      address: s.address || '', // v1 qualified identity, if the source carries one
      family: s.address ? s.address.split(':')[0] : '',
      description: s.desc,
      source: srcSpec, // verbatim source spec (git ref / tree subpath preserved)
    }))
  if (ephemeral) fs.rmSync(ephemeral, { recursive: true, force: true })
  out(JSON.stringify(items, null, 2))
  return { emitted: items.length, items }
}
// --- main ----------------------------------------------------------------------


const HELP = `kskills ${VERSION} — personal agent-skills installer (skills CLI parity)

Usage:
  kskills add [source...]     install skills from one or more sources${DEFAULT_SOURCE ? ` (default source: ${DEFAULT_SOURCE}, scope: global)` : ' — 소스는 필수 · 카탈로그는 registry add 로 등록'}
  kskills registry [name]     레지스트리 항목 목록 (미지정 시 default · ~/.kskills/registries.json 으로 등록 · --refresh 갱신)
  kskills registry add|remove|default <이름> [url]  등록·제거·기본값 (~/.kskills/registries.json)
  소스 문법 (add/update/use 공통): <skill>[@<registry>] · family:slug · bare 이름(카탈로그) · URL · owner/repo · 경로
  kskills list                list installed skills (global + project) (--emit JSON)
  kskills harnesses           list harnesses detected on this machine (--emit JSON)
  kskills remove [names|src]   remove skills by name/address, or every skill of a source (owner/repo, URL, ./dir)
                             -a <agent> 는 해당 하네스 링크만 제거(farm 원본 유지)
  kskills env [skill]        스킬 env 기대·해소 — 키 조회 / --load 셸 프리앰블 / --check 감사 (값은 미출력)
                            소스 기본 ~/.local/state/skills/.env (--source <path> 로 지정)
  kskills update [source]     farm 원본 갱신(스펙 재정규화) + 파손 링크 재결성 + 고아 링크 청소
                             구 원장(dir 스키마) 감지 시 자동 마이그레이션 (--no-migrate 회피)
  kskills upgrade         CLI 자신 갱신 — npx:불필요 안내 · checkout:git pull 안내 · npm-global:즉시 설치
  kskills update --check      지금 즉시 전체 소스 원격 체크 — 드리프트 목록 출력, 있으면 exit 1
  kskills use <source>        print (or pipe to an agent) a skill prompt without installing
  kskills find [query]        search installed + cached skills by name/description
  kskills catalog --emit <src>  emit a catalog.json fragment for one source (name/address/family/description/source)
  kskills init [name]         scaffold a SKILL.md in ./(name)/
  kskills web-ui              웹 어드민 기동 (kskills-app — foreground, 종료는 Ctrl-C)
  kskills                     인자 없이 실행 시 웹 어드민 기동 (비-TTY는 도움말)

Sources:
  owner/repo                  GitHub shorthand (https → gh → ssh fallback)
  https://github.com/o/r/tree/<ref>/<path>   one skill subtree of a repo
  https://… | git@… | file:// git URL
  host or https://host/       well-known discovery (/.well-known/agent-skills/)
  https://… (archive|SKILL.md) direct download (tar/tgz/zip; installs as 원본)
  ./path                      local directory (farm 원본이 곧 소스 live 심볼릭)
Options:
  -a, --agent <id|*>          target agent (repeatable; '*' = all ${Object.keys(AGENT_TABLE).length} agents)
                             default: agents + 시장 점유율 상위 하네스 중 감지분 (claude-code, codex,
                             github-copilot, gemini-cli, cursor, opencode, amp 순 + pi). 감지 = PATH
                             binary 또는 desktop app 번들 (cursor: Cursor.app). omp 는 farm projection
                             으로 상시 커버. KSKILLS_DEFAULT_AGENTS 로 고정 (빈 값 = agents farm 만)
                             note: 'agents' is a kskills-only alias for the shared ~/.agents/skills dir
                             installs(0.3.0): 스킬당 farm(~/.agents/skills) 에 정규화 원본 1개
                             (name=dirname, v1 주소는 frontmatter address 필드로 보존),
                             선택 하네스 디렉터리에는 farm → symlink. ./path 로컬 소스만
                             farm 원본이 곧 소스 live 심볼릭(저작 뷰)
  -s, --skill <name>          select skills by name (repeatable)
  -g, --global | -p, --project  scope (default: global — upstream differs)
  -l, --list                  list skills in source without installing
  --all | --broken            (remove) remove everything / only dangling symlinks
  --no-dl-size-limit          다운로드 크기 상한 해제 (기본 100MB).
                              SKILLS_NO_DL_SIZE_LIMIT=1 동등 · 개별 값은 SKILLS_*_MAX_*
  --no-ex-size-limit          해제(디스크) 크기 상한 해제 (기본 1GB). 파일 수 상한
                              (10000)은 inode 폭주 방지로 남긴다.
                              SKILLS_NO_EX_SIZE_LIMIT=1 동등 · 개별 값은 SKILLS_*_MAX_*
  --no-migrate                (update) 구 원장 자동 마이그레이션 회피 — 발견 시 이번 실행 중단
  -h, --help / -v, --version
Projections (add/remove/update 시 자동 재생성):
  ~/.omp/agent/commands/<base>.md 각 스킬 → 커맨드 (frontmatter name=주소, marker 관리)
  ~/.omp/agent/agents/<plug>.md 주소 접두사별 family 라우터 에이전트
  생성물은 '# kskills:generated' 마커로 식별; foreign 파일(무마커 실파일)은 건드리지 않음
Cache:   ${REPOS_DIR}   Ledger: ${LOCK_FILE} (스킬당 1행 — 원본/링크 원장)
Env:     KSKILLS_HOME, KSKILLS_SOURCE, GITHUB_TOKEN/GH_TOKEN, GIT_SSH_COMMAND,
         SKILLS_DOWNLOAD_MAX_BYTES, SKILLS_EXTRACT_MAX_BYTES, SKILLS_EXTRACT_MAX_FILES,
         SKILLS_NO_DL_SIZE_LIMIT (1 이면 다운로드 상한 해제 · --no-dl-size-limit 동등),
         SKILLS_NO_EX_SIZE_LIMIT (1 이면 해제 상한 해제 · --no-ex-size-limit 동등),
         KSKILLS_STATE_DIR (자동갱신 catalog 경로),
         KSKILLS_AUTO_UPDATE=0 (자동갱신 마스터 중단), KSKILLS_NO_BACKGROUND=1 (동일·레거시),
         KSKILLS_SWEEP_MAX_AGE_H (스윕 상한, 기본 12 = 하루 최대 2회),
         KSKILLS_SYNC_BACKSTOP_H (미동기 백스톱, 기본 168), KSKILLS_SYNC_TRIGGER (동기 트리거 관측수, 기본 2)`

function saveRegistriesFile(file) {
  fs.mkdirSync(path.dirname(REGISTRIES_FILE), { recursive: true })
  const tmp = `${REGISTRIES_FILE}.${process.pid}.tmp` // 제자리 쓰기 금지 — 크래시 시 잘린 파일이 다음 조작을 오염시킨다
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n')
  fs.renameSync(tmp, REGISTRIES_FILE)
}
function cmdRegistry(flags, pos) {
  const sub = pos[0]
  if (sub === 'add' || sub === 'remove' || sub === 'default') {
    // --emit 은 조회 전용 — 변경 서브커맨드와 조합되면 조용한 무시로 스크립트가
    // 사람용 문장을 파싱하게 된다. 진입부에서 즉시 실패시킨다.
    if (flags.emit) die('registry add/remove/default: --emit 미지원 — 조회(kskills registry [name] --emit) 전용이다')
    // 부재만 신규 취급 — 파송·이형(shape) 은 즉시 실패 (무음 폐기·거짓 성공 방지)
    let file = {}
    try { file = JSON.parse(fs.readFileSync(REGISTRIES_FILE, 'utf8')) }
    catch (e) { if (e.code !== 'ENOENT') die(`registries.json 파싱 실패: ${e.message} (${REGISTRIES_FILE})`) }
    if (!file || typeof file !== 'object' || Array.isArray(file)) die(`registries.json 형식 오류: 객체여야 한다 (${REGISTRIES_FILE})`)
    file.registries ??= {}
    if (typeof file.registries !== 'object' || Array.isArray(file.registries)) die(`registries.json 형식 오류: registries 는 객체여야 한다 (${REGISTRIES_FILE})`)
    if (sub === 'add') {
      const [name, url] = [pos[1], pos[2]]
      if (!name || !url) die('use: kskills registry add <이름> <git URL|경로>')
      // 점 미허용(경로 이탈 '.','..' 원천 차단)·서브커맨드 예약어 제외(조회 교착 방지)
      if (!/^[A-Za-z0-9_-]+$/.test(name) || ['add', 'remove', 'default'].includes(name)) die(`레지스트리 이름은 [A-Za-z0-9_-] (add/remove/default 제외) — 받은: '${name}'`)
      // 내장 카탈로그 부재 — 사용자 파일이 유일 출처, 충돌 경고 불필요
      file.registries[name] = url
      saveRegistriesFile(file)
      out(`등록 ✓ ${name} → ${url} (${REGISTRIES_FILE})`)
    } else if (sub === 'remove') {
      const name = pos[1]
      if (!name) die('use: kskills registry remove <이름>')
      if (!file.registries[name]) {
        die(`등록되지 않은 레지스트리: ${name} — 등록됨: ${Object.keys(file.registries).join(', ')}`)
      }
      delete file.registries[name]
      if (file.default === name) delete file.default
      saveRegistriesFile(file)
      out(`제거 ✓ ${name}`)
    } else {
      const name = pos[1]
      if (!name) die('use: kskills registry default <이름>')
      if (!registriesConfig().registries[name]) die(`등록되지 않은 레지스트리: ${name} — 등록됨: ${Object.keys(registriesConfig().registries).join(', ')}`)
      file.default = name
      saveRegistriesFile(file)
      out(`default ✓ ${name}`)
    }
    return { command: 'registry', registry: sub }
  }
  const cfg = registriesConfig()
  // --emit: 구조화된 레지스트리 뷰 (web-ui·스크립트 소비). 이름 없으면 목록만,
  // 이름이 있으면 항목까지 — repo 필드는 url 에서 유도한 그룹 키다.
  const regs = Object.entries(cfg.registries).map(([n, url]) => ({ name: n, url, default: n === cfg.default }))
  if (flags.emit) {
    const name = pos[0]
    if (!name) { out(JSON.stringify({ registries: regs }, null, 2)); return { registries: regs } }
    const reg = registryLoad(name, { refresh: flags.refresh, quiet: true })
    const entries = reg.entries.map((e) => ({
      name: e.name, ref: e.source.ref, description: e.description, url: e.source.url,
      // ?# 스트리핑은 http(s) URL 에만 — file://·로컬 경로의 # 는 파일명의 일부다.
      // tree URL 은 /tree/ 앞 리포 세그먼트가 그룹 키다(하위경로 꼬리가 아니다, 6차 리뷰).
      repo: ((() => { let u = e.source.url
        if (/^https?:\/\//.test(u)) { u = u.split(/[?#]/)[0].replace(/\/tree\/[^/]+\/?.*$/, '') }
        return (u.match(/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/) || [])[1] ?? u })()),
    }))
    const payload = { registries: regs, registry: name, description: reg.description ?? '', entries }
    out(JSON.stringify(payload, null, 2))
    return payload
  }
  const names = Object.keys(cfg.registries)
  if (!names.length) {
    out('등록된 레지스트리가 없다 — "kskills registry add <이름> <git URL|경로>" 로 등록하라:')
    out('  {"default": "<이름>", "registries": {"<이름>": "<git URL 또는 경로>"}}')
    return { command: 'registry', registry: null }
  }
  const name = pos[0] ?? cfg.default
  const reg = registryLoad(name, { refresh: flags.refresh })
  out(`${name} — ${reg.description ?? ''} (${reg.entries.length}개 항목${name !== cfg.default ? ` · default: ${cfg.default}` : ''})`)
  for (const e of reg.entries) out(`  ${e.name.padEnd(22)} ${String(e.source.ref).padEnd(8)} ${e.description}`)
  return { command: 'registry', registry: name }
}

async function dispatch(flags, pos) {
  // 메인 진입 훅 — hidden 백그라운드 서브커맨드와 라이브러리 경로(runCommand)는 제외
  const cliPath = isCli && pos[0] !== '__bg-catalog' && pos[0] !== '__bg-sync'
  if (cliPath) maybeAutoUpdate()
  try {
    return await dispatchInner(flags, pos)
  } finally {
    // 출구 훅 — 명령 종료 시점에 탐색(스윕)이 이미 끝나 있으면 그때 동기를 띄운다.
    // 대기하지 않는다(끝나 있을 때만). 입구에서 이미 sync 를 띄웠거나 명령이
    // 실패해도 조용히 스킵 — 전경 종료를 지연시키는 일은 없다.
    if (cliPath) maybeSyncOnExit()
  }
}

function maybeSyncOnExit() {
  try {
    if (entrySpawnedSync) return // 입구에서 이미 띄움 — 출구 재판정은 같은 catalog 로 이중이다
    if (autoUpdateOff()) return
    const cat = readCatalog()
    if (catalogNeedsSync(cat)) bgSpawn('__bg-sync')
  } catch { /* 조용히 — 전경 오염 금지 */ }
}

async function dispatchInner(flags, pos) {
  if (flags.version) { out(VERSION); return { command: 'version', version: VERSION } }
  if (flags.help) { out(HELP); return { command: 'help' } }
  const cmd = pos.shift() ?? (process.stdout.isTTY ? 'web-ui' : 'help')
  switch (cmd) {
    case 'add': return { command: 'add', ...((await cmdAdd(flags, pos)) ?? {}) }
    case 'list': case 'ls': return { command: 'list', ...(cmdList(flags, pos) ?? {}) }
    case 'harnesses': return { command: 'harnesses', ...(cmdHarnesses(flags) ?? {}) }
    case 'remove': case 'rm': return { command: 'remove', ...(cmdRemove(flags, pos) ?? {}) }
    case 'update': return { command: 'update', ...(await cmdUpdate(flags, pos) ?? {}) }
    case 'registry': return { command: 'registry', ...(cmdRegistry(flags, pos) ?? {}) }
    case 'find': return { command: 'find', ...(await cmdFind(flags, pos) ?? {}) }
    case 'catalog': return { command: 'catalog', ...((await cmdCatalog(flags, pos)) ?? {}) }
    case '__bg-catalog': return await bgCatalogCommand()
    case '__bg-sync': return await bgSyncCommand()
    case 'env': return { command: 'env', ...(cmdEnv(flags, pos) ?? {}) }
    case 'init': return { command: 'init', ...(cmdInit(pos) ?? {}) }
    case 'web-ui': return await cmdWebUi(flags, pos)
    case 'use': return { command: 'use', ...((await cmdUse(flags, pos)) ?? {}) }
    case 'upgrade': return { command: 'upgrade', ...(cmdUpgrade() ?? {}) }
    case 'help': out(HELP); return { command: 'help' }
    default:
      // preserve original CLI byte-for-byte: bare stderr message, no "error:" prefix
      if (!logContext.getStore()) {
        process.stderr.write(`unknown command: ${cmd}\n\n${HELP}\n`)
        process.exit(1)
      }
      throw new KskillsError(`unknown command: ${cmd}`)
  }
}

// --- library interface (kskills-app) ---------------------------------------------
// Run any command against an isolated output sink: no terminal writes, no
// process.exit — errors surface as { ok: false, error } instead.
// KSKILLS_HOME/HOME are read at import time — set them BEFORE importing.
export async function runCommand(command, argv = [], { onEvent } = {}) {
  const { flags, pos } = parseArgs([command, ...argv])
  const events = []
  try {
    const result = await logContext.run({ events, onEvent }, () => dispatch(flags, pos))
    return { ok: true, events, result }
  } catch (e) {
    if (e instanceof KskillsError) return { ok: false, events, error: e.message, code: e.code }
    throw e
  }
}

export { readLock, HELP, VERSION, AGENT_TABLE, readCatalog, writeCatalog, catalogNeedsSweep, catalogNeedsSync, applySweepResult, CATALOG_FILE }

// realpath both sides: argv[1] may be a /tmp symlink path while import.meta.url
// is resolved (/private/tmp on macOS) — a mismatch would silently skip the CLI
const argv1 = process.argv[1] && fs.existsSync(process.argv[1])
  ? (() => { try { return fs.realpathSync.native(process.argv[1]) } catch { return process.argv[1] } })()
  : (process.argv[1] || '')
const isCli = import.meta.url === pathToFileURL(argv1).href
if (isCli) {
  const { flags, pos } = parseArgs(process.argv.slice(2))
  dispatch(flags, pos).catch((e) => die(String(e && e.message || e)))
}
