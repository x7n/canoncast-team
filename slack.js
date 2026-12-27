// Only the public status crosses this boundary. The link conveys no authority.
export function slack(status) {
  const waiting = status === 'waiting'
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Simulated Slack · Canon Cast</title>
<style>
body { margin: 8vh auto; max-width: 34rem; padding: 1rem; font: 1rem/1.5 system-ui; color: #251c29 }
header { background: #401743; color: white; padding: .8rem 1rem; border-radius: .75rem .75rem 0 0 }
main { padding: 1.2rem; border: 1px solid #ddd; border-radius: 0 0 .75rem .75rem }
small { color: #605663 }
h1 { font-size: 1.25rem; margin-bottom: .2rem }
p { margin-top: .25rem }
</style>
<header># team · Simulated Slack</header>
<main>
<strong>Canon Cast</strong> <small>APP</small>
<h1>${waiting ? 'Needs you' : 'Run resumed'}</h1>
<p>${waiting ? 'One decision is holding up a run.' : 'The reviewer resolved the decision.'}</p>
<a href="/review/">${waiting ? 'Review in Daily Work' : 'View in Daily Work'}</a>
</main>
<p><small>Local simulation · Refresh for the latest status</small></p>
</html>`
}

export function entry() {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Reviewer access · Canon Cast</title>
<style>
body { margin: 8vh auto; max-width: 25rem; padding: 1rem; font: 1rem/1.5 system-ui; color: #192f36 }
button, input { font: inherit; padding: .6rem; border-radius: .35rem; border: 1px solid #999 }
input { display: block; width: 100%; box-sizing: border-box; margin: .4rem 0 }
button { color: white; background: #126650; border: none; cursor: pointer }
</style>
<h1>Daily Work</h1>
<form method="post" autocomplete="off">
<label>Private access code from the demo terminal
<input type="password" name="code" required maxlength="36"></label>
<button>Open card</button>
</form></html>`
}
