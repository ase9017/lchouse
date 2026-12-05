// LCH Order Bot — zero-dependency Node server (Node 18+).
// Run: ADMIN_KEY=secret node server.js   (PORT defaults to 3000)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data'); // point DATA_DIR at a persistent disk in production
const ORDERS = path.join(DATA, 'orders.json');
const tenants = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenants.json'), 'utf8'));

fs.mkdirSync(DATA, { recursive: true });
if (!fs.existsSync(ORDERS)) fs.writeFileSync(ORDERS, '[]');

// Admin key: env var, else a generated one persisted in data/admin.key
let ADMIN_KEY = process.env.ADMIN_KEY;
if (!ADMIN_KEY) {
  const kf = path.join(DATA, 'admin.key');
  if (!fs.existsSync(kf)) fs.writeFileSync(kf, crypto.randomBytes(12).toString('hex'));
  ADMIN_KEY = fs.readFileSync(kf, 'utf8').trim();
}
const okKey = (k) => {
  if (!k) return false;
  const a = Buffer.from(String(k)), b = Buffer.from(ADMIN_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const readOrders = () => JSON.parse(fs.readFileSync(ORDERS, 'utf8'));
const writeOrders = (o) => {
  const tmp = ORDERS + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(o, null, 2));
  fs.renameSync(tmp, ORDERS);
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n) => String(s ?? '').trim().slice(0, n);

// naive per-IP rate limit: 5 orders / 10 min
const hits = new Map();
const limited = (ip) => {
  const now = Date.now(), win = 10 * 60 * 1000;
  const arr = (hits.get(ip) || []).filter((t) => now - t < win);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 5;
};

async function notify(order, tenant) {
  const text =
    `🛒 طلب جديد #${order.id} — ${tenant.nameAr}\n` +
    `👤 ${order.name} — 📞 ${order.phone}\n📍 ${order.address}\n` +
    `📦 ${order.items}\n💳 ${order.payment}` + (order.notes ? `\n📝 ${order.notes}` : '');
  const tasks = [];
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
    tasks.push(fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text })
    }));
  }
  // Email via Resend HTTP API (no dependency). Needs RESEND_API_KEY, ORDER_EMAIL_TO, and EMAIL_FROM
  // (EMAIL_FROM must be on a domain verified in Resend, or use onboarding@resend.dev for testing to your own email).
  if (process.env.RESEND_API_KEY && process.env.ORDER_EMAIL_TO) {
    tasks.push(fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.RESEND_API_KEY}` },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || 'Orders <onboarding@resend.dev>',
        to: process.env.ORDER_EMAIL_TO.split(',').map((s) => s.trim()),
        subject: `طلب جديد #${order.id} — ${tenant.nameAr}`,
        html: `<div dir="rtl" style="font-family:sans-serif;line-height:1.8">` +
          `<h3>طلب جديد #${esc(order.id)}</h3>` +
          `<p>👤 ${esc(order.name)}<br>📞 ${esc(order.phone)}<br>📍 ${esc(order.address)}<br>` +
          `📦 ${esc(order.items)}<br>💳 ${esc(order.payment)}` +
          (order.notes ? `<br>📝 ${esc(order.notes)}` : '') + `</p></div>`
      })
    }).then(async (r) => { if (!r.ok) throw new Error('email ' + r.status + ' ' + (await r.text())); }));
  }
  if (process.env.WEBHOOK_URL) { // e.g. Zapier/Make/n8n -> WhatsApp, email, Sheets
    tasks.push(fetch(process.env.WEBHOOK_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, order })
    }));
  }
  const r = await Promise.allSettled(tasks);
  r.forEach((x) => x.status === 'rejected' && console.error('notify failed:', x.reason?.message));
}

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve, reject) => {
  let d = ''; req.on('data', (c) => { d += c; if (d.length > 20000) { reject(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch (e) { reject(e); } });
});

const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

function adminPage() {
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>الطلبات</title><style>
body{font-family:system-ui,sans-serif;background:#0f1a16;color:#e8f5ef;margin:0;padding:16px}
h1{font-size:20px}.card{background:#16261f;border:1px solid #24402f;border-radius:14px;padding:12px;margin:10px 0}
.row{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.muted{color:#8fb3a2;font-size:13px}
button,a.b{background:#5ee6b8;color:#06231a;border:0;border-radius:10px;padding:8px 12px;font-weight:700;text-decoration:none;font-size:14px}
.tag{padding:2px 8px;border-radius:99px;font-size:12px;background:#24402f}.new{background:#f5c542;color:#2b2000}
</style><h1>📋 الطلبات</h1><div id="list">جاري التحميل…</div><script>
const key=new URLSearchParams(location.search).get('key');
const E=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function load(){const r=await fetch('/api/orders?key='+encodeURIComponent(key));if(!r.ok){list.textContent='مفتاح غلط';return}
const o=(await r.json()).reverse();list.innerHTML=o.length?o.map(x=>\`<div class="card"><div class="row"><b>#\${x.id} — \${E(x.name)}</b>
<span class="tag \${x.status==='جديد'?'new':''}">\${E(x.status)}</span></div>
<div>📦 \${E(x.items)}</div><div>📍 \${E(x.address)}</div><div>💳 \${E(x.payment)}</div>\${x.notes?'<div>📝 '+E(x.notes)+'</div>':''}
<div class="muted">\${new Date(x.createdAt).toLocaleString('ar-EG')} — \${E(x.tenant)}</div>
<div class="row" style="margin-top:8px"><a class="b" href="tel:\${E(x.phone)}">📞 \${E(x.phone)}</a>
<a class="b" href="https://wa.me/\${E(x.phone.replace(/\\D/g,'').replace(/^0/,'20'))}">واتساب</a>
<button onclick="st(\${x.id},'تم التأكيد')">تأكيد</button><button onclick="st(\${x.id},'تم التسليم')">تسليم</button><button onclick="st(\${x.id},'ملغي')">إلغاء</button></div></div>\`).join(''):'مفيش طلبات لسه'}
async function st(id,s){await fetch('/api/orders/'+id+'?key='+encodeURIComponent(key),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({status:s})});load()}
const list=document.getElementById('list');load();setInterval(load,15000);
</script></html>`;
}

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    if (req.method === 'GET' && p === '/api/config') {
      const t = tenants[u.searchParams.get('t')] || tenants.lch;
      const { whatsapp, ...pub } = t;
      return send(res, 200, { ...pub, whatsapp });
    }

    if (req.method === 'POST' && p === '/api/order') {
      const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
      if (limited(ip)) return send(res, 429, { error: 'كتير أوي، حاول بعد شوية' });
      const b = await readBody(req);
      const slug = tenants[b.t] ? b.t : 'lch';
      const o = {
        name: clip(b.name, 80), phone: clip(b.phone, 20), address: clip(b.address, 300),
        items: clip(b.items, 1000), payment: clip(b.payment, 40), notes: clip(b.notes, 300)
      };
      if (!o.name || !o.items || !o.address || !/^[+\d\s-]{8,20}$/.test(o.phone))
        return send(res, 400, { error: 'بيانات ناقصة أو رقم الموبايل غلط' });
      const all = readOrders();
      const order = { id: (all.at(-1)?.id || 1000) + 1, tenant: slug, ...o, status: 'جديد', createdAt: new Date().toISOString() };
      all.push(order); writeOrders(all);
      notify(order, tenants[slug]);
      return send(res, 200, { ok: true, id: order.id });
    }

    if (p === '/api/orders' && req.method === 'GET') {
      if (!okKey(u.searchParams.get('key'))) return send(res, 401, { error: 'unauthorized' });
      return send(res, 200, readOrders());
    }
    const m = p.match(/^\/api\/orders\/(\d+)$/);
    if (m && req.method === 'POST') {
      if (!okKey(u.searchParams.get('key'))) return send(res, 401, { error: 'unauthorized' });
      const { status } = await readBody(req);
      if (!['جديد', 'تم التأكيد', 'تم التسليم', 'ملغي'].includes(status)) return send(res, 400, { error: 'bad status' });
      const all = readOrders(); const o = all.find((x) => x.id === +m[1]);
      if (!o) return send(res, 404, { error: 'not found' });
      o.status = status; writeOrders(all);
      return send(res, 200, o);
    }

    if (p === '/admin') return send(res, 200, adminPage(), 'text/html; charset=utf-8');

    // static
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const file = path.normalize(path.join(PUB, rel));
    if (!file.startsWith(PUB + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
    if (fs.existsSync(file) && fs.statSync(file).isFile())
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    return send(res, 404, 'not found', 'text/plain');
  } catch (e) {
    console.error(e.message);
    return send(res, 400, { error: 'bad request' });
  }
}).listen(PORT, () => {
  console.log(`Chat:  http://localhost:${PORT}/?t=lch`);
  console.log(`Admin: http://localhost:${PORT}/admin?key=${ADMIN_KEY}`);
});
