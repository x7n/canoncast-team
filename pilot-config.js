export function validOrigin(origin) {
  return origin?.startsWith('https://') && new URL(origin).origin === origin
}

const botPrefix = 'xoxb-'

export function validWorkspace(env, strictToken = false) {
  return /^T[A-Z0-9]+$/.test(env.SLACK_TEAM_ID) && /^[CG][A-Z0-9]+$/.test(env.SLACK_CHANNEL_ID) &&
    env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_BOT_TOKEN?.startsWith(botPrefix) &&
    (!strictToken || /^\S+$/.test(env.SLACK_BOT_TOKEN.slice(botPrefix.length)))
}

export function validMember(id) {
  return /^[UW][A-Z0-9]+$/.test(id)
}

export function validOperator(env) {
  return validMember(env.SLACK_OPERATOR_ID) && env.SLACK_OPERATOR_ID !== env.SLACK_REVIEWER_ID
}
