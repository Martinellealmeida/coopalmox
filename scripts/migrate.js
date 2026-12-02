// Cria e atualiza as tabelas no Neon (roda antes do deploy na Vercel). Sem banco configurado, não faz nada.
const { Client } = require('pg');
const { databaseUrl } = require('../api/_db');
const esquema = require('./_esquema');

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || databaseUrl();
  if (!url) { console.log('[migrate] Sem DATABASE_URL, pulando.'); return; }
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('create table if not exists migracoes (nome text primary key, aplicada_em timestamptz not null default now())');
    const { rows } = await c.query("select to_regclass('public.contas') as t");
    if (!rows[0].t) {
      await c.query(esquema.base());
      await c.query("insert into migracoes(nome) values ('001_base')");
      console.log('[migrate] Tabelas criadas.');
    } else {
      await c.query("insert into migracoes(nome) values ('001_base') on conflict do nothing");
    }
    for (const m of esquema.migracoes()) {
      const { rows: ja } = await c.query('select 1 from migracoes where nome = $1', [m.nome]);
      if (ja[0]) continue;
      await c.query('begin');
      try {
        await c.query(m.sql);
        await c.query('insert into migracoes(nome) values ($1)', [m.nome]);
        await c.query('commit');
        console.log('[migrate] Aplicada ' + m.nome);
      } catch (e) { await c.query('rollback'); throw e; }
    }
    console.log('[migrate] Banco atualizado.');
  } finally { await c.end(); }
}
main().catch((e) => { console.error('[migrate] falhou:', e.message); process.exit(1); });
