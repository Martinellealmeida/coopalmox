// Acesso ao Postgres do Neon (ou a um Postgres embutido nos testes).
const URL_VARS = ['DATABASE_URL', 'POSTGRES_URL', 'STORAGE_URL'];

function databaseUrl() {
  for (const k of URL_VARS) if (process.env[k]) return process.env[k];
  const achada = Object.entries(process.env).find(([k, v]) => k.endsWith('_URL') && /^postgres/.test(v || ''));
  return achada ? achada[1] : undefined;
}

let driver;
function getDriver() {
  if (driver) return driver;
  if (globalThis.__alxPglite) {
    // testes: instância PGlite injetada por scripts/teste.js
    const pg = globalThis.__alxPglite;
    driver = {
      async owner(text, params) { return (await pg.query(text, params)).rows; },
      async tx(queries) {
        const out = [];
        await pg.transaction(async (t) => { for (const [q, p] of queries) out.push((await t.query(q, p)).rows); });
        return out;
      },
    };
    return driver;
  }
  const url = databaseUrl();
  if (!url) throw new Error('Banco não configurado: conecte o Neon ao projeto na Vercel (Storage > Neon).');
  const { neon } = require('@neondatabase/serverless');
  const sql = neon(url);
  driver = {
    owner: (text, params = []) => sql.query(text, params),
    tx: (queries) => sql.transaction((t) => queries.map(([q, p]) => t.query(q, p || []))),
  };
  return driver;
}

// consulta com todos os poderes do dono (só para cadastro e login)
const owner = (text, params = []) => getDriver().owner(text, params);

// consulta em nome de um usuário: o papel "authenticated" e as regras de linha (RLS) valem
async function asUser(uid, text, params = []) {
  const r = await getDriver().tx([
    ["select set_config('app.uid', $1, true)", [uid]],
    ['set local role authenticated', []],
    [text, params],
  ]);
  return r[2];
}

// várias consultas do dono numa transação só (tudo ou nada)
const tx = (queries) => getDriver().tx(queries);

module.exports = { owner, tx, asUser, databaseUrl };
