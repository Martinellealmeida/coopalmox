// Ponte entre a tela e o banco: cada chamada roda como o usuário logado, com as regras (RLS) do banco.
const { asUser, owner } = require('./_db');
const A = require('./_auth');

const TABELAS = ['setores', 'usuarios', 'gestor_setores', 'itens', 'requisicoes', 'requisicao_itens', 'requisicao_historico', 'movimentacoes', 'auditoria', 'categorias'];
const FUNCOES = ['criar_requisicao', 'decidir_requisicao', 'cancelar_requisicao', 'atender_requisicao', 'encerrar_requisicao', 'registrar_entrada', 'ajustar_inventario', 'auditar', 'proximo_codigo'];
const ID = /^[a-z_][a-z0-9_]*$/;
const ok = (n) => typeof n === 'string' && ID.test(n);

async function corpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let t = '';
  for await (const c of req) t += c;
  try { return JSON.parse(t || '{}'); } catch { return {}; }
}

const valor = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);

function montar(b) {
  const t = b.table;
  if (b.op !== 'rpc' && !TABELAS.includes(t)) throw new Erro('Tabela inválida.');
  const p = [];
  const ph = (v) => { p.push(valor(v)); return '$' + p.length; };
  const onde = () => {
    if (!b.eq) throw new Erro('Filtro obrigatório.');
    if (!ok(b.eq[0])) throw new Erro('Coluna inválida.');
    return ` where ${b.eq[0]} = ${ph(b.eq[1])}`;
  };
  switch (b.op) {
    case 'select': {
      let q = `select * from ${t}`;
      if (b.order) { if (!ok(b.order.col)) throw new Erro('Coluna inválida.'); q += ` order by ${b.order.col} ${b.order.asc === false ? 'desc' : 'asc'}`; }
      if (b.limit) q += ` limit ${Math.min(Math.max(parseInt(b.limit, 10) || 0, 1), 10000)}`;
      return [q, p];
    }
    case 'insert': {
      const rows = Array.isArray(b.values) ? b.values : [b.values];
      if (!rows.length || !rows[0]) throw new Erro('Nada para gravar.');
      const cols = Object.keys(rows[0]);
      if (!cols.length || !cols.every(ok)) throw new Erro('Coluna inválida.');
      const vals = rows.map((r) => '(' + cols.map((c) => ph(r[c])).join(',') + ')').join(',');
      return [`insert into ${t} (${cols.join(',')}) values ${vals} returning *`, p];
    }
    case 'update': {
      const cols = Object.keys(b.values || {});
      if (!cols.length || !cols.every(ok)) throw new Erro('Coluna inválida.');
      const set = cols.map((c) => `${c} = ${ph(b.values[c])}`).join(',');
      return [`update ${t} set ${set}${onde()} returning *`, p];
    }
    case 'delete':
      return [`delete from ${t}${onde()} returning *`, p];
    case 'rpc': {
      if (!FUNCOES.includes(b.fn)) throw new Erro('Função inválida.');
      const args = Object.entries(b.args || {});
      if (!args.every(([k]) => ok(k))) throw new Erro('Argumento inválido.');
      return [`select ${b.fn}(${args.map(([k, v]) => `${k} => ${ph(v)}`).join(', ')}) as r`, p];
    }
    default: throw new Erro('Operação inválida.');
  }
}

class Erro extends Error {}

function traduzir(e) {
  const m = String(e.message || '');
  if (/row-level security|permission denied/i.test(m)) return 'Você não tem permissão para esta operação.';
  if (/duplicate key.*codigo/.test(m)) return 'duplicate key codigo';
  return m;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const falha = (s, message) => res.status(s).json({ error: { message } });
  if (req.method !== 'POST') return falha(405, 'Método não permitido.');
  if (!String(req.headers['content-type'] || '').includes('application/json')) return falha(415, 'Requisição inválida.');
  const uid = A.sessao(req);
  if (!uid) return falha(401, 'Sessão expirada. Entre de novo.');
  try {
    // senha inicial ou redefinida pelo administrador: nada funciona até a pessoa trocar
    const c = await owner('select trocar_senha from contas where id = $1', [uid]);
    if (!c[0]) return falha(401, 'Sessão expirada. Entre de novo.');
    if (c[0].trocar_senha) return falha(403, 'Troque sua senha para continuar.');
    const b = await corpo(req);
    const [q, p] = montar(b);
    const rows = await asUser(uid, q, p);
    return res.json({ data: b.op === 'rpc' ? (rows[0] ? rows[0].r : null) : rows });
  } catch (e) {
    if (!(e instanceof Erro)) console.error('[db]', e.message);
    return falha(400, traduzir(e));
  }
};
