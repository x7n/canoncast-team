import { proposalModel } from './proposal-model.js'
import { catalogURL, catalogPriority, teamDecision } from './team-issue.js'
import { plan } from './delivery.js'
import { reviewerNotification } from './reviewer-notification.js'
import { issueIntake } from './issue-intake.js'
import { notificationProvider, validMember, validOperator, validOrigin, validWorkspace } from './pilot-config.js'
import { dailyInput, dailyActions } from './browser/daily.js'
import { pilotInput } from './restore.js'
import { randomUUID, createHmac, createPublicKey, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { card } from './card.js'
import { join } from 'node:path'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { briefStatus, runLayout, runTeam } from './dispatch.js'
import { DecisionGate, fixture } from './server.js'

const slack = 'https://slack.com'
const lifetime = 600_000

export async function pilot(env, dir, transport = fetch, name, adapters = {}) {
  const priority = name === 'offerbound-17'
  if (priority && env.PILOT_ISSUE_URL !== catalogURL) throw Error('Expected Offerbound #17')
  const teamIssue = priority || name === 'team-issue'
  if (teamIssue !== (env.PILOT_ISSUE_URL !== undefined)) throw Error('Issue URL and selector must match')
  if (!teamIssue && env.PILOT_ISSUE_PROVIDER !== undefined) throw Error('Issue provider requires team-issue')
  const source = teamIssue ? issueIntake(env, adapters.read) : undefined
  const daily = teamIssue || name === 'offerbound-27'
  const provider = notificationProvider(env)
  const model = proposalModel(env)
  if (model && (!daily || adapters.propose !== undefined)) throw Error('Unexpected proposal provider')
  if (!daily && env.PILOT_NOTIFICATION_PROVIDER !== undefined) throw Error('Notifications require Daily Work')
  if (daily && adapters.runner !== undefined &&
      (typeof adapters.runner !== 'function' || adapters.runner === runTeam ||
       (teamIssue && adapters.runner === runLayout))) throw Error('Invalid daily runner')
  const operator = daily ? env.SLACK_OPERATOR_ID : undefined
  if (daily && !validOperator(env))
    throw Error('Distinct Slack operator required')
  const { PILOT_ORIGIN: origin, SLACK_TEAM_ID: team, SLACK_CHANNEL_ID: channel,
    SLACK_REVIEWER_ID: user, SLACK_CLIENT_ID: client_id, SLACK_CLIENT_SECRET: client_secret,
    SLACK_BOT_TOKEN: bot } = env
  if (!validOrigin(origin) || !validWorkspace(env) || !validMember(user))
    throw new Error('Invalid Slack configuration')

  const decision = priority ? catalogPriority : teamIssue ? teamDecision : undefined
  const input = daily ? await dailyInput(dir, adapters.read, source, decision) : pilotInput(name)
  const request = input?.request ?? fixture.request

  async function api(method, token, fields = {}) {
    const response = await transport(slack + '/api/' + method, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      body: new URLSearchParams(fields),
    })
    if (!response.ok) throw new Error('Slack unavailable')
    const data = await response.json()
    if (data.ok !== true) throw new Error('Slack rejected request')
    return data
  }

  async function verifyToken(jwt) {
    const parts = jwt.split('.')
    if (parts.length !== 3) return null
    const [header, payload, signature] = parts
    const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url'))
    if (alg !== 'RS256' || !kid) return null
    const response = await transport(slack + '/openid/connect/keys', {
      redirect: 'error', signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) return null
    const { keys } = await response.json()
    const key = keys.find(k => k.kid === kid && k.kty === 'RSA')
    if (!key || !verify('RSA-SHA256', Buffer.from(header + '.' + payload),
        createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'))) return null
    return JSON.parse(Buffer.from(payload, 'base64url'))
  }

  const identity = (claims, actor) => (actor === user || (daily && actor === operator)) && claims.sub === actor &&
    claims[slack + '/team_id'] === team && claims[slack + '/user_id'] === actor
  const redirect_uri = origin + '/callback'
  const path = '/review/' + (daily ? request.runId : randomUUID()) + '/'
  // Abandoned logins use no server storage. Bind state and nonce to a
  // short-lived browser cookie and this process, then rotate on success.
  const secret = randomUUID()
  const bind = (label, key) => createHmac('sha256', secret).update(label + key).digest('hex')
  const sessions = new Map()
  // Only initialize an empty directory. Pin the Slack mapping across restarts.
  const binding = join(dir, 'pilot.json')
  const notification = candidate => reviewerNotification(provider, {
    previewFile: candidate ? 'candidate-preview.json' : undefined,
    checkWorkspace, notify, channel, user, dir, url: origin + path,
  })
  // Preserve the original Slack binding byte for byte, including on explicit slack.
  const fresh = !readdirSync(dir).length
  const delivery = daily && (fresh || JSON.parse(readFileSync(binding, 'utf8')).delivery !== undefined)
  const config = JSON.stringify({ origin, team, channel, user, operator, client_id, input,
    notification: provider === 'slack' ? undefined : provider, delivery: delivery ? plan.version : undefined })
  if (fresh) writeFileSync(binding, config, { flag: 'wx', mode: 0o600 })
  if (readFileSync(binding, 'utf8') !== config) throw Error('Pilot configuration changed')
  const gate = new DecisionGate(join(dir, 'decision.sqlite'))
  const { runId, reviewer, options, version, decisionId, revision } = request
  let actions
  try {
    gate.pause(request)
    if (daily) actions = dailyActions(dir, input, gate, adapters.runner, delivery, fresh, provider, decision, model ?? adapters.propose)
  } catch (error) {
    gate.close()
    throw error
  }
  const server = createServer(async (req, res) => {
    const page = req.url === path || (daily && req.url === path + 'candidate/')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', page ? 'same-origin' : 'no-referrer')
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    function send(status, body = '', headers = {}) {
      res.writeHead(status, headers)
      res.end(body)
    }
    const deny = () => send(403, 'Access denied')
    function redirect(Location, key) {
      if (key) {
        res.setHeader('Set-Cookie', '__Host-pilot=' + key +
          '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600')
      }
      send(303, '', { Location })
    }
    try {
      if (req.headers.host !== new URL(origin).host) return deny()
      const get = req.method === 'GET'
      if (daily && get && req.url === '/style.css')
        return send(200, readFileSync(new URL('./browser/style.css', import.meta.url)), { 'Content-Type': 'text/css' })
      const key = req.headers.cookie?.match(/(?:^|; *)__Host-pilot=([^;]+)/)?.[1]
      const session = sessions.get(key)
      const pendingLogin = !session && /^\d{13}\.[a-f0-9-]{36}$/.test(key) &&
        Number(key.split('.')[0]) > Date.now()
      if (get && page && !session?.token) {
        const pending = pendingLogin ? key : Date.now() + lifetime + '.' + randomUUID()
        const state = bind('state', pending)
        const nonce = bind('nonce', pending)
        return redirect(slack + '/openid/connect/authorize?' + new URLSearchParams({
          client_id, redirect_uri, response_type: 'code', scope: 'openid', state, nonce, team,
        }), pendingLogin ? undefined : pending)
      }
      if (get && req.url.startsWith('/callback?')) {
        if (!pendingLogin) return deny()
        const query = new URL(req.url, origin).searchParams
        const code = query.get('code')
        if (!code || query.has('error') || query.get('state') !== bind('state', key)) return deny()
        const { access_token: token, id_token } = await api('openid.connect.token', null, {
          code, client_id, client_secret, redirect_uri, grant_type: 'authorization_code',
        })
        const claims = await verifyToken(id_token)
        if (!token || !claims || !identity(claims, claims.sub) || claims.iss !== slack || claims.aud !== client_id ||
            claims.nonce !== bind('nonce', key) || !Number.isFinite(claims.exp) ||
            claims.exp <= Date.now() / 1000) return deny()
        // Another callback may have completed during either Slack request.
        if (sessions.has(key) || Number(key.split('.')[0]) <= Date.now()) return deny()
        const active = randomUUID()
        const expires = Date.now() + lifetime
        sessions.set(key, { expires }) // consumed
        sessions.set(active, { token, expires, actor: claims.sub })
        return redirect(path, active)
      }
      if (!session?.token || session.expires <= Date.now() || !req.url.startsWith(path)) return deny()
      const candidate = daily && req.url.startsWith(path + 'candidate/')
      const route = candidate ? path + 'candidate/' : path
      const index = req.url.slice(route.length)
      if (get ? index : req.method !== 'POST' || req.headers.origin !== origin ||
          (!daily && (!/^(0|[1-9]\d*)$/.test(index) || !options[index]))) return deny()
      if (!identity(await api('openid.connect.userInfo', session.token), session.actor) ||
          session.expires <= Date.now()) return deny()
      const view = gate.view(runId, reviewer)
      if (!view) return deny()
      if (!isDeepStrictEqual(view.request, request)) return send(409)
      if (daily) return await actions.handle({
        operator: session.actor === operator, get, action: index, view, send, redirect, path: route, candidate,
        notification: notification(candidate), active: () => session.expires > Date.now(),
      })
      if (get) return send(200, card(view, view.status === 'resumed' ? briefStatus(dir, view) : undefined, input), { 'Content-Type': 'text/html; charset=utf-8' })
      const result = gate.resolve({ version, runId, decisionId, revision, option: options[index] }, reviewer)
      if (result !== 'resumed') return send(result === 'unauthorized' ? 403 : 409)
      redirect(path)
      notify().catch(() => console.error('Run resumed but Slack update failed'))
    } catch {
      send(503, 'Review unavailable')
    }
  })
  const sweep = setInterval(() => {
    for (const [key, session] of sessions)
      if (session.expires <= Date.now()) sessions.delete(key)
  }, 30000).unref()
  server.once('close', () => {
    clearInterval(sweep)
    sessions.clear()
    if (daily) actions.close()
    gate.close()
  })

  async function checkWorkspace() {
    if ((await api('auth.test', bot)).team_id !== team) throw new Error('Wrong workspace')
  }

  async function notify(status) {
    await api('chat.postMessage', bot, {
      channel, unfurl_links: 'false', unfurl_media: 'false',
      text: !status ? 'Run resumed.' : status + ' <' + origin + path + '|Review in Daily Work>',
    })
  }
  if (daily) return { server, provider, dailyURL: origin + path }
  return { server, async announce() {
    await checkWorkspace()
    await notify(gate.view(runId, reviewer).status === 'waiting' ? 'Decision waiting.' : 'Run resumed.')
  } }
}
