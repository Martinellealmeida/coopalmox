const { owner } = require('./_db');
const A = require('./_auth');

const EMAIL = /^\S+@\S+\.\S+$/;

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
        if (!uid) return res.json({ user: null });
        const r = await owner('select id, email from contas where id = $1', [uid]);
        return res.json({ user: r[0] || null });
      }
      case 'signin': {
        const email = String(b.email || '').trim().toLowerCase();
        const r = await owner('select id, email, senha_hash from contas where email = $1', [email]);
        if (!r[0] || !A.conferirSenha(String(b.password || ''), r[0].senha_hash)) return erro(res, 400, 'E-mail ou senha incorretos.');
        A.abrirSessao(res, r[0].id);
        return res.json({ user: { id: r[0].id, email: r[0].email } });
      }
      case 'signup': {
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
        await owner('update contas set senha_hash = $1 where id = $2', [A.hashSenha(senha), uid]);
        return res.json({ ok: true });
      }
      case 'resetar': {
        // administrador define uma senha nova para outra pessoa (não há envio de e-mail)
        const uid = A.sessao(req);
        const adm = uid && (await owner("select 1 from usuarios where id = $1 and ativo and perfil = 'admin'", [uid]));
        if (!adm || !adm[0]) return erro(res, 403, 'Só administradores redefinem senhas.');
        const senha = String(b.password || '');
        if (senha.length < 8) return erro(res, 400, 'A senha precisa ter pelo menos 8 caracteres.');
        const r = await owner('update contas set senha_hash = $1 where id = $2 returning id', [A.hashSenha(senha), String(b.usuario_id || '')]);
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
