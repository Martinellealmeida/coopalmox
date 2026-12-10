// Teste de ponta a ponta com um Postgres embutido (PGlite): login, permissões e regras de estoque.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

async function main() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const esq = require('./_esquema');
  await pg.exec(esq.base());
  for (const m of esq.migracoes()) await pg.exec(m.sql);
  globalThis.__alxPglite = pg;
  const auth = require('../api/auth');
  const db = require('../api/db');

  let cookie = '';
  const chama = async (h, body, ck = cookie) => {
    const req = { method: 'POST', headers: { 'content-type': 'application/json', cookie: ck }, body };
    const res = { h: {}, code: 200, setHeader(k, v) { this.h[k] = v; }, status(c) { this.code = c; return this; }, json(o) { this.out = o; return this; } };
    await h(req, res);
    return res;
  };
  const entrar = async (email, password) => { const r = await chama(auth, { action: 'signin', email, password }, ''); return (r.h['Set-Cookie'] || '').split(';')[0]; };
  const rpc = (ck, fn, args) => chama(db, { op: 'rpc', fn, args }, ck);
  const sel = (ck, table) => chama(db, { op: 'select', table }, ck);

  // banco vazio: a tela de entrada oferece criar a 1ª conta, que vira admin
  assert.equal((await chama(auth, { action: 'session' }, '')).out.primeiro_acesso, true);
  let r = await chama(auth, { action: 'signup', email: 'admin@x.coop', nome: 'Ana Admin', password: 'senha12345' }, '');
  assert.ok(r.h['Set-Cookie'], 'signup abre sessão');
  const ckAdm = r.h['Set-Cookie'].split(';')[0];
  // depois da 1ª conta, o cadastro pela tela de entrada fica desativado
  assert.equal((await chama(auth, { action: 'session' }, '')).out.primeiro_acesso, false);
  r = await chama(auth, { action: 'signup', email: 'joao@x.coop', nome: 'João Solicitante', password: 'senha12345' }, '');
  assert.equal(r.code, 403, 'signup público desativado');
  assert.ok(!r.h['Set-Cookie'], 'signup recusado não abre sessão');

  // só o administrador cria usuários (guia Usuários)
  const setores0 = (await sel(ckAdm, 'setores')).out.data;
  const sTI = setores0.find((s) => s.nome === 'TI').id;
  const novo = { action: 'criar_usuario', email: 'Joao@x.coop', nome: 'João Solicitante', password: 'senha12345', perfil: 'solicitante', setor_id: sTI, ativo: false };
  assert.equal((await chama(auth, novo, '')).code, 403, 'sem login não cria usuário');
  assert.equal((await chama(auth, { ...novo, password: 'curta' }, ckAdm)).code, 400);
  assert.equal((await chama(auth, { ...novo, perfil: 'chefe' }, ckAdm)).code, 400);
  assert.equal((await chama(auth, { ...novo, setor_id: 9999 }, ckAdm)).code, 400);
  assert.equal((await chama(auth, { ...novo, perfil: 'gestor' }, ckAdm)).code, 400, 'gestor precisa de setores');
  r = await chama(auth, novo, ckAdm);
  assert.equal(r.code, 200, JSON.stringify(r.out));
  assert.ok(!r.h['Set-Cookie'], 'criar usuário não troca a sessão do admin');
  const idJoao = r.out.user.id;
  assert.equal(r.out.user.email, 'joao@x.coop');
  assert.equal((await chama(auth, novo, ckAdm)).code, 400, 'e-mail repetido');
  const ckJoao = await entrar('joao@x.coop', 'senha12345');
  assert.ok(ckJoao);
  // senha inicial: precisa trocar antes de usar o sistema
  r = await chama(auth, { action: 'signin', email: 'joao@x.coop', password: 'senha12345' }, '');
  assert.equal(r.out.user.trocar_senha, true);
  assert.equal((await chama(auth, { action: 'session' }, ckJoao)).out.user.trocar_senha, true);
  assert.equal((await sel(ckJoao, 'itens')).code, 403, 'sem trocar a senha, a API recusa');
  assert.equal((await chama(auth, { action: 'password', password: 'senha12345' }, ckJoao)).code, 400, 'nova senha igual à atual');
  assert.equal((await chama(auth, { action: 'password', password: 'minhasenha1' }, ckJoao)).code, 200);
  assert.equal((await chama(auth, { action: 'session' }, ckJoao)).out.user.trocar_senha, false);
  assert.equal((await sel(ckJoao, 'itens')).code, 200, 'depois da troca, liberado');
  assert.equal((await chama(auth, { action: 'session' }, ckAdm)).out.user.trocar_senha, false, '1º admin não precisa trocar');
  assert.equal((await chama(auth, { ...novo, email: 'maria@x.coop' }, ckJoao)).code, 403, 'não admin não cria usuário');
  assert.equal((await chama(auth, { action: 'signin', email: 'joao@x.coop', password: 'errada' }, '')).code, 400);
  // gestor criado já ativo, com setores que aprova
  r = await chama(auth, { ...novo, email: 'gil@x.coop', nome: 'Gil Gestor', perfil: 'gestor', ativo: true, gerencia: [sTI] }, ckAdm);
  assert.equal(r.code, 200, JSON.stringify(r.out));
  const gil = (await sel(ckAdm, 'usuarios')).out.data.find((u) => u.email === 'gil@x.coop');
  assert.ok(gil.ativo && gil.perfil === 'gestor' && gil.setor_id === sTI);
  assert.equal((await sel(ckAdm, 'gestor_setores')).out.data.filter((g) => g.usuario_id === gil.id).length, 1);
  assert.ok((await sel(ckAdm, 'auditoria')).out.data.some((a) => a.acao === 'Usuário criado'));

  // sem login, sem acesso; com conta inativa, sem dados
  assert.equal((await sel('', 'itens')).code, 401);
  assert.equal((await sel(ckJoao, 'itens')).out.data.length, 0, 'inativo não lê itens');
  assert.equal((await sel(ckAdm, 'setores')).out.data.length, 5);

  // admin libera o João como solicitante do setor TI e cadastra item
  const setorTI = (await sel(ckAdm, 'setores')).out.data.find((s) => s.nome === 'TI').id;
  r = await chama(db, { op: 'update', table: 'usuarios', values: { ativo: true, setor_id: setorTI }, eq: ['id', idJoao] }, ckAdm);
  assert.equal(r.out.data.length, 1);
  r = await chama(db, { op: 'update', table: 'usuarios', values: { perfil: 'admin' }, eq: ['id', idJoao] }, ckJoao);
  assert.equal(r.out.data.length, 0, 'solicitante não promove ninguém');
  // categorias fixas e código sugerido
  const cats = (await sel(ckAdm, 'categorias')).out.data;
  assert.ok(cats.length >= 9 && cats.some((c) => c.prefixo === 'ESC'));
  r = await rpc(ckAdm, 'proximo_codigo', { p_categoria: 'Material de escritório' });
  assert.equal(r.out.data, 'ESC-0001', JSON.stringify(r.out));
  assert.equal((await rpc(ckAdm, 'proximo_codigo', { p_categoria: 'Inventada' })).code, 400);
  assert.equal((await rpc(ckJoao, 'proximo_codigo', { p_categoria: 'Elétrica' })).code, 200, 'solicitante liberado pode pedir sugestão');
  r = await chama(db, { op: 'insert', table: 'itens', values: { codigo: 'ESC-0001', descricao: 'Papel A4', categoria: 'Papel livre', unidade: 'RESMA', estoque_min: 2, estoque_max: 20 } }, ckAdm);
  assert.equal(r.code, 400, 'categoria fora da lista é recusada');
  r = await chama(db, { op: 'insert', table: 'itens', values: { codigo: 'ESC-0001', descricao: 'Papel A4', categoria: 'Material de escritório', unidade: 'RESMA', estoque_min: 2, estoque_max: 20 } }, ckAdm);
  assert.equal(r.out.data[0].codigo, 'ESC-0001', JSON.stringify(r.out));
  const itemId = r.out.data[0].id;
  assert.equal((await rpc(ckAdm, 'proximo_codigo', { p_categoria: 'Material de escritório' })).out.data, 'ESC-0002', 'sequencial avança');
  r = await chama(db, { op: 'insert', table: 'itens', values: { codigo: 'ESC-0001', descricao: 'Repetido', categoria: 'Outros', estoque_min: 0, estoque_max: 5 } }, ckAdm);
  assert.equal(r.code, 400, 'código repetido');
  r = await chama(db, { op: 'insert', table: 'categorias', values: { nome: 'Jardinagem', prefixo: 'JAR' } }, ckJoao);
  assert.equal(r.code, 400, 'solicitante não cria categoria');
  r = await chama(db, { op: 'insert', table: 'categorias', values: { nome: 'Jardinagem', prefixo: 'JAR' } }, ckAdm);
  assert.equal(r.out.data[0].prefixo, 'JAR');
  r = await chama(db, { op: 'insert', table: 'categorias', values: { nome: 'Outra', prefixo: 'j!' } }, ckAdm);
  assert.equal(r.code, 400, 'prefixo inválido');
  r = await chama(db, { op: 'update', table: 'itens', values: { saldo: 999 }, eq: ['id', itemId] }, ckAdm);
  assert.equal(r.code, 400, 'saldo não muda direto');

  // entrada, requisição, aprovação, atendimento
  r = await rpc(ckAdm, 'registrar_entrada', { p_item: itemId, p_qtd: 10, p_custo: 5, p_nf: 'NF1', p_fornecedor: 'Forn', p_obs: '' });
  assert.equal(r.code, 200, JSON.stringify(r.out));
  r = await rpc(ckJoao, 'registrar_entrada', { p_item: itemId, p_qtd: 10, p_custo: 5, p_nf: 'NF2', p_fornecedor: 'Forn', p_obs: '' });
  assert.equal(r.code, 400, 'solicitante não dá entrada');
  r = await rpc(ckJoao, 'criar_requisicao', { p_itens: [{ item_id: itemId, qtd: 3 }], p_justificativa: 'Impressão do mês' });
  assert.match(r.out.data, /^REQ-\d{4}-0001$/, JSON.stringify(r.out));
  const reqId = (await sel(ckJoao, 'requisicoes')).out.data[0].id;
  r = await rpc(ckJoao, 'decidir_requisicao', { p_id: reqId, p_aprovar: true, p_parecer: '' });
  assert.equal(r.code, 400, 'ninguém aprova a própria requisição');
  r = await rpc(ckAdm, 'decidir_requisicao', { p_id: reqId, p_aprovar: true, p_parecer: 'ok' });
  assert.equal(r.code, 200, JSON.stringify(r.out));
  r = await rpc(ckAdm, 'atender_requisicao', { p_id: reqId, p_qtds: [{ item_id: itemId, qtd: 3 }], p_obs: '' });
  assert.equal(r.code, 200, JSON.stringify(r.out));
  assert.equal(Number((await sel(ckAdm, 'itens')).out.data[0].saldo), 7);
  assert.ok((await sel(ckAdm, 'movimentacoes')).out.data.length >= 2);
  assert.equal((await sel(ckJoao, 'movimentacoes')).out.data.length, 0, 'solicitante não vê movimentações');
  assert.ok((await sel(ckAdm, 'auditoria')).out.data.length > 0);

  // segurança da ponte
  assert.equal((await chama(db, { op: 'select', table: 'contas' }, ckAdm)).code, 400, 'contas não é acessível');
  assert.equal((await chama(db, { op: 'select', table: 'itens; drop table itens' }, ckAdm)).code, 400);
  assert.equal((await chama(db, { op: 'update', table: 'itens', values: { 'x=1; --': 1 }, eq: ['id', 1] }, ckAdm)).code, 400);
  assert.equal((await chama(db, { op: 'select', table: 'itens' }, ckAdm.slice(0, -3) + 'abc')).code, 401, 'cookie adulterado');

  // senha
  assert.equal((await chama(auth, { action: 'password', password: 'novasenha99' }, ckJoao)).code, 200);
  assert.ok(await entrar('joao@x.coop', 'novasenha99'));
  assert.equal((await chama(auth, { action: 'resetar', usuario_id: idJoao, password: 'outrasenha1' }, ckJoao)).code, 403);
  assert.equal((await chama(auth, { action: 'resetar', usuario_id: idJoao, password: 'outrasenha1' }, ckAdm)).code, 200);
  assert.ok(await entrar('joao@x.coop', 'outrasenha1'));
  assert.equal((await sel(ckJoao, 'itens')).code, 403, 'senha redefinida pelo admin obriga nova troca');
  assert.equal((await chama(auth, { action: 'password', password: 'deNovo1234' }, ckJoao)).code, 200);
  assert.equal((await sel(ckJoao, 'itens')).code, 200);

  console.log('Todos os testes passaram.');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
