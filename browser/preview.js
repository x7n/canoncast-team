const form = document.querySelector('#compose')
if (form) {
  const { url, reviewer, question, application, interview } = form.elements
  function update() {
    const valid = url.value === url.defaultValue
    url.setCustomValidity(valid ? '' : 'Use the Offerbound #27 fixture URL.')
    form.querySelector('article').hidden = !valid
    document.querySelector('#hint').textContent = valid ? 'Only this fixture is available. No GitHub fetch.' : 'Paste ' + url.defaultValue
    document.querySelector('#recipient').textContent = 'To ' + reviewer.value
    for (const input of [question, application, interview]) {
      input.setCustomValidity(input.value.trim() ? '' : 'Enter some text.')
      document.getElementById(input.name).textContent = input.value
    }
    if (application.value.trim() === interview.value.trim()) interview.setCustomValidity('Use distinct descriptions.')
  }
  form.addEventListener('input', update)
  window.addEventListener('pageshow', update)
  update()
}
