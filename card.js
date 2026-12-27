// Synthetic summaries for the waiting-run fixture, keyed by exact source revision.
const evidence = new Map([
  ['ticket@3', 'The export ticket limits CSV downloads to editors.'],
  ['note@2', 'The review note asks to include viewers as well.'],
])

function html(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function card(view, brief, input) {
  const label = option => html(input ? input.briefs[option].title : option)
  const { request, status, resolution } = view
  const waiting = status === 'waiting'
  const sources = request.evidence.map(({ id, revision }) => {
    const summary = input
      ? Object.values(input.briefs).map(b => b.facts).join(' ')
      : evidence.get(id + '@' + revision)
    return `<li><b>${html(id)} · v${html(revision)}</b> ${html(summary ?? 'Summary unavailable.')}</li>`
  })
  const action = waiting
    ? `<form method="post"><fieldset><legend>Resolve and resume</legend>
        ${request.options.map((option, i) =>
          `<button formaction="./${i}">${label(option)}</button>`).join('')}
      </fieldset></form>`
    : `<p>${input ? 'First draft' : 'Selected scope'} <strong>${label(resolution.option)}</strong></p>`

  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Daily Work · Canon Cast</title>
<style>
body { margin: auto; max-width: 38rem; padding: 6vh 1rem; background: #f5f5ef;
       color: #192f36; font: 1rem/1.55 system-ui, sans-serif; overflow-wrap: anywhere }
header { margin-bottom: 1rem; font-weight: 650 }
main { background: white; border: 1px solid #d6dcd9; border-radius: 1rem; padding: clamp(1rem,5vw,2rem) }
small { color: #52676a }
span { display: inline-block; background: ${waiting ? '#fff0ce' : '#ccf1dc'};
       padding: .25rem .7rem; border-radius: 2rem; margin-right: .5rem }
h1 { font: bold 1.8rem/1.2 Georgia, serif }
h2, legend { font-size: 1rem; font-weight: bold; margin: 1.5rem 0 .25rem }
ul, fieldset, legend { padding: 0; border: 0; margin: 0 }
li { list-style: none; padding: .65rem 0; border-bottom: 1px solid #dfebe8 }
b { color: #14635b; display: block; font-size: .9rem }
button { margin: .6rem .4rem 0 0; padding: .7rem 1rem; font: inherit; background: #125b54;
         color: white; border-radius: .5rem; border: none; cursor: pointer }
button:hover { background: #07342f }
</style>
<header>Canon Cast / Daily Work</header>
<main>
<span>${waiting ? 'Needs you' : 'Run resumed'}</span><small>${html(request.runId)} · revision ${html(request.revision)}</small>
<h1>${html(request.question)}</h1>
<h2>Evidence</h2><ul>${sources.join('')}</ul>
<h2>${waiting ? 'What this unblocks' : 'Unblocked'}</h2>
<p>${html(input?.consequence ?? 'The team can draft the export brief with the selected audience.')}</p>
${action}
${brief ? `<h2>${input ? 'Restore specification' : 'Export brief'} · ${html(brief.status)}</h2>
<p>${html(brief.draft ?? 'Refresh to check for a result.')}</p>` : ''}
</main>
<p><small>Local pilot · ${input ? 'Offerbound #19 · Draft only' : 'Synthetic evidence · No changes to export permissions'}</small></p>
</html>`
}
