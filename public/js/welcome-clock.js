// Runs before the workspace markup is parsed, including on a cold load.
(() => {
  const route = location.hash.slice(1);
  if (!route || route === 'chat') {
    document.body.dataset.view = 'chat';
  } else if (new URLSearchParams(route).get('chat')) {
    document.body.classList.add('restoring-chat');
  }

  const greetings = [
    [0, '夜深了，同桌'],
    [5, '早上好，同桌'],
    [11, '中午好，同桌'],
    [14, '下午好，同桌'],
    [18, '晚上好，同桌'],
    [22, '夜深了，同桌'],
  ];
  customElements.define(
    'kanshan-greeting',
    class extends HTMLElement {
      connectedCallback() {
        this.updateClock();
        document.addEventListener('visibilitychange', this.updateClock);
        window.addEventListener('pageshow', this.updateClock);
      }
      disconnectedCallback() {
        clearTimeout(this.timer);
        document.removeEventListener('visibilitychange', this.updateClock);
        window.removeEventListener('pageshow', this.updateClock);
      }
      updateClock = () => {
        clearTimeout(this.timer);
        const now = new Date();
        this.refresh(now);
        if (!document.hidden)
          this.timer = setTimeout(this.updateClock, 60000 - (now.getTime() % 60000));
      };
      refresh(date) {
        const hour = date.getHours();
        const [, greeting] = greetings.findLast(([start]) => start <= hour);
        if (this.textContent !== greeting) this.textContent = greeting;
      }
    },
  );
})();
