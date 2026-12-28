import { execFileSync } from 'node:child_process'
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { githubRead } from './layout.js'
import { issueEndpoint, pinTeamIssue } from './team-issue.js'

const pin = '7006df2f3492a05000ce001edde40b1e284558fa'
const template = {
  CORE_DIR: '', PILOT_ISSUE_URL: '', PILOT_ORIGIN: '',
  SLACK_TEAM_ID: '', SLACK_CHANNEL_ID: '', SLACK_OPERATOR_ID: '', SLACK_REVIEWER_ID: '',
  SLACK_CLIENT_ID: '', SLACK_CLIENT_SECRET: '', SLACK_BOT_TOKEN: '',
}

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
    writeFileSync(file, JSON.stringify(template, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  privateEntry(file, false)
  ensureDirectory(data)
  console.log('Edit ~/.canoncast-team/config.json privately, then run npm run preflight.')
}

function command(program, args, cwd) {
  const { HOME, PATH, CODEX_HOME } = process.env
  return execFileSync(program, args, {
    cwd, env: { HOME, PATH, CODEX_HOME, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000, encoding: 'utf8',
  }).trim()
}

export function supported(version) {
  const [major, minor] = version.split('.').map(Number)
  return major === 22 && minor >= 17 || major >= 24
}

export async function main(action, home = homedir(), read = githubRead) {
  if (!['setup', 'preflight', 'github', 'start'].includes(action)) throw Error()
  const root = join(home, '.canoncast-team')
  const file = join(root, 'config.json')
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
  const config = JSON.parse(readFileSync(file, 'utf8'))
  const value = key => typeof config[key] === 'string' && config[key].trim() === config[key] ? config[key] : ''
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

  const core = value('CORE_DIR')
  check('Core', 'Set absolute CORE_DIR to a clean checkout at 7006df2 and rebuild it.', () => {
    if (!isAbsolute(core) || command('git', ['rev-parse', '--show-prefix'], core) ||
        command('git', ['rev-parse', 'HEAD'], core) !== pin ||
        command('git', ['diff', '--no-ext-diff', '--no-textconv', '--name-only', 'HEAD'], core)) return false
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
  check('HTTPS', 'Set PILOT_ORIGIN to a canonical https://host without a trailing slash.', () => {
    const origin = value('PILOT_ORIGIN')
    return origin.startsWith('https://') && new URL(origin).origin === origin
  })
  check('Slack workspace', 'Check team and channel IDs, client ID, client secret and bot token.', () =>
    /^T[A-Z0-9]+$/.test(value('SLACK_TEAM_ID')) && /^[CG][A-Z0-9]+$/.test(value('SLACK_CHANNEL_ID')) &&
    value('SLACK_CLIENT_ID') && value('SLACK_CLIENT_SECRET') && /^xoxb-\S+$/.test(value('SLACK_BOT_TOKEN')))
  check('Slack roles', 'Use distinct operator and reviewer member IDs.', () =>
    ['SLACK_OPERATOR_ID', 'SLACK_REVIEWER_ID'].every(key => /^[UW][A-Z0-9]+$/.test(value(key))) &&
    config.SLACK_OPERATOR_ID !== config.SLACK_REVIEWER_ID)
  console.log('SKIP TLS, private routing, Slack credentials and membership. Verify manually.')
  check('Codex flags', 'Install a compatible Codex CLI with the required exec flags (see README).', () => {
    const help = command('codex', ['exec', '--help'], root)
    return ['--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
      '--no-subagents', '--sandbox', 'read-only', '--disable', '--config'].every(flag => help.includes(flag))
  })
  console.log('SKIP Codex login, feature support and execution. Confirm login and budget manually.')
  const url = value('PILOT_ISSUE_URL')
  const valid = check('GitHub URL', 'Set canonical PILOT_ISSUE_URL as in ALPHA.md.', () => issueEndpoint(url))
  if (valid && action === 'github') {
    let issue
    try { issue = await read(url) } catch { /* redacted */ }
    check('GitHub issue read', 'Check gh login, issue access and alpha content limits.', () => pinTeamIssue(url, issue))
  } else {
    console.log('SKIP GitHub authorization. Run npm run preflight:github with permission.')
  }
  if (passed && action === 'start') {
    process.env.CORE_DIR = core
    const { listen } = await import('./live.js')
    await listen(config, data, 'team-issue')
  }
  return passed
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!await main(process.argv[2])) process.exitCode = 1
  } catch {
    console.error('Check ~/.canoncast-team setup, JSON, ownership and permissions (700 directories, 600 file). See ALPHA.md.')
    process.exitCode = 1
  }
}
