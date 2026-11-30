const form = document.querySelector('#enter-review');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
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
    document.querySelector('#review-error').textContent = error.message || '暂时无法进入。';
    button.disabled = false;
  }
});
