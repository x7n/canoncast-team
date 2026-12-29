import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// check() must be safe to repeat. deliver() runs only after the durable
// claim and must throw on any uncertain outcome. Never pass issue data.
export function reviewerNotification(provider, { checkWorkspace, notify, channel, user, dir, url, previewFile = 'reviewer-preview.json' }) {
  const summary = 'Decision waiting.'
  if (provider === 'preview') return {
    destination: 'Local preview · Reviewer ' + user,
    button: 'Save local preview',
    confirmed: 'Local preview saved. Share the sign-in link privately with the reviewer.',
    uncertain: `Preview write uncertain. Check ${previewFile}. Do not retry.`,
    check() {},
    deliver() {
      writeFileSync(join(dir, previewFile), JSON.stringify({ summary, url }) + '\n',
        { flag: 'wx', mode: 0o600, flush: true })
    },
  }
  if (provider !== 'slack') throw Error('Unknown notification provider')
  return {
    destination: 'Channel ' + channel + ' · Reviewer ' + user,
    button: 'Send Slack notification',
    confirmed: 'Slack notification sent.',
    uncertain: 'Slack delivery uncertain. Check the private channel. Do not resend.',
    check: checkWorkspace,
    deliver: () => notify(summary),
  }
}
