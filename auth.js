// Паролі (scrypt), сесії, перевірка даних
const crypto = require('crypto');
const {promisify} = require('util');
const {q} = require('./db');
const scrypt = promisify(crypto.scrypt);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const clean = s => String(s || '').replace(/[<>&"'`\[\]]/g, '').trim().slice(0, 16);
const email = s => { s = String(s || '').trim().toLowerCase(); return s.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null; };
const goodPass = p => typeof p === 'string' && p.length >= 8 && p.length <= 100;
async function hash(p) { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + (await scrypt(p, salt, 64)).toString('hex'); }
async function verify(p, stored) {
 const [s, h] = (stored || '').split(':');
 const got = await scrypt(String(p || '').slice(0, 100), Buffer.from(s || '00', 'hex'), 64);
 return !!h && crypto.timingSafeEqual(got, Buffer.from(h, 'hex'));
}
async function newSession(userId) {
 const token = crypto.randomBytes(32).toString('hex');
 await q("INSERT INTO sessions VALUES($1,$2,now() + interval '30 days')", [sha(token), userId]);
 return token;
}
// роль і блокування щоразу читаються з бази, клієнту не довіряємо
async function userByToken(token) {
 if (typeof token !== 'string' || token.length !== 64) return null;
 const [u] = await q('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires>now() AND NOT u.blocked AND NOT u.revoked', [sha(token)]);
 return u || null;
}
const endSession = token => q('DELETE FROM sessions WHERE token=$1', [sha(String(token))]);
module.exports = {hash, verify, newSession, userByToken, endSession, clean, email, goodPass};
