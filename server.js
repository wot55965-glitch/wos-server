// Сервер World of Steel: акаунти, прогрес, адмін-панель, онлайн-кімнати
const http = require('http');
const fs = require('fs');
const path = require('path');
const {WebSocketServer} = require('ws');
const {q, init} = require('./db');
const A = require('./auth');
const E = require('./eco');
const MAX = 7, rooms = [], live = new Map(); // userId -> Set(ws)
const send = (ws, o) => { if (ws.readyState === 1 && ws.bufferedAmount < 500000) ws.send(JSON.stringify(o)); };
function kick(userId, reason) { for (const ws of live.get(userId) || []) { send(ws, {kicked: reason}); ws.close(); } }
async function cut(userId, reason) { await q('DELETE FROM sessions WHERE user_id=$1', [userId]); kick(userId, reason); }
const me = u => ({id: u.id, email: u.email, nick: u.nick, role: u.role, version: u.version});

const hits = new Map();
function limit(key, max, minutes) {
 const now = Date.now(); let h = hits.get(key);
 if (!h || h.until < now) hits.set(key, h = {n: 0, until: now + minutes*60000});
 if (++h.n > max) throw [429, 'Забагато спроб. Зачекай кілька хвилин'];
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.until < now) hits.delete(k); q('DELETE FROM sessions WHERE expires<now()').catch(() => {}); }, 600000).unref();

async function api(route, b, user, token, ip) {
 if (route === 'POST /api/register') {
  limit('reg' + ip, 10, 60);
  const mail = A.email(b.email), nick = A.clean(b.nick);
  if (!mail || !A.goodPass(b.password) || nick.length < 3) throw [400, 'Потрібні email, нік від 3 символів і пароль від 8 символів'];
  // роль із запиту ігнорується: реєстрація створює тільки гравця
  const [u] = await q('INSERT INTO users(email,pass,nick) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING *', [mail, await A.hash(b.password), nick]);
  if (!u) throw [409, 'Такий email уже зареєстрований'];
  return {token: await A.newSession(u.id), user: me(u)};
 }
 if (route === 'POST /api/login') {
  const mail = A.email(b.email); limit('log' + ip, 30, 15); limit('mail' + mail, 10, 15);
  const [u] = await q('SELECT * FROM users WHERE email=$1', [mail]);
  if (!(await A.verify(b.password, u && u.pass)) || u.revoked) throw [401, 'Невірний email або пароль, або доступ закрито'];
  if (u.blocked) throw [403, 'Акаунт заблоковано'];
  return {token: await A.newSession(u.id), user: me(u)};
 }
 if (!user) throw [401, 'Сесія недійсна'];
 if (route === 'POST /api/logout') { await A.endSession(token); return {}; }
 if (route === 'GET /api/me') return {user: me(user)};
 if (route === 'GET /api/progress') return {data: user.progress, version: user.version};
 if (route === 'PUT /api/progress') {
  if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) throw [400, 'Немає даних'];
  const [r] = await q('UPDATE users SET progress=$1, version=version+1 WHERE id=$2 AND version=$3 RETURNING version', [b.data, user.id, b.base | 0]);
  if (!r) throw [409, 'На сервері новіший прогрес'];
  return {version: r.version};
 }

 if (/ \/api\/(eco|battle)/.test(route)) return E.route(route, b, user);

 // ----- лише розробники -----
 if (!route.includes('/api/admin/')) throw [404, 'Не знайдено'];
 if (user.role !== 'developer') throw [403, 'Тільки для розробників'];
 if (route === 'GET /api/admin/users') return {users: await q('SELECT id,email,nick,role,blocked,revoked,created FROM users ORDER BY id DESC LIMIT 500')};
 if (route === 'POST /api/admin/press') { // новий Press-акаунт
  const mail = A.email(b.email), nick = A.clean(b.nick);
  if (!mail || !A.goodPass(b.password) || nick.length < 3) throw [400, 'Перевір email, нік і пароль (від 8 символів)'];
  const [u] = await q("INSERT INTO users(email,pass,nick,role) VALUES($1,$2,$3,'press') ON CONFLICT(email) DO NOTHING RETURNING id", [mail, await A.hash(b.password), nick]);
  if (!u) throw [409, 'Email зайнятий: скористайся «Видати Press»'];
  return {};
 }
 if (route !== 'POST /api/admin/action') throw [404, 'Не знайдено'];
 const [t] = await q('SELECT * FROM users WHERE id=$1', [b.id | 0]);
 if (!t) throw [404, 'Гравця не знайдено'];
 if (t.id === user.id) throw [400, 'Свій акаунт тут змінювати не можна'];
 const pass = async () => { if (!A.goodPass(b.password)) throw [400, 'Потрібен новий пароль від 8 символів']; return A.hash(b.password); };
 if (b.action === 'grant') { // Press із новим паролем: нове рішення розробника
  await q("UPDATE users SET role='press', pass=$1, revoked=false WHERE id=$2", [await pass(), t.id]); await cut(t.id, 'Тобі видано Press. Увійди з новим паролем');
 } else if (b.action === 'revoke') {
  if (t.role !== 'press') throw [400, 'Це не Press-акаунт'];
  await q("UPDATE users SET role='player', pass='', revoked=true WHERE id=$1", [t.id]); await cut(t.id, 'Press-доступ відкликано');
 } else if (b.action === 'role') {
  if (!['player', 'developer'].includes(b.role)) throw [400, 'Press видається лише кнопкою «Видати Press»'];
  if (t.role === 'press' || t.revoked) throw [400, 'Спочатку відклич Press, а потім скинь пароль'];
  await q('UPDATE users SET role=$1 WHERE id=$2', [b.role, t.id]); await cut(t.id, 'Твою роль змінено. Увійди знову');
 } else if (b.action === 'block' || b.action === 'unblock') {
  await q('UPDATE users SET blocked=$1 WHERE id=$2', [b.action === 'block', t.id]); if (b.action === 'block') await cut(t.id, 'Акаунт заблоковано');
 } else if (b.action === 'password') {
  await q('UPDATE users SET pass=$1, revoked=false WHERE id=$2', [await pass(), t.id]); await cut(t.id, 'Пароль змінено. Увійди знову');
 } else throw [400, 'Невідома дія'];
 return {};
}

const web = http.createServer((req, res) => {
 res.setHeader('Access-Control-Allow-Origin', '*'); // без cookies: доступ лише з токеном
 res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
 res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT');
 res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Cache-Control', 'no-store');
 const url = req.url.split('?')[0];
 if (req.method === 'OPTIONS') return res.writeHead(204).end();
 if (url === '/admin') return res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end(fs.readFileSync(path.join(__dirname, 'admin.html')));
 if (!url.startsWith('/api/')) return res.end('World of Steel server');
 let body = '', size = 0;
 req.on('data', d => { size += d.length; if (size > 2e6) req.destroy(); else body += d; });
 req.on('end', async () => {
  const reply = (code, o) => res.writeHead(code, {'Content-Type': 'application/json'}).end(JSON.stringify(o));
  try {
   const token = (req.headers.authorization || '').replace(/^Bearer /, '');
   const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
   reply(200, await api(req.method + ' ' + url, body ? JSON.parse(body) || {} : {}, await A.userByToken(token), token, ip));
  } catch (e) {
   if (Array.isArray(e)) return reply(e[0], {error: e[1]});
   if (e instanceof SyntaxError) return reply(400, {error: 'Поганий запит'});
   console.error(e.message); reply(500, {error: 'Помилка сервера'});
  }
 });
});

const wss = new WebSocketServer({server: web, maxPayload: 256*1024});
const roster = room => room.p.forEach((ws, i) => send(ws, {room: {you: ws.id, host: i === 0, players: room.p.map(x => ({id: x.id, nick: x.hello.nick, tag: x.hello.tag}))}}));
const tankFor = (user, id) => id === 'press1' && user.role !== 'press' ? 'zubr' : A.clean(id);
let next = 1;
wss.on('connection', ws => {
 let room = null, count = 0, chain = Promise.resolve();
 const tick = setInterval(() => { count = 0; }, 1000);
 const handle = async m => {
  if (!m || typeof m !== 'object') return;
  if (m.auth !== undefined) {
   const u = await A.userByToken(m.auth);
   if (!u) { send(ws, {kicked: 'Сесія недійсна. Увійди знову'}); return ws.close(); }
   ws.user = u; if (!live.has(u.id)) live.set(u.id, new Set()); live.get(u.id).add(ws); return;
  }
  if (!ws.user) return;
  if (m.join && !room) {
   const h = m.join, press = ws.user.role === 'press', tag = A.clean(h.tag).slice(0, 6);
   ws.id = next++;
   ws.hello = {id: tankFor(ws.user, h.id), camo: h.camo | 0, mods: h.mods && typeof h.mods === 'object' ? h.mods : {}, nick: ws.user.nick, tag: press ? 'PRESS' : tag.toUpperCase() === 'PRESS' ? '' : tag};
   room = rooms.find(x => x.p.length < MAX && !x.busy);
   if (!room) rooms.push(room = {p: [], busy: false});
   room.p.push(ws); return roster(room);
  }
  if (!room) return;
  const host = room.p[0];
  if (ws === host) {
   if (m.busy !== undefined) room.busy = !!m.busy;
   else if (m.who) send(ws, {guests: room.p.slice(1).map(g => Object.assign({}, g.hello, {pid: g.id}))});
   else if (m.to) { const x = room.p.find(p => p.id === m.to); if (x) send(x, m.data); }
   else if (m.snap) room.p.slice(1).forEach(x => send(x, {snap: m.snap}));
  } else if (m.input) {
   if (m.input.tank) m.input.tank = Object.assign({}, m.input.tank, {id: tankFor(ws.user, m.input.tank.id), nick: ws.hello.nick, tag: ws.hello.tag});
   send(host, {input: m.input, from: ws.id});
  }
 };
 ws.on('message', raw => {
  if (++count > 60) return;
  let m; try { m = JSON.parse(raw); } catch { return; }
  chain = chain.then(() => handle(m)).catch(e => console.error('ws', e.message));
 });
 ws.on('close', () => {
  clearInterval(tick);
  if (ws.user) { const s = live.get(ws.user.id); if (s) { s.delete(ws); if (!s.size) live.delete(ws.user.id); } }
  if (!room) return;
  const i = room.p.indexOf(ws); if (i < 0) return; room.p.splice(i, 1);
  if (i === 0) { const rest = room.p; room.p = []; rest.forEach(x => { send(x, {closed: true}); x.close(); }); }
  if (!room.p.length) { const k = rooms.indexOf(room); if (k >= 0) rooms.splice(k, 1); } else roster(room);
 });
});

(async () => {
 await init();
 const mail = A.email(process.env.ADMIN_EMAIL), pw = process.env.ADMIN_PASSWORD;
 if (mail && A.goodPass(pw)) await q("INSERT INTO users(email,pass,nick,role) VALUES($1,$2,'Developer','developer') ON CONFLICT(email) DO NOTHING", [mail, await A.hash(pw)]);
 web.listen(process.env.PORT || 8080, () => console.log('World of Steel server ready'));
})().catch(e => { console.error(e.message); process.exit(1); });
