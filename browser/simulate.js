import { writeSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

function event(fd, value) {
  writeSync(fd, JSON.stringify(value) + '\n')
}

export async function simulate(job, cwd, fd) {
  event(fd, { type: 'thread.started', thread_id: 'mock-' + job.id })
  await delay(3000)
  const mobile = job.option === 'application'
    ? 'Lead with company, role and application status. Put interview state and date below.'
    : 'Lead with interview state and date. Put company, role and application status below.'
  const text = [
    'Desktop · Use a compact table with company, role, application status, interview status and date.',
    'Mobile · ' + mobile,
    '01   Filter mixed records by interview state. Clearing the filter restores every application.',
    '02   Open company or role for the matching application. Link an existing interview separately. Show “No interview” without a link when absent.',
    '03   Reschedule, then complete an interview. Confirm the prior schedule and linked evidence remain accessible and the application status stays independent.',
  ].join('\n\n')
  event(fd, { type: 'item.completed', item: { type: 'agent_message', phase: 'final_answer', text } })
  event(fd, { type: 'turn.completed' })
}
