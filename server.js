// Сервер World of Steel: кімнати до 7 гравців. Перший у кімнаті веде бій, сервер пересилає дані.
const http = require('http');
const {WebSocketServer} = require('ws');
const MAX = 7, rooms = [];
const web = http.createServer((q, r) => r.end('World of Steel server: ' + rooms.reduce((n, x) => n + x.p.length, 0) + ' online'));
const wss = new WebSocketServer({server: web, maxPayload: 256 * 1024});
const send = (ws, o) => { if (ws.readyState === 1 && ws.bufferedAmount < 500000) ws.send(JSON.stringify(o)); };
const clean = s => String(s || '').replace(/[<>&"'`\[\]]/g, '').trim().slice(0, 16);
const roster = room => room.p.forEach((ws, i) => send(ws, {room: {you: ws.id, host: i === 0, players: room.p.map(x => ({id: x.id, nick: x.hello.nick, tag: x.hello.tag}))}}));
let next = 1;
wss.on('connection', ws => {
 let room = null, count = 0;
 setInterval(() => { count = 0; }, 1000).unref();
 ws.on('message', raw => {
  if (++count > 60) return;
  let m; try { m = JSON.parse(raw); } catch { return; }
  if (!m || typeof m !== 'object') return;
  if (m.join && !room) {
   const h = m.join;
   ws.id = next++;
   ws.hello = {id: clean(h.id), camo: h.camo | 0, mods: h.mods && typeof h.mods === 'object' ? h.mods : {}, nick: clean(h.nick) || 'Гравець', tag: clean(h.tag).slice(0, 6)};
   room = rooms.find(x => x.p.length < MAX && !x.busy);
   if (!room) rooms.push(room = {p: [], busy: false});
   room.p.push(ws); roster(room);
   return;
  }
  if (!room) return;
  const host = room.p[0];
  if (ws === host) {
   if (m.busy !== undefined) room.busy = !!m.busy;
   else if (m.who) return room.p.forEach((x, i) => send(x, i === 0 ? {guests: room.p.slice(1).map(g => Object.assign({pid: g.id}, g.hello))} : {}));
   else if (m.to) { const x = room.p.find(p => p.id === m.to); if (x) send(x, m.data); }
   else if (m.snap) room.p.slice(1).forEach(x => send(x, {snap: m.snap}));
  } else if (m.input) send(host, {input: m.input, from: ws.id});
 });
 ws.on('close', () => {
  if (!room) return;
  const i = room.p.indexOf(ws); room.p.splice(i, 1);
  if (i === 0) { room.p.forEach(x => { send(x, {closed: true}); x.close(); }); room.p = []; }
  if (!room.p.length) rooms.splice(rooms.indexOf(room), 1); else roster(room);
 });
});
web.listen(process.env.PORT || 8080);
