const crypto = require('crypto');
const { owner, tx } = require('./_db');
const A = require('./_auth');

const EMAIL = /^\S+@\S+\.\S+$/;
const PERFIS = ['solicitante', 'gestor', 'almoxarife', 'admin'];

// sistema interno: o cadastro pela tela de entrada só existe enquanto o banco não tem nenhuma conta
// (para criar o primeiro administrador). Depois disso, só um administrador cria contas.
async function primeiroAcesso() {
  const r = await owner('select not exists(select 1 from contas) as vazio');
  return !!(r[0] && r[0].vazio);
}

async function adminLogado(req) {
  const uid = A.sessao(req);
  if (!uid) return null;
  const r = await owner("select 1 from usuarios where id = $1 and ativo and perfil = 'admin'", [uid]);
  return r[0] ? uid : null;
}

async function corpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let t = '';
  for await (const c of req) t += c;
  try { return JSON.parse(t || '{}'); } catch { return {}; }
}

function erro(res, status, message) { res.status(status).json({ error: { message } }); }

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return erro(res, 405, 'Método não permitido.');
  if (!String(req.headers['content-type'] || '').includes('application/json')) return erro(res, 415, 'Requisição inválida.');
  const b = await corpo(req);
  try {
    switch (b.action) {
      case 'session': {
        const uid = A.sessao(req);
        if (!uid) return res.json({ user: null, primeiro_acesso: await primeiroAcesso() });
        const r = await owner('select id, email, trocar_senha from contas where id = $1', [uid]);
        return res.json({ user: r[0] || null });
      }
      case 'signin': {
        const email = String(b.email || '').trim().toLowerCase();
        const r = await owner('select id, email, senha_hash, trocar_senha from contas where email = $1', [email]);
        if (!r[0] || !A.conferirSenha(String(b.password || ''), r[0].senha_hash)) return erro(res, 400, 'E-mail ou senha incorretos.');
        A.abrirSessao(res, r[0].id);
        return res.json({ user: { id: r[0].id, email: r[0].email, trocar_senha: r[0].trocar_senha } });
      }
      case 'signup': {
        if (!(await primeiroAcesso())) return erro(res, 403, 'O cadastro pela tela de entrada está desativado. Peça ao administrador para criar seu acesso.');
        const email = String(b.email || '').trim().toLowerCase();
        const nome = String(b.nome || '').trim();
        const senha = String(b.password || '');
        if (!EMAIL.test(email)) return erro(res, 400, 'Informe um e-mail válido.');
        if (nome.length < 3) return erro(res, 400, 'Informe seu nome completo.');
        if (senha.length < 8) return erro(res, 400, 'A senha precisa ter pelo menos 8 caracteres.');
        const ja = await owner('select 1 from contas where email = $1', [email]);
        if (ja[0]) return erro(res, 400, 'Este e-mail já tem conta. Use Entrar.');
        const r = await owner('insert into contas(email, nome, senha_hash) values ($1,$2,$3) returning id, email', [email, nome, A.hashSenha(senha)]);
        A.abrirSessao(res, r[0].id);
        return res.json({ user: r[0] });
      }
      case 'signout':
        A.fecharSessao(res);
        return res.json({ ok: true });
      case 'password': {
        const uid = A.sessao(req);
        if (!uid) return erro(res, 401, 'Sessão expirada. Entre de novo.');
        const senha = String(b.password || '');
        if (senha.length < 8) return erro(res, 400, 'A senha precisa ter pelo menos 8 caracteres.');
        const atual = await owner('select senha_hash from contas where id = $1', [uid]);
        if (!atual[0]) return erro(res, 401, 'Sessão expirada. Entre de novo.');
        if (A.conferirSenha(senha, atual[0].senha_hash)) return erro(res, 400, 'A nova senha precisa ser diferente da atual.');
        await owner('update contas set senha_hash = $1, trocar_senha = false where id = $2', [A.hashSenha(senha), uid]);
        return res.json({ ok: true });
      }
      case 'criar_usuario': {
        // administrador cria a conta de outra pessoa na guia Usuários, já com perfil e setor
        const uid = await adminLogado(req);
        if (!uid) return erro(res, 403, 'Só administradores criam usuários.');
        const email = String(b.email || '').trim().toLowerCase();
        const nome = String(b.nome || '').trim();
        const senha = String(b.password || '');
        const perfil = String(b.perfil || '');
        const setor = Number(b.setor_id);
        const ativo = b.ativo !== false;
        const gerencia = perfil === 'gestor' && Array.isArray(b.gerencia) ? [...new Set(b.gerencia.map(Number))] : [];
        if (nome.length < 3) return erro(res, 400, 'Informe o nome completo.');
        if (!EMAIL.test(email)) return erro(res, 400, 'Informe um e-mail válido.');
        if (senha.length < 8) return erro(res, 400, 'A senha inicial precisa ter pelo menos 8 caracteres.');
        if (!PERFIS.includes(perfil)) return erro(res, 400, 'Escolha um perfil válido.');
        const ids = [setor, ...gerencia];
        if (!ids.every(Number.isInteger)) return erro(res, 400, 'Escolha um setor válido.');
        const achados = await owner('select count(*)::int as n from setores where id = any($1::int[])', [[...new Set(ids)]]);
        if (achados[0].n !== new Set(ids).size) return erro(res, 400, 'Escolha um setor válido.');
        if (perfil === 'gestor' && !gerencia.length) return erro(res, 400, 'Marque ao menos um setor que o gestor aprova.');
        const ja = await owner('select 1 from contas where email = $1', [email]);
        if (ja[0]) return erro(res, 400, 'Este e-mail já tem conta.');
        const id = crypto.randomUUID();
        await tx([
          ['insert into contas(id, email, nome, senha_hash, trocar_senha) values ($1,$2,$3,$4,true)', [id, email, nome, A.hashSenha(senha)]],
          ['update usuarios set perfil = $2::perfil_t, setor_id = $3, ativo = $4 where id = $1', [id, perfil, setor, ativo]],
          ['insert into gestor_setores(usuario_id, setor_id) select $1, unnest($2::int[])', [id, gerencia]],
          ["insert into auditoria(usuario_id, acao, detalhe) values ($1, 'Usuário criado', $2)", [uid, `${nome} · ${email} · perfil ${perfil}${ativo ? '' : ' · inativo'}`]],
        ]);
        return res.json({ user: { id, email } });
      }
      case 'resetar': {
        // administrador define uma senha nova para outra pessoa (não há envio de e-mail)
        const uid = await adminLogado(req);
        if (!uid) return erro(res, 403, 'Só administradores redefinem senhas.');
        const senha = String(b.password || '');
        if (senha.length < 8) return erro(res, 400, 'A senha precisa ter pelo menos 8 caracteres.');
        const r = await owner('update contas set senha_hash = $1, trocar_senha = (id <> $3) where id = $2 returning id', [A.hashSenha(senha), String(b.usuario_id || ''), uid]);
        if (!r[0]) return erro(res, 404, 'Usuário não encontrado.');
        await owner("insert into auditoria(usuario_id, acao, detalhe) values ($1, 'Senha redefinida', $2)", [uid, 'conta ' + r[0].id]);
        return res.json({ ok: true });
      }
      default:
        return erro(res, 400, 'Ação desconhecida.');
    }
  } catch (e) {
    console.error('[auth]', e);
    return erro(res, 500, 'Erro inesperado. Tente de novo.');
  }
};
