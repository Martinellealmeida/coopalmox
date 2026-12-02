// Cria as tabelas no Neon na primeira vez (roda antes do deploy na Vercel). Sem banco configurado, não faz nada.
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { databaseUrl } = require('../api/_db');

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || databaseUrl();
  if (!url) { console.log('[migrate] Sem DATABASE_URL, pulando.'); return; }
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    const { rows } = await c.query("select to_regclass('public.contas') as t");
    if (rows[0].t) { console.log('[migrate] Banco já está pronto.'); return; }
    await c.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
    console.log('[migrate] Tabelas criadas.');
  } finally { await c.end(); }
}
main().catch((e) => { console.error('[migrate] falhou:', e.message); process.exit(1); });
