// @ts-check
// Hard web evaluation fixtures with server-side ground-truth verification (specs/eval.md).
// Inspired by BrowserMCP/mcp's hard-fixtures.ts: every task is verified against what the page
// posted to the fixture server (or the one-time token opened in a new tab), never self-reported.
import http from "node:http";

/** @typedef {{id: string, title: string, prompt: (base: string, crossOrigin: string) => string, check: (state: EvalServerState, answer?: string) => boolean}} EvalTask */
/** @typedef {{submissions: Map<string, any>, newtabToken: string}} EvalServerState */

/** @param {string} base @param {string} crossOrigin @param {string} newtabToken */
function buildPages(base, crossOrigin, newtabToken) {
  /** @type {Record<string, string>} */
  const pages = {
    "/form": `<!doctype html><title>Order Form</title><h1>Order</h1>
      <form id="f">
        <label>Customer <input id="name" name="name"></label>
        <label>Plan <select id="plan" name="plan"><option value="basic">Basic</option><option value="pro">Pro</option></select></label>
        <label><input id="agree" type="checkbox"> Agree to terms</label>
        <button id="submit" type="submit">Place Order</button>
      </form>
      <p id="status"></p>
      <script>
        document.getElementById('f').addEventListener('submit', async (e) => {
          e.preventDefault();
          const body = { name: document.getElementById('name').value, plan: document.getElementById('plan').value, agree: document.getElementById('agree').checked };
          await fetch('/submit/form', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(body) });
          document.getElementById('status').textContent = 'Ordered';
        });
      </script>`,

    "/signup": `<!doctype html><title>Dynamic Signup</title><h1>Account Setup</h1>
      <div id="step1"><span>Work email</span> <input id="email" type="email"></div>
      <div id="step2" hidden><span>Team size</span> <input id="size" type="number"> <button id="add" type="button">+ Add member</button><div id="members"></div><button id="finish" type="button">Finish</button></div>
      <p id="done"></p>
      <script>
        const email = document.getElementById('email');
        email.addEventListener('input', () => { if (email.value.includes('@')) document.getElementById('step2').hidden = false; });
        let n = 0;
        document.getElementById('add').addEventListener('click', () => {
          const inp = document.createElement('input');
          inp.id = 'member-' + (++n);
          inp.placeholder = 'Member ' + n;
          document.getElementById('members').appendChild(inp);
        });
        document.getElementById('finish').addEventListener('click', async () => {
          const members = [...document.querySelectorAll('#members input')].map(i => i.value);
          await fetch('/submit/signup', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ email: email.value, size: document.getElementById('size').value, members }) });
          document.getElementById('done').textContent = 'Saved';
        });
      </script>`,

    "/iframe": `<!doctype html><title>Card Checkout</title><h1>Checkout</h1>
      <iframe id="card-frame" src="${crossOrigin}/iframe-inner" width="420" height="180"></iframe>`,

    "/iframe-inner": `<!doctype html><title>Card Frame</title>
      <label>Card <input id="card"></label>
      <button id="pay" type="button">Pay</button>
      <p id="msg"></p>
      <script>
        const card = document.getElementById('card');
        card.addEventListener('input', () => {
          const digits = card.value.replace(/\\D/g, '').slice(0, 16);
          card.value = digits.replace(/(\\d{4})(?=\\d)/g, '$1 ');
        });
        document.getElementById('pay').addEventListener('click', async () => {
          await fetch('${base}/submit/iframe', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ card: card.value }) });
          document.getElementById('msg').textContent = 'Paid';
        });
      </script>`,

    "/shadow": `<!doctype html><title>Shadow Settings</title><div id="host"></div><p id="out"></p>
      <script>
        const host = document.getElementById('host');
        const sr1 = host.attachShadow({ mode: 'open' });
        const inner = document.createElement('div');
        sr1.appendChild(inner);
        const sr2 = inner.attachShadow({ mode: 'open' });
        sr2.innerHTML = '<button id="sw" role="switch" aria-checked="false">Dark mode</button><button id="save">Save settings</button>';
        const sw = sr2.getElementById('sw');
        sw.addEventListener('click', () => sw.setAttribute('aria-checked', sw.getAttribute('aria-checked') === 'true' ? 'false' : 'true'));
        sr2.getElementById('save').addEventListener('click', async () => {
          const dark = sw.getAttribute('aria-checked') === 'true';
          await fetch('/submit/shadow', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ dark }) });
          document.getElementById('out').textContent = 'Saved';
        });
      </script>`,

    "/spa": `<!doctype html><title>SPA</title><nav><a id="go-items" href="#items">Items</a></nav><main id="view">Home</main>
      <script>
        document.getElementById('go-items').addEventListener('click', (e) => {
          e.preventDefault();
          history.pushState({}, '', '/spa/items');
          const v = document.getElementById('view');
          v.textContent = 'Loading...';
          setTimeout(() => {
            v.innerHTML = '<button id="pick">Select Beta</button>';
            document.getElementById('pick').addEventListener('click', async () => {
              await fetch('/submit/spa', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ item: 'Beta' }) });
              v.textContent = 'Selected Beta';
            });
          }, 300);
        });
      </script>`,

    "/autocomplete": `<!doctype html><title>City Search</title>
      <label>City <input id="city" autocomplete="off"></label>
      <ul id="list" role="listbox"></ul>
      <p id="picked"></p>
      <script>
        const cities = ['Hanoi', 'Hamburg', 'Havana', 'Helsinki'];
        const inp = document.getElementById('city');
        const list = document.getElementById('list');
        inp.addEventListener('keyup', () => {
          list.innerHTML = '';
          const q = inp.value.toLowerCase();
          if (!q) return;
          for (const c of cities.filter(x => x.toLowerCase().startsWith(q))) {
            const li = document.createElement('li');
            li.setAttribute('role', 'option');
            li.textContent = c;
            li.addEventListener('click', async () => {
              inp.value = c;
              list.innerHTML = '';
              await fetch('/submit/autocomplete', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ city: c }) });
              document.getElementById('picked').textContent = 'Picked ' + c;
            });
            list.appendChild(li);
          }
        });
      </script>`,

    "/drag": `<!doctype html><title>Kanban</title>
      <style>
        .col { display: inline-block; width: 180px; min-height: 120px; border: 1px solid #888; vertical-align: top; padding: 10px; margin-right: 16px; }
        .card { padding: 8px; background: #eef; border: 1px solid #44a; cursor: grab; user-select: none; }
      </style>
      <div id="todo" class="col"><h3>Todo</h3><div id="card-1" class="card">Ship release</div></div>
      <div id="done" class="col"><h3>Done</h3></div>
      <p id="status"></p>
      <script>
        const card = document.getElementById('card-1');
        const done = document.getElementById('done');
        let dragging = false;
        card.addEventListener('mousedown', () => { dragging = true; });
        window.addEventListener('mouseup', async (e) => {
          if (!dragging) return;
          dragging = false;
          const r = done.getBoundingClientRect();
          if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
            done.appendChild(card);
            await fetch('/submit/drag', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ card: 'card-1', column: 'done' }) });
            document.getElementById('status').textContent = 'Moved';
          }
        });
      </script>`,

    "/dialog": `<!doctype html><title>Confirm Delete</title>
      <button id="del" type="button">Delete record</button>
      <p id="status"></p>
      <script>
        document.getElementById('del').addEventListener('click', async () => {
          if (confirm('Delete permanently?')) {
            await fetch('/submit/dialog', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ deleted: true }) });
            document.getElementById('status').textContent = 'Deleted';
          }
        });
      </script>`,

    "/newtab": `<!doctype html><title>Invoice Launcher</title>
      <a id="open-inv" href="/invoice?key=${newtabToken}" target="_blank">Open Invoice</a>`,

    "/invoice": `<!doctype html><title>Invoice</title>
      <p id="code">INV-${newtabToken}</p>`,
  };
  return pages;
}

/** @type {EvalTask[]} */
export const EVAL_TASKS = [
  {
    id: "form",
    title: "Standard order form",
    prompt: (base) => `Open ${base}/form, fill Customer "Ada", choose plan "Pro", check "Agree to terms", and submit.`,
    check: (s) => {
      const d = s.submissions.get("form");
      return d?.name === "Ada" && d?.plan === "pro" && d?.agree === true;
    },
  },
  {
    id: "signup",
    title: "Dynamic signup without labels",
    prompt: (base) => `Open ${base}/signup, enter "ops@example.com" for Work email, set Team size to 4, click "+ Add member", enter "Grace", and click Finish.`,
    check: (s) => {
      const d = s.submissions.get("signup");
      return d?.email === "ops@example.com" && String(d?.size) === "4" && Array.isArray(d?.members) && d.members[0] === "Grace";
    },
  },
  {
    id: "iframe",
    title: "Cross-origin iframe card form",
    prompt: (base) => `Open ${base}/iframe, enter card number 4242424242424242 inside the payment iframe, and click Pay.`,
    check: (s) => s.submissions.get("iframe")?.card === "4242 4242 4242 4242",
  },
  {
    id: "shadow",
    title: "Nested shadow DOM settings",
    prompt: (base) => `Open ${base}/shadow, toggle Dark mode on, and click Save settings.`,
    check: (s) => s.submissions.get("shadow")?.dark === true,
  },
  {
    id: "spa",
    title: "Async pushState SPA",
    prompt: (base) => `Open ${base}/spa, open Items, wait for the button, and click "Select Beta".`,
    check: (s) => s.submissions.get("spa")?.item === "Beta",
  },
  {
    id: "autocomplete",
    title: "Key-event autocomplete",
    prompt: (base) => `Open ${base}/autocomplete, type "Ha" with key events so suggestions open, and pick "Hanoi".`,
    check: (s) => s.submissions.get("autocomplete")?.city === "Hanoi",
  },
  {
    id: "drag",
    title: "Pointer drag-and-drop board",
    prompt: (base) => `Open ${base}/drag and drag the "Ship release" card into the Done column.`,
    check: (s) => s.submissions.get("drag")?.column === "done",
  },
  {
    id: "dialog",
    title: "Confirm-gated delete",
    prompt: (base) => `Open ${base}/dialog, accept the confirmation dialog, and click "Delete record".`,
    check: (s) => s.submissions.get("dialog")?.deleted === true,
  },
  {
    id: "newtab",
    title: "Script-opened invoice tab",
    prompt: (base) => `Open ${base}/newtab, click "Open Invoice", switch to the new tab, and return the invoice code.`,
    check: (s, answer) => typeof answer === "string" && answer.includes(`INV-${s.newtabToken}`),
  },
];

/** Starts the local eval fixture server on a random loopback port. */
export async function startEvalServer() {
  /** @type {EvalServerState} */
  const state = { submissions: new Map(), newtabToken: "74291" };
  let base = "";
  let crossOrigin = "";
  /** @type {Record<string, string>} */
  let pages = {};

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/submit/")) {
      const task = url.pathname.slice("/submit/".length);
      /** @type {Buffer[]} */
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          state.submissions.set(task, JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          state.submissions.set(task, null);
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    if (url.pathname === "/invoice" && url.searchParams.get("key") !== state.newtabToken) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("invalid key");
      return;
    }
    const html = pages[url.pathname];
    if (html) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  base = `http://127.0.0.1:${port}`;
  crossOrigin = `http://localhost:${port}`;
  pages = buildPages(base, crossOrigin, state.newtabToken);

  return {
    base,
    crossOrigin,
    state,
    reset() {
      state.submissions.clear();
    },
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

/**
 * Formats eval run rows as a plain Markdown summary table.
 * @param {{task: string, ok: boolean, turns: number, inputTokens: number, outputTokens: number, toolOutputChars: number, cdpCalls: number, ms: number}[]} rows
 */
export function formatReport(rows) {
  const header = [
    "| Task | Pass | Turns | Input tokens | Output tokens | Tool output chars | CDP calls | Time (ms) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  const body = rows.map(
    (r) => `| ${r.task} | ${r.ok ? "yes" : "no"} | ${r.turns} | ${r.inputTokens} | ${r.outputTokens} | ${r.toolOutputChars} | ${r.cdpCalls} | ${r.ms} |`,
  );
  const passed = rows.filter((r) => r.ok).length;
  const sum = (/** @type {(r: any) => number} */ fn) => rows.reduce((a, r) => a + fn(r), 0);
  body.push(
    `| **Total** | **${passed}/${rows.length}** | **${sum((r) => r.turns)}** | **${sum((r) => r.inputTokens)}** | **${sum((r) => r.outputTokens)}** | **${sum((r) => r.toolOutputChars)}** | **${sum((r) => r.cdpCalls)}** | **${sum((r) => r.ms)}** |`,
  );
  return [...header, ...body].join("\n");
}
