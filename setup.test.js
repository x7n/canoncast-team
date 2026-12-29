import { execFileSync } from 'node:child_process'
import { parseEnv } from 'node:util'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkTrackedFiles, main, supported } from './setup.js'

test('Node engine ranges', () => {
  for (const version of ['20.18', '22.16', '23.9']) assert.equal(supported(version), false)
  for (const version of ['22.17', '24.0', '25.1']) assert.equal(supported(version), true)
})

test('disposable setup, local probes and authorized mock read', async t => {
  const home = mkdtempSync(join(tmpdir(), 'alpha-'))
  const root = join(home, '.canoncast-team')
  const file = join(root, 'config.env')
  const data = join(root, 'data')
  const path = process.env.PATH
  t.after(() => {
    process.env.PATH = path
    rmSync(home, { recursive: true, force: true })
  })
  const lines = []
  for (const method of ['log', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')))
  await assert.rejects(main('preflight', home))
  assert.deepEqual(readdirSync(home), [])
  assert.ok(await main('setup', home))
  for (const dir of [root, data]) assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const config = parseEnv(readFileSync(file, 'utf8'))
  assert.ok(Object.values(config).every(value => value === ''))
  process.env.PATH = home
  assert.equal(await main('preflight', home), false)
  const core = join(home, 'core')
  for (const name of ['dist/src', 'fixtures']) mkdirSync(join(core, name), { recursive: true })
  for (const name of ['dist/src/decision.js', 'fixtures/waiting-run.json']) writeFileSync(join(core, name), 'mock')
  const mock = (name, body) => writeFileSync(join(home, name), '#!/bin/sh\n' + body, { mode: 0o700 })
  const git = revision => mock('git', `[ -f fixtures/waiting-run.json ] || exit 1
case "$*" in
  'rev-parse HEAD') echo ${revision};;
  'rev-parse --show-prefix'|diff*) exit 0;;
  *) exit 1;;
esac`)
  git('7006df2f3492a05000ce001edde40b1e284558fa')
  const help = `Options:
  -c, --config <key=value>
      --disable <FEATURE>
  -s, --sandbox <MODE>
          [possible values: read-only, workspace-write, danger-full-access]
      --json
      --ephemeral
      --ignore-user-config
      --skip-git-repo-check
      --no-subagents`
  const codex = output => mock('codex', `[ "$*" = 'exec --help' ] || exit 1
echo '${output}'`)
  codex(help)
  const url = 'https://github.com/example/private-marker/issues/1'
  const settings = { CORE_DIR: core, PILOT_ORIGIN: 'https://example.test', PILOT_ISSUE_URL: url,
    SLACK_TEAM_ID: 'T1', SLACK_CHANNEL_ID: 'C2', SLACK_OPERATOR_ID: 'U1', SLACK_REVIEWER_ID: 'U2',
    SLACK_CLIENT_ID: '123', SLACK_CLIENT_SECRET: 'private-marker # secret', SLACK_BOT_TOKEN: 'xoxb-private-marker' }
  assert.deepEqual(Object.keys(config).sort(), Object.keys(settings).sort())
  const save = (overrides = {}) => writeFileSync(file, Object.entries({ ...settings, ...overrides })
    .map(([key, value]) => `${key}="${value}"`).join('\n'))
  save()
  writeFileSync(join(data, 'state'), 'unchanged')
  assert.ok(await main('setup', home))
  const loaded = execFileSync(process.execPath, [`--env-file=${file}`, '-p', 'JSON.stringify(process.env)'],
    { env: {}, encoding: 'utf8' })
  for (const [key, value] of Object.entries(settings)) assert.equal(JSON.parse(loaded)[key], value)
  let reads = 0
  const read = async html_url => {
    reads++
    return { html_url, number: 1, title: 'private-marker', body: 'example', updated_at: '2026-01-01T00:00:00Z' }
  }
  assert.ok(await main('preflight', home, read))
  assert.equal(reads, 0)
  await assert.rejects(main('start', home, read), /Unsupported setup action/)
  assert.equal(reads, 0)
  assert.deepEqual(readdirSync(data), ['state'])
  assert.equal(readFileSync(join(data, 'state'), 'utf8'), 'unchanged')
  assert.ok(await main('github', home, read))
  assert.equal(reads, 1)
  const local = { PILOT_ISSUE_PROVIDER: 'fixture', PILOT_ISSUE_URL: 'fixture://sample/widgets/issues/42' }
  save(local)
  assert.ok(await main('preflight', home, read))
  assert.equal(await main('github', home, read), false)
  for (const bad of [{ PILOT_ISSUE_PROVIDER: 'fixture' }, { PILOT_ISSUE_PROVIDER: './module.js' },
    { PILOT_ISSUE_PROVIDER: '' }, { ...local, PILOT_ISSUE_URL: local.PILOT_ISSUE_URL + '?other' }]) {
    save(bad)
    assert.equal(await main('github', home, read), false)
    assert.equal(await main('preflight', home, read), false)
  }
  assert.equal(reads, 1)
  save()
  assert.equal(await main('github', home, () => { throw Error('private-marker') }), false)
  for (const [key, value] of Object.entries({ SLACK_OPERATOR_ID: 'U2', PILOT_ORIGIN: 'http://example.test',
    SLACK_TEAM_ID: 'U1', PILOT_ISSUE_URL: 'https://evil.example' })) {
    save({ [key]: value })
    assert.equal(await main('github', home, read), false)
  }
  assert.equal(reads, 4)
  save()
  for (const incompatible of [
    help.replace('-c, ', ''),
    help.replace('--json', '--json-output'),
    help.replace('--disable', '--disable-feature'),
    help.replace('read-only', 'read-only-extra'),
    help.replace('read-only, ', '') + '\n  --other [possible values: read-only]',
  ]) {
    codex(incompatible)
    assert.equal(await main('preflight', home), false)
  }
  codex(help.replace('-c, --config', '-c'))
  assert.ok(await main('preflight', home))
  for (const token of ['xoxb-', 'xoxb-two words']) {
    save({ SLACK_BOT_TOKEN: token })
    assert.equal(await main('preflight', home), false)
  }
  const nested = join(home, 'other', 'nested')
  mkdirSync(nested, { recursive: true })
  symlinkSync(nested, join(home, 'link'))
  save({ CORE_DIR: `${home}/link/../core` })
  assert.ok(await main('preflight', home))
  save()
  assert.ok(await main('preflight', home))
  git('wrong-revision')
  assert.equal(await main('preflight', home), false)
  assert.deepEqual(readdirSync(data), ['state'])
  assert.equal(readFileSync(join(data, 'state'), 'utf8'), 'unchanged')
  for (const dir of [root, data]) {
    chmodSync(dir, 0o755)
    await assert.rejects(main('setup', home))
    chmodSync(dir, 0o700)
  }
  chmodSync(file, 0o644)
  await assert.rejects(main('setup', home))
  await assert.rejects(main('preflight', home))
  rmSync(file)
  symlinkSync(join(data, 'state'), file)
  await assert.rejects(main('setup', home))
  await assert.rejects(main('preflight', home))
  assert.ok(!lines.join('\n').includes('private-marker'))
})

test('core checkout requires both a clean index and a clean working tree', t => {
  const dir = mkdtempSync(join(tmpdir(), 'core-index-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, {
    cwd: dir, env: { HOME: dir, PATH: process.env.PATH }, encoding: 'utf8',
  })
  git('init', '-q')
  const file = join(dir, 'tracked')
  writeFileSync(file, 'original')
  git('add', 'tracked')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial')
  assert.doesNotThrow(() => checkTrackedFiles(dir))

  writeFileSync(file, 'edit')
  assert.throws(() => checkTrackedFiles(dir))
  git('add', 'tracked')
  assert.throws(() => checkTrackedFiles(dir))

  // The working copy cancels the staged edit in a combined diff against HEAD.
  git('restore', '--source=HEAD', '--worktree', 'tracked')
  assert.equal(git('diff', '--name-only', 'HEAD'), '')
  assert.equal(git('diff', '--cached', '--name-only'), 'tracked\n')
  assert.throws(() => checkTrackedFiles(dir))
  git('restore', '--staged', 'tracked')
  assert.doesNotThrow(() => checkTrackedFiles(dir))
})

test('GitHub intake keeps gh authentication and excludes pilot credentials', t => {
  const bin = mkdtempSync(join(tmpdir(), 'mock-gh-'))
  t.after(() => rmSync(bin, { recursive: true, force: true }))
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
    [ "$*" = "auth token --hostname github.com" ] || exit 1
    [ -z "$PILOT_PROPOSAL_API_KEY$SLACK_BOT_TOKEN$SLACK_CLIENT_SECRET" ] || exit 1
    echo "$GH_TOKEN"
  `, { mode: 0o700 })
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { githubRead } from './github-issue.js'
    import assert from 'node:assert/strict'
    globalThis.fetch = async (url, { headers }) => {
      assert.equal(headers.Authorization, 'Bearer mock-token')
      return Response.json({ number: 1 })
    }
    assert.deepEqual(await githubRead('https://github.com/example/private/issues/1'), { number: 1 })
    assert.equal(process.env.PILOT_PROPOSAL_API_KEY, 'private')
  `], { env: { PATH: bin, GH_TOKEN: 'mock-token', PILOT_PROPOSAL_API_KEY: 'private',
    SLACK_BOT_TOKEN: 'private', SLACK_CLIENT_SECRET: 'private' } })
})
