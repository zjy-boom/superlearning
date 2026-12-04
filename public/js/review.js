const form = document.querySelector('#enter-review');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  form.setAttribute('aria-busy', 'true');
  const status = document.querySelector('#review-error');
  status.textContent = '正在进入工作区…';
  try {
    const response = await fetch('/api/review/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: document.querySelector('#review-code').value.trim() }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    // The browser carries a notification's fragment across the sign-in redirect.
    location.replace('/companion.html' + location.hash);
  } catch (error) {
    status.textContent = error.message || '暂时无法进入。';
    button.disabled = false;
    form.removeAttribute('aria-busy');
  }
});
