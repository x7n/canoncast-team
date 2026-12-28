import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// check() must be safe to repeat. deliver() runs only after the durable
// claim and must throw on any uncertain outcome. Never pass issue data.
export function reviewerNotification(provider, { api, team, bot, channel, user, dir, url }) {
  const summary = 'Decision waiting.'
  if (provider === 'preview') return {
    destination: 'Local preview · Reviewer ' + user,
    button: 'Save local preview',
    confirmed: 'Local preview saved. Share the sign-in link privately with the reviewer.',
    uncertain: 'Preview write uncertain. Check reviewer-preview.json. Do not retry.',
    check() {},
    deliver() {
      writeFileSync(join(dir, 'reviewer-preview.json'), JSON.stringify({ summary, url }) + '\n',
        { flag: 'wx', mode: 0o600, flush: true })
    },
  }
  if (provider !== 'slack') throw Error('Unknown notification provider')
  return {
    destination: 'Channel ' + channel + ' · Reviewer ' + user,
    button: 'Send Slack notification',
    confirmed: 'Slack notification sent.',
    uncertain: 'Slack delivery uncertain. Check the private channel. Do not resend.',
    async check() {
      if ((await api('auth.test', bot)).team_id !== team) throw Error('Wrong workspace')
    },
    async deliver() {
      await api('chat.postMessage', bot, {
        channel, unfurl_links: 'false', unfurl_media: 'false',
        text: summary + ' <' + url + '|Review in Daily Work>',
      })
    },
  }
}
