import { validMember, validOperator, validOrigin, validWorkspace } from './pilot-config.js'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as util from 'node:util'
import { issueIntake } from './issue-intake.js'

const pin = '7006df2f3492a05000ce001edde40b1e284558fa'
const keys = [
  'CORE_DIR', 'PILOT_ISSUE_URL', 'PILOT_ORIGIN',
  'SLACK_TEAM_ID', 'SLACK_CHANNEL_ID', 'SLACK_OPERATOR_ID', 'SLACK_REVIEWER_ID',
  'SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET', 'SLACK_BOT_TOKEN',
]

function privateEntry(path, directory) {
  const s = lstatSync(path)
  if (!(directory ? s.isDirectory() : s.isFile() && s.nlink === 1) ||
      s.uid !== process.getuid() || (s.mode & 0o077)) throw Error()
}

function ensureDirectory(path) {
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  privateEntry(path, true)
}

function prepare(root, file, data) {
  ensureDirectory(root)
  try {
    writeFileSync(file, keys.map(key => key + '=').join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  privateEntry(file, false)
  ensureDirectory(data)
  console.log('Edit ~/.canoncast-team/config.env privately, then run node setup.js preflight.')
}

function command(program, args, cwd) {
  const { HOME, PATH, CODEX_HOME } = process.env
  return execFileSync(program, args, {
    cwd, env: { HOME, PATH, CODEX_HOME, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000, encoding: 'utf8',
  }).trim()
}

export function checkTrackedFiles(core) {
  // --quiet exits nonzero for changes, so command throws on a dirty checkout or Git error.
  const diff = ['diff', '--quiet', '--no-ext-diff', '--no-textconv']
  command('git', [...diff, '--cached', 'HEAD', '--'], core)
  command('git', [...diff, '--'], core)
}

export function supported(version) {
  const [major, minor] = version.split('.').map(Number)
  return major === 22 && minor >= 17 || major >= 24
}

export async function main(action, home = homedir(), read) {
  if (!['setup', 'preflight', 'github'].includes(action)) throw Error('Unsupported setup action')
  const root = join(home, '.canoncast-team')
  const file = join(root, 'config.env')
  const data = join(root, 'data')
  if (!supported(process.versions.node) || !process.getuid) {
    console.error('UNSUPPORTED Use stable Node 22.17+ on 22.x or 24+ on macOS or Linux.')
    return false
  }
  if (action === 'setup') {
    prepare(root, file, data)
    return true
  }
  console.log('OK Node', process.versions.node)
  privateEntry(root, true)
  privateEntry(file, false)
  const config = util.parseEnv(readFileSync(file, 'utf8'))
  for (const key of keys) {
    if (config[key]?.trim() !== config[key]) config[key] = ''
  }
  let passed = true
  function check(label, fix, test) {
    try {
      if (test()) {
        console.log('OK', label)
        return true
      }
    } catch { /* Never print private input or provider output. */ }
    console.error('FAIL', label, fix)
    passed = false
    return false
  }

  const directory = config.CORE_DIR
  check('Core', 'Set absolute CORE_DIR to a clean checkout at 7006df2 and rebuild it.', () => {
    if (!isAbsolute(directory)) return false
    const core = resolve(directory)
    if (command('git', ['rev-parse', '--show-prefix'], core) ||
        command('git', ['rev-parse', 'HEAD'], core) !== pin) return false
    checkTrackedFiles(core)
    return ['dist/src/decision.js', 'fixtures/waiting-run.json'].every(name => {
      const path = join(core, name)
      accessSync(path, constants.R_OK)
      return lstatSync(path).isFile() && lstatSync(path).size > 0
    })
  })
  console.log('SKIP Build provenance. Rebuild from trusted source.')
  check('Storage', 'Check ownership, mode 700 and write access on the data directory.', () => {
    privateEntry(data, true)
    accessSync(data, constants.R_OK | constants.W_OK | constants.X_OK)
    return true
  })
  check('HTTPS', 'Set PILOT_ORIGIN to a canonical https://host without a trailing slash.', () =>
    validOrigin(config.PILOT_ORIGIN))
  check('Slack workspace', 'Check notification provider, Slack sign-in and, for Slack delivery, channel and bot token.', () =>
    validWorkspace(config, true))
  check('Slack roles', 'Use distinct operator and reviewer member IDs.', () =>
    validOperator(config) && validMember(config.SLACK_REVIEWER_ID))
  console.log('SKIP TLS, private routing, Slack credentials and membership. Verify manually.')
  check('Codex flags', 'Install a compatible Codex CLI with the required exec flags (see README).', () => {
    const help = command('codex', ['exec', '--help'], root)
    const options = new Map()
    for (const block of help.split(/\n(?=[ \t]*-)/)) {
      const names = block.trimStart().match(/^(-[\w-]+(?:,[ \t]*-[\w-]+)*)(?=\s|$)/)
      if (names) for (const name of names[1].split(/,\s*/)) options.set(name, block)
    }
    const values = options.get('--sandbox')?.match(/\[possible values:\s*([^\]]+)\]/)?.[1]
    return values?.split(',').some(value => value.trim() === 'read-only') &&
      ['--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
        '--no-subagents', '--disable', '-c'].every(flag => options.has(flag))
  })
  console.log('SKIP Codex login, feature support and execution. Confirm login and budget manually.')
  let source
  const valid = check('Issue source', 'Check PILOT_ISSUE_PROVIDER and PILOT_ISSUE_URL in ALPHA.md.', () =>
    (source = issueIntake(config, read)))
  if (valid && config.PILOT_ISSUE_PROVIDER === 'fixture') {
    check('Local fixture', 'Use preflight for fixtures.', () => action === 'preflight')
  } else if (valid && action === 'github') {
    let context
    try { context = await source.read() } catch { /* redacted */ }
    check('GitHub issue read', 'Check gh login, issue access and alpha content limits.', () => context)
  } else {
    console.log('SKIP GitHub authorization. Run node setup.js github with permission.')
  }
  return passed
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!await main(process.argv[2])) process.exitCode = 1
  } catch {
    console.error('Check ~/.canoncast-team setup, config.env, ownership and permissions (700 directories, 600 file). See ALPHA.md.')
    process.exitCode = 1
  }
}
