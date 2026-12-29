// Standalone local owner CLI. No pilot server, issue reader, notification or draft runner.
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, openSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createFollowUp, followUpPin } from './follow-up.js'
import { measures } from './browser/delivery.js'
import { plan, draftRevision, history, claimAttempt, observe, verify, verdictToken, checklist } from './delivery.js'
import { fixtureProposal, proposalVerb, reviewAction, reviewState, observedWaits } from './run-review.js'

const job = { status: 'completed', model: 'mock-v1', id: 'mock-v1:1', draft: 'Synthetic approval and publication draft' }

// Reconstruct only fixed synthetic inputs. The trial DB never supplies prompt text.
function baseline(run) {
  const revision = draftRevision(job.draft)
  const at = 1700000000000
  return {
    pinned: { run, at, kind: 'pinned', detail: JSON.stringify({ plan, evidence: ['synthetic #17 revision 1'] }) },
    claimed: { at, kind: 'claimed' }, decided: { at, kind: 'decided', detail: 'approval-publication' },
    dispatch: { at, kind: 'dispatch', detail: 'Mock' },
    completed: { at, kind: 'completed', attempt: job.id, detail: JSON.stringify({ revision, model: job.model }) },
    verified: { at: at + 720000, kind: 'verified', detail: JSON.stringify({ verdict: 'accept', revision }) },
  }
}

function check(ok) {
  if (!ok) throw Error('Invalid trial operation')
}

function privatePath(path, directory) {
  const s = lstatSync(path)
  check(s.uid === process.getuid() && !(s.mode & 0o077) &&
    (directory ? s.isDirectory() : s.isFile() && s.nlink === 1))
}

async function trial(dir, command, ...args) {
  const init = command === 'init'
  if (init) {
    check(args.length === 1 && args[0] === 'mock')
    mkdirSync(dir, { mode: 0o700 })
  }
  privatePath(dir, true)
  const canonical = realpathSync.native(dir)
  privatePath(canonical, true)
  const path = join(canonical, 'trial.sqlite')
  if (init) closeSync(openSync(path, 'wx', 0o600))
  privatePath(path, false)
  const db = new DatabaseSync(path)
  try {
    if (init) {
      db.exec(`CREATE TABLE trial(run TEXT PRIMARY KEY, mode TEXT, snapshot TEXT) STRICT;
        CREATE TABLE delivery_events(run TEXT, step TEXT, kind TEXT, actor TEXT, detail TEXT, attempt TEXT,
          at INTEGER DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)), PRIMARY KEY(run,kind)) STRICT;
        CREATE TABLE disposition(run TEXT PRIMARY KEY, proposal TEXT, choice TEXT,
          at INTEGER DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER))) STRICT`)
      // The mock wrapper takes the model claim path. Stamp its provenance in
      // the same SQLite statement so a crash cannot leave a mislabeled result.
      db.exec(`CREATE TABLE decision_runs(run TEXT PRIMARY KEY, request TEXT) STRICT;
        CREATE TABLE notifications(run TEXT PRIMARY KEY, sent INTEGER) STRICT;
        CREATE TRIGGER label_mock AFTER INSERT ON delivery_events
        WHEN NEW.kind='proposed' BEGIN
          UPDATE delivery_events SET detail=json_set(NEW.detail,'$.fixture',json('true'))
            WHERE rowid=NEW.rowid;
        END`)
      const run = randomUUID()
      db.prepare('INSERT INTO trial VALUES(?,?,?)').run(run, args[0], reviewState(baseline(run), job).id)
    }
    const { run, mode, snapshot } = db.prepare('SELECT * FROM trial').get()
    check(mode === 'mock' || command === 'show')
    const events = baseline(run)
    check(reviewState(events, job).id === snapshot)
    const read = () => reviewState({ ...events, ...Object.fromEntries(
      db.prepare('SELECT * FROM delivery_events WHERE run=?').all(run).map(row => [row.kind, row])
    ) }, job)
    const state = read()
    const request = 'request-' + mode + '-' + snapshot
    const disposition = () => db.prepare('SELECT * FROM disposition WHERE run=?').get(run)
    const approved = state => mode === 'mock' && state.fixture === true && state.claimed &&
      disposition()?.choice === 'approve' && disposition().proposal === state.id
    const input = { runId: run, evidence: state.evidence.sources }
    const child = () => db.prepare("SELECT detail FROM delivery_events WHERE run=? AND kind='followup'").get(run)?.detail
    if (command === 'pin') {
      check(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_runs'").get())
      check(approved(state) && args.length === 1 && args[0] === state.id && !child())
      if (!state.decision) check(await reviewAction(db, 'review-approve-' + state.id, read, null, () => true) === 303)
      createFollowUp(db, input, 'mock', read().decision)
    } else if (command === 'draft' || command === 'verdict') {
      check(approved(state) && child() && args[0] === child())
      rehearse(db, input, state.decision, child(), command, args)
    } else if (command === request) {
      check(!args.length && !state.claimed && !state.proposal)
      // A wrapper exercises the durable claim even in mock mode.
      const provide = evidence => fixtureProposal(evidence)
      check(await reviewAction(db, 'review-' + proposalVerb(provide) + '-' + snapshot,
        read, provide, () => true) === 303)
    } else if (command === 'owner-decision') {
      check(state.proposal && args.length === 2 && args[0] === state.id && ['approve', 'reject'].includes(args[1]))
      db.prepare('INSERT INTO disposition(run,proposal,choice) VALUES(?,?,?)').run(run, ...args)
    } else check(init || (command === 'show' && !args.length))

    // Read the whole response from one snapshot, after durable writes.
    db.exec('BEGIN')
    const current = read()
    const candidateRun = child()
    if (candidateRun) check(approved(current))
    const response = {
      synthetic: true, mode, run, snapshot, evidence: current.evidence,
      claim: db.prepare("SELECT at,detail FROM delivery_events WHERE run=? AND kind='proposalClaim'").get(run),
      request: mode !== 'mock' || current.claimed ? undefined : request,
      fixture: current.fixture, proposal: current.proposal, proposalId: current.proposal && current.id,
      disposition: disposition() ?? null,
      candidate: candidateRun ? rehearse(db, input, current.decision, candidateRun, 'show', []) : undefined,
      status: current.proposal ? 'Proposal saved' : current.claimed ? 'Uncertain. Do not retry.' : 'Ready',
    }
    db.exec('COMMIT')
    return response
  } finally {
    db.close()
  }
}

// Fresh mock trials only. The handoff and scope are local fixture events.
// Keep the dispatch claim committed independently of receipt observation.
function rehearse(db, input, approval, runId, command, args) {
  const pin = followUpPin(input, 'mock', approval)
  const request = { ...input, runId }
  check(db.prepare('SELECT request FROM decision_runs WHERE run=?').get(runId)?.request === JSON.stringify(request))
  const receipt = { ...job, id: 'mock-v1:' + runId }
  const scope = baseline(input.runId).decided.detail
  const dispatched = db.prepare("SELECT 1 FROM delivery_events WHERE run=? AND kind='dispatch'").get(runId)
  const events = history(db, request, 'mock', dispatched ? 0 : -1,
    dispatched ? scope : undefined, dispatched ? receipt.id : undefined, pin)
  const { completed, verified } = events
  if (completed) check(JSON.parse(completed.detail).revision === draftRevision(receipt.draft) &&
    JSON.parse(completed.detail).model === job.model)
  if (dispatched) check(events.dispatch.detail === 'Mock')
  if (command === 'draft') {
    check(args.length === 1 && !dispatched)
    db.exec('BEGIN IMMEDIATE')
    db.prepare(`INSERT INTO delivery_events(run,step,kind,actor,detail) VALUES
      (?,'notice','claimed','operator',NULL),(?,'choice','decided','reviewer',?)`).run(runId, runId, scope)
    claimAttempt(db, runId, receipt, false)
    db.exec('COMMIT')
    observe(db, runId, receipt)
    return
  }
  if (command === 'verdict') {
    check(args.length === 2 && verify(db, events, receipt, args[1]) === 'saved')
    return
  }
  const metrics = arm => {
    const [scope, runner, model, verificationWait, timeToAcceptance, rework, verdict] = measures(arm, true)
    return { scope, runner, model, verificationWait, timeToAcceptance, rework, verdict,
      waits: observedWaits({
        claimed: { kind: 'claimed', at: null }, decided: { kind: 'decided', at: null },
        dispatch: { kind: 'dispatch', at: null }, completed: { kind: 'completed', at: null },
        verified: { kind: 'verified', at: null }, ...arm,
      }) }
  }
  return {
    runId, pin, status: verified ? 'Verified' : completed ? 'Review draft' :
      dispatched ? 'Uncertain. Do not retry.' : 'Pinned',
    review: completed && !verified ? { draft: receipt.draft, checklist, token: verdictToken(events) } : undefined,
    comparison: {
      baseline: metrics(baseline(input.runId)), candidate: metrics(events),
      limits: 'Synthetic baseline times and local observations only. One pair cannot establish cause or savings.',
    },
  }
}

process.umask(0o077)
try {
  console.log(JSON.stringify(await trial(...process.argv.slice(2)), null, 2))
} catch {
  console.error('Trial unavailable or action refused. Inspect the original trial with show. Never retry a claim.')
  process.exitCode = 1
}
