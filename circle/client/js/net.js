// WebSocket connection with automatic reconnect. Messages sent while the
// line is down wait in a queue and go out once it is back.
export class Net {
  constructor() {
    this.handlers = new Map();
    this.queue = [];
    this.ws = null;
    this.failures = 0;
    this.connect();
    // A phone waking up from its pocket: try again right away instead of
    // waiting out the back-off.
    addEventListener('online', () => this.retryNow());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.retryNow(); });
  }

  get connected() { return this.ws?.readyState === 1; }

  connect() {
    // Relative to the page so it also works under a subpath (/circle/).
    const url = new URL('.', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = this.ws = new WebSocket(url);
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.failures = 0;
      for (const m of this.queue.splice(0)) ws.send(JSON.stringify(m));
      this.emit('open');
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this.emit(msg.t, msg);
    };
    ws.onclose = (ev) => {
      if (ws !== this.ws) return;
      if (opened) this.emit('close');
      else this.failures++;
      if (!opened || ev.code === 4001) this.checkSession();
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.connect(), 1000 * 2 ** Math.min(this.failures, 4));
    };
    ws.onerror = () => {};
  }

  retryNow() {
    if (this.ws && this.ws.readyState <= 1) return;
    clearTimeout(this.retry);
    this.connect();
  }

  // Without a valid session in Relay (signed out, expired, locked) the
  // upgrade is refused, and a WebSocket cannot tell why. A page request can:
  // Relay redirects it to its sign-in page then - retrying would never
  // succeed. Inside Relay's chat window it is the whole page that has to go.
  async checkSession() {
    try {
      const res = await fetch(location.href, { cache: 'no-store', headers: { accept: 'text/html' } });
      if (res.redirected && new URL(res.url).pathname !== location.pathname) window.top.location.replace(res.url);
    } catch { /* server unreachable - keep retrying */ }
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return this;
  }

  emit(type, msg) {
    for (const fn of this.handlers.get(type) || []) fn(msg);
  }

  send(msg) {
    if (this.connected) this.ws.send(JSON.stringify(msg));
    else this.queue.push(msg);
  }
}
