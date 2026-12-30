// Економіка гравця: усе рахується тільки тут, у транзакціях PostgreSQL
const crypto = require('crypto');
const {tx} = require('./db');
const CATALOG = require('./catalog.json');
const byId = new Map(CATALOG.map(t => [t.id, t]));
const RESEARCH = [0,0,300,1200,4000,9000,18000,32000,55000,80000,95000,120000];
const PRICE = [0,2000,8000,25000,70000,150000,300000,600000,900000,1400000,2500000,4000000];
const MODULES = {gun:1, turret:.8, engine:.7, tracks:.6, radio:.4};
const SLOT_GOLD = 300, MIN_BATTLE = +(process.env.MIN_BATTLE_SECONDS ?? 20);
const STARTERS = ['lt','ht','ltM'].map(l => CATALOG.find(t => t.line === l && t.tier === 1).id);
const newTank = () => ({xp:0, mods:{}});
const start = () => ({gold:50000, silver:50000, freeXp:100000, slots:5, tanks:Object.fromEntries(STARTERS.map(i => [i, newTank()])), researched:[...STARTERS], battle:null});
const modCost = (t, m) => ({xp: Math.round(Math.max(100, RESEARCH[t.tier]*.3)*MODULES[m]), silver: Math.round(PRICE[t.tier]*.2*MODULES[m])});
const view = e => ({gold:e.gold, silver:e.silver, freeXp:e.freeXp, slots:e.slots, tanks:e.tanks, researched:e.researched});
const catalog = CATALOG.map(t => Object.assign({}, t, {xp:RESEARCH[t.tier], price:PRICE[t.tier], modules:Object.fromEntries(Object.keys(MODULES).map(m => [m, modCost(t, m)]))}));
const fail = msg => { throw [400, msg]; };

function payXp(e, src, cost) {
 const own = e.tanks[src] ? e.tanks[src].xp : 0;
 if (own + e.freeXp < cost) fail(`Недостатньо досвіду: треба ${cost}, є ${own + e.freeXp}`);
 const fromTank = Math.min(own, cost); if (fromTank) e.tanks[src].xp -= fromTank; e.freeXp -= cost - fromTank;
}
function paySilver(e, cost) { if (e.silver < cost) fail(`Недостатньо срібла: треба ${cost}, є ${e.silver}`); e.silver -= cost; }

function act(e, b) {
 if (b.action === 'slot') { if (e.gold < SLOT_GOLD) fail('Недостатньо золота'); if (e.slots >= 100) fail('Максимум слотів'); e.gold -= SLOT_GOLD; e.slots++; return 'Слот куплено'; }
 const t = byId.get(String(b.tank)); if (!t) fail('Невідомий танк');
 const own = Object.hasOwn(e.tanks, t.id) ? e.tanks[t.id] : null, has = e.researched.includes(t.id);
 if (b.action === 'research') {
  if (has) fail('Вже досліджено');
  if (t.prev && !e.researched.includes(t.prev)) fail('Спочатку досліди попередній танк');
  payXp(e, t.prev, RESEARCH[t.tier]); e.researched.push(t.id); return 'Досліджено: ' + t.name;
 }
 if (b.action === 'buy') {
  if (own) fail('Цей танк уже в ангарі'); if (!has) fail('Танк не досліджений');
  if (Object.keys(e.tanks).length >= e.slots) fail('Немає вільного слота в ангарі');
  paySilver(e, PRICE[t.tier]); e.tanks[t.id] = newTank(); return 'Куплено: ' + t.name;
 }
 if (!own) fail('Танка немає в ангарі');
 if (b.action === 'sell') {
  if (Object.keys(e.tanks).length < 2) fail('Не можна продати останній танк');
  let back = PRICE[t.tier]/2; for (const m in own.mods) if (own.mods[m].bought) back += modCost(t, m).silver/2;
  e.silver += Math.round(back); e.freeXp += 0; e.xpBank = e.xpBank || {}; e.xpBank[t.id] = own.xp; delete e.tanks[t.id]; return `Продано ${t.name}: +${Math.round(back)} срібла`;
 }
 const m = String(b.module); if (!Object.hasOwn(MODULES, m)) fail('Невідомий модуль');
 const s = own.mods[m] || (own.mods[m] = {}), c = modCost(t, m);
 if (b.action === 'mresearch') { if (s.researched) fail('Вже досліджено'); payXp(e, t.id, c.xp); s.researched = true; return 'Модуль досліджено'; }
 if (b.action === 'mbuy') { if (!s.researched) fail('Спочатку досліди модуль'); if (s.bought) fail('Вже куплено'); paySilver(e, c.silver); s.bought = s.on = true; return 'Модуль куплено та встановлено'; }
 if (!s.bought) fail('Модуль не куплений');
 if (b.action === 'install') { s.on = true; return 'Модуль встановлено'; }
 if (b.action === 'remove') { s.on = false; return 'Модуль знято'; }
 if (b.action === 'msell') { s.bought = s.on = false; e.silver += Math.round(c.silver/2); return `Модуль продано: +${Math.round(c.silver/2)} срібла`; }
 fail('Невідома дія');
}
// відновлюємо досвід, якщо проданий танк купили знову
function restoreXp(e) { for (const id in e.tanks) if (e.xpBank && e.xpBank[id]) { e.tanks[id].xp += e.xpBank[id]; delete e.xpBank[id]; } }

function battleStart(e, b) {
 if (!Object.hasOwn(e.tanks, String(b.tank))) fail('Танка немає в ангарі');
 e.battle = {id: crypto.randomBytes(12).toString('hex'), tank: String(b.tank), at: Date.now()};
 return {battle: e.battle.id};
}
// результат присилає клієнт, тому: одноразовий квиток, мінімальна тривалість і стелі значень
function battleEnd(e, b) {
 const k = e.battle; if (!k || k.id !== b.battle) fail('Цей бій уже зараховано');
 e.battle = null;
 const sec = (Date.now() - k.at)/1000, t = byId.get(k.tank);
 if (sec < MIN_BATTLE || !e.tanks[k.tank]) return {xp:0, silver:0, freeXp:0};
 const num = (v, max) => Math.max(0, Math.min(max, Math.round(+v) || 0));
 const dmg = num(b.damage, 600*t.tier + 500), kills = num(b.kills, 15), blocked = num(b.blocked, 20000), win = b.win === true ? 1 : 0;
 const xp = Math.round((100 + dmg*.5 + kills*100 + blocked*.1)*(win ? 1.5 : 1));
 const silver = Math.round((2000 + dmg*3 + kills*600)*(1 + t.tier*.15)*(win ? 1.4 : 1)), freeXp = Math.round(xp*.05);
 e.tanks[k.tank].xp += xp; e.freeXp += freeXp; e.silver += silver;
 return {xp, silver, freeXp};
}

async function route(path, body, user) {
 if (user.role !== 'player') { if (path === 'GET /api/eco') return {full: true}; throw [400, 'Економіка лише для гравців']; }
 return tx(async q => {
  const [row] = await q('SELECT eco FROM users WHERE id=$1 FOR UPDATE', [user.id]);
  const e = row.eco || start(); // стартовий набір видається рівно один раз
  let out = {};
  if (path === 'POST /api/eco') out.message = act(e, body);
  else if (path === 'POST /api/battle/start') out = battleStart(e, body);
  else if (path === 'POST /api/battle/end') out.reward = battleEnd(e, body);
  else if (path !== 'GET /api/eco') throw [404, 'Не знайдено'];
  restoreXp(e);
  await q('UPDATE users SET eco=$1 WHERE id=$2', [e, user.id]);
  out.eco = view(e); if (path === 'GET /api/eco') out.catalog = catalog;
  return out;
 });
}
module.exports = {route};
