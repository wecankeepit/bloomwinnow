/* eslint-disable */
const REST_MS = 60 * 60_000;   // the free calls of an internet address come back within the hour
const PATIENCE = 2;            // after this many failures in a row, the server answers for the rest of the visit
const ONE_MS = 45_000;
const MOST_CHARS = 250_000;    // the gateway takes no longer question

function tabAI({ address, home, height = 44 }) {
  const place = new URL(address).origin, waiting = new Map();
  let frame = null, can = false, count = 0, failures = 0, restUntil = 0, given = [];
  const tell = (message) => frame.contentWindow?.postMessage(message, place);
  const show = (on) => { home.style.cssText = `height:${on ? height : 0}px;overflow:hidden;${on ? '' : 'visibility:hidden'}`; };
  function hear({ source, origin, data }) {
    if (origin !== place || source !== frame.contentWindow || !data || typeof data !== 'object') return;
    if (data.type === 'bw-ready') can = Array.isArray(data.jobs) && data.jobs.includes('answer');
    const one = waiting.get(data.id);
    if (!one) return;
    // Cut off by a limit, it only said what it was about to do.
    if (data.type === 'bw-done' && data.reply && !data.cut) one.yes({ text: String(data.reply), by: String(data.by?.model || 'free AI').slice(0, 80) });
    else if (data.type === 'bw-done' || data.type === 'bw-failed') one.no(data.kind === 'allowance');
  }
  return {
    get ready() { return can && failures < PATIENCE && Date.now() > restUntil; },
    start() {
      if (frame) return;
      frame = Object.assign(document.createElement('iframe'), { title: 'Free AI at work in your browser', src: address });
      frame.style.cssText = `display:block;width:100%;height:${height}px;border:0`;
      addEventListener('message', hear);
      show(false); home.append(frame);
      let tries = 0;
      const ask = setInterval(() => { if (can || ++tries > 40) clearInterval(ask); else tell({ type: 'bw-hello' }); }, 300);
    },
    put(prompt) {
      if (prompt.length > MOST_CHARS) return Promise.reject(new Error('too long for the browser'));
      const id = `q${++count}`;
      return new Promise((yes, no) => {
        const end = (how) => { clearTimeout(late); waiting.delete(id); show(waiting.size > 0); how(); };
        const failed = (usedUp) => end(() => { if (usedUp) restUntil = Date.now() + REST_MS; else failures += 1; no(new Error('no answer in the browser')); });
        const late = setTimeout(() => { tell({ type: 'bw-stop', id }); failed(false); }, ONE_MS);
        waiting.set(id, { yes: (got) => end(() => { failures = 0; given.push(id); yes(got); }), no: failed, end: () => end(() => no(new Error('not needed'))) });
        show(true); tell({ type: 'bw-work', id, job: 'answer', wish: prompt });
      });
    },
    over(good) {
      // The server was sooner: what still runs here is ended.
      for (const [id, one] of [...waiting]) { tell({ type: 'bw-stop', id }); one.end(); }
      if (good !== undefined) for (const id of given) tell({ type: 'bw-outcome', id, good });
      given = [];
    },
  };
}

export { tabAI };
