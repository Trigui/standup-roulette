// Standup Roulette server: static files + WebSocket sessions kept in memory only.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const SPIN_MS = 4100;                 // must match the wheel animation in the page
const IDLE_MS = 2 * 60 * 60 * 1000;   // delete sessions after 2 hours of inactivity
const GRACE_MS = 60 * 1000;           // a dropped connection keeps its seat this long (page reload, phone sleep)
const MAX_SESSIONS = 200, MAX_PEOPLE = 30;
const sessions = new Map();           // code -> session

// Only these files are served (no path traversal possible).
const FILES = {
  '/': ['public/standup.html', 'text/html; charset=utf-8'],
  '/qrcode.js': ['node_modules/qrcode-generator/qrcode.js', 'text/javascript'],
};

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.end('ok'); return; }
  const f = FILES[url];
  if (!f) { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(path.join(__dirname, f[0]), (err, data) => {
    if (err) { res.writeHead(500); res.end('File missing. Did you run npm install?'); return; }
    res.writeHead(200, { 'Content-Type': f[1] });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 2048 });

// ---------- Helpers ----------
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters
function newCode() {
  let code;
  do { code = Array.from({ length: 6 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join(''); }
  while (sessions.has(code));
  return code;
}
const cleanName = n => String(n || '').trim().replace(/\s+/g, ' ').slice(0, 30);
function uniqueName(s, name) {
  let n = name, i = 2;
  while (s.people.some(p => p.name.toLowerCase() === n.toLowerCase())) n = `${name} ${i++}`;
  return n;
}
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

// The server is the single source of truth. Every change is broadcast as a full state.
function broadcast(s) {
  s.last = Date.now();
  const host = s.people.find(p => p.token === s.host);
  const base = {
    type: 'state', code: s.code, now: Date.now(),
    participants: s.people.map(p => ({ name: p.name, spoken: p.spoken, online: !!p.ws })),
    current: s.current, spin: s.spin, timer: s.timer, host: host ? host.name : null,
  };
  s.people.forEach(p => send(p.ws, { ...base, you: { name: p.name, isHost: p.token === s.host } }));
}

// Remove someone from a session. If the host goes, the next person becomes host.
function removePerson(s, p) {
  s.people = s.people.filter(x => x !== p);
  if (p.ws) p.ws.ctx = null;
  if (s.current === p.name) s.current = null;
  if (!s.people.length) { sessions.delete(s.code); return; }
  if (s.host === p.token) s.host = (s.people.find(x => x.ws) || s.people[0]).token;
  broadcast(s);
}

function attach(s, ws, token, name) {
  let p = s.people.find(x => x.token === token);
  if (p) {                                   // reconnect: same token takes its seat back
    if (p.ws && p.ws !== ws) p.ws.close();
    p.ws = ws; p.offlineSince = 0;
  } else {
    if (s.people.length >= MAX_PEOPLE) return send(ws, { type: 'error', message: 'Session is full.' });
    p = { token, name: uniqueName(s, name), spoken: false, ws, offlineSince: 0 };
    s.people.push(p);
  }
  ws.ctx = { s, p };
  broadcast(s);
}

// ---------- Messages ----------
wss.on('connection', ws => {
  ws.ctx = null;
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.type !== 'string') return;

    if (m.type === 'ping') return;

    if (m.type === 'create' || m.type === 'join') {
      const token = String(m.token || '');
      const name = cleanName(m.name);
      if (token.length < 8 || token.length > 64 || !name) return send(ws, { type: 'error', message: 'Enter a name first.' });
      if (m.type === 'create') {
        if (sessions.size >= MAX_SESSIONS) return send(ws, { type: 'error', message: 'Server is busy. Try again later.' });
        const s = { code: newCode(), host: token, people: [], current: null, spin: null, spinCount: 0, spinEnd: 0, last: Date.now(),
          timer: { durationMs: 120000, running: false, endTs: 0, leftMs: 120000 } };
        sessions.set(s.code, s);
        return attach(s, ws, token, name);
      }
      const s = sessions.get(String(m.code || '').toUpperCase().trim());
      if (!s) return send(ws, { type: 'error', message: 'Session not found.', fatal: true });
      return attach(s, ws, token, name);
    }

    if (!ws.ctx) return;
    const { s, p } = ws.ctx;
    if (m.type === 'leave') return removePerson(s, p);   // explicit leave: gone from the list right away
    if (p.token !== s.host) return;          // everything below is host only
    const now = Date.now(), t = s.timer;

    if (m.type === 'spin') {
      if (now < s.spinEnd) return;
      const open = s.people.map((x, i) => i).filter(i => !s.people[i].spoken && s.people[i].ws);
      if (!open.length) return send(ws, { type: 'error', message: 'Everyone has spoken. Start a new round.' });
      const index = open[crypto.randomInt(open.length)];
      s.people[index].spoken = true;
      s.current = s.people[index].name;
      s.spin = { id: ++s.spinCount, index };
      s.spinEnd = now + SPIN_MS;
      s.timer = { durationMs: t.durationMs, running: true, endTs: now + SPIN_MS + t.durationMs, leftMs: t.durationMs };
    } else if (m.type === 'timer') {
      if (m.action === 'start' && !t.running && t.leftMs > 0) { t.running = true; t.endTs = now + t.leftMs; }
      else if (m.action === 'pause' && t.running) { t.leftMs = Math.min(t.durationMs, Math.max(0, t.endTs - now)); t.running = false; }
      else if (m.action === 'reset') {
        const min = Number(m.minutes);
        if (min >= 1 && min <= 30) t.durationMs = Math.round(min) * 60000;
        t.running = false; t.leftMs = t.durationMs;
      } else return;
    } else if (m.type === 'reset_round') {
      s.people.forEach(x => { x.spoken = false; });
      s.current = null;
      s.timer = { durationMs: t.durationMs, running: false, endTs: 0, leftMs: t.durationMs };
    } else return;
    broadcast(s);
  });

  ws.on('close', () => {
    if (!ws.ctx) return;
    const { s, p } = ws.ctx;
    if (p.ws === ws) { p.ws = null; p.offlineSince = Date.now(); broadcast(s); }
  });
});

// People whose connection dropped and did not come back within the grace period are removed.
setInterval(() => {
  const now = Date.now();
  for (const s of [...sessions.values()]) {
    s.people.filter(p => !p.ws && now - p.offlineSince > GRACE_MS).forEach(p => removePerson(s, p));
  }
}, 10 * 1000).unref();

// Remove idle sessions.
setInterval(() => {
  const now = Date.now();
  for (const [code, s] of sessions) {
    if (now - s.last > IDLE_MS) { s.people.forEach(p => p.ws && p.ws.close()); sessions.delete(code); }
  }
}, 10 * 60 * 1000).unref();

server.listen(PORT, () => console.log(`Standup Roulette on http://localhost:${PORT}`));
