export function validOrigin(origin) {
  return origin?.startsWith('https://') && new URL(origin).origin === origin
}

const botPrefix = 'xoxb-'

export function notificationProvider({ PILOT_NOTIFICATION_PROVIDER: provider = 'slack' }) {
  if (provider !== 'slack' && provider !== 'preview') throw Error('Unknown notification provider')
  return provider
}

export function validWorkspace(env, strictToken = false) {
  if (!/^T[A-Z0-9]+$/.test(env.SLACK_TEAM_ID) || !env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET)
    return false
  if (notificationProvider(env) === 'preview') return true
  return /^[CG][A-Z0-9]+$/.test(env.SLACK_CHANNEL_ID) && env.SLACK_BOT_TOKEN?.startsWith(botPrefix) &&
    (!strictToken || /^\S+$/.test(env.SLACK_BOT_TOKEN.slice(botPrefix.length)))
}

export function validMember(id) {
  return /^[UW][A-Z0-9]+$/.test(id)
}

export function validOperator(env) {
  return validMember(env.SLACK_OPERATOR_ID) && env.SLACK_OPERATOR_ID !== env.SLACK_REVIEWER_ID
}
