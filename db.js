// PostgreSQL: користувачі та сесії
const {Pool} = require('pg');
if (!process.env.DATABASE_URL) { console.error('Не задано DATABASE_URL'); process.exit(1); }
const pool = new Pool({connectionString: process.env.DATABASE_URL, max: 5});
pool.on('error', e => console.error('db', e.message));
const q = (sql, args) => pool.query(sql, args).then(r => r.rows);
const init = () => q(`
 CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL, nick TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'player' CHECK(role IN ('player','press','developer')), blocked BOOLEAN NOT NULL DEFAULT false,
  revoked BOOLEAN NOT NULL DEFAULT false, eco JSONB, progress JSONB, version INT NOT NULL DEFAULT 0, created TIMESTAMPTZ NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires TIMESTAMPTZ NOT NULL);
 ALTER TABLE users ADD COLUMN IF NOT EXISTS eco JSONB;`);
async function tx(fn) {
 const c = await pool.connect();
 try { await c.query('BEGIN'); const out = await fn((sql, args) => c.query(sql, args).then(r => r.rows)); await c.query('COMMIT'); return out; }
 catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
module.exports = {q, init, tx};
