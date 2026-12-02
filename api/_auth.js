const crypto = require('crypto');
const { databaseUrl } = require('./_db');

const COOKIE = 'alx';
const DIAS = 7;

function segredo() {
  return process.env.SESSION_SECRET || crypto.createHash('sha256').update('alx|' + (databaseUrl() || 'dev')).digest('hex');
}

function assinar(payload) {
  const corpo = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', segredo()).update(corpo).digest('base64url');
  return corpo + '.' + mac;
}

function verificar(token) {
  if (!token || !token.includes('.')) return null;
  const [corpo, mac] = token.split('.');
  const esperado = crypto.createHmac('sha256', segredo()).update(corpo).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(corpo, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}

function lerCookie(req) {
  const c = req.headers.cookie || '';
  const m = c.split(/;\s*/).find((x) => x.startsWith(COOKIE + '='));
  return m ? m.slice(COOKIE.length + 1) : null;
}

function sessao(req) {
  const p = verificar(lerCookie(req));
  return p ? p.uid : null;
}

function abrirSessao(res, uid) {
  const token = assinar({ uid, exp: Date.now() + DIAS * 864e5 });
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${DIAS * 86400}`);
}

function fecharSessao(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`);
}

function hashSenha(senha) {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(senha, sal, 32, { N: 16384 });
  return `scrypt$${sal.toString('base64')}$${h.toString('base64')}`;
}

function conferirSenha(senha, guardado) {
  const [alg, sal, h] = String(guardado).split('$');
  if (alg !== 'scrypt') return false;
  const novo = crypto.scryptSync(senha, Buffer.from(sal, 'base64'), 32, { N: 16384 });
  const velho = Buffer.from(h, 'base64');
  return novo.length === velho.length && crypto.timingSafeEqual(novo, velho);
}

module.exports = { sessao, abrirSessao, fecharSessao, hashSenha, conferirSenha };
