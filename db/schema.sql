-- Almoxarifado OCERN · banco de dados (PostgreSQL no Neon)
-- Rode este arquivo inteiro uma vez no SQL Editor do Supabase.
-- Regras que o banco garante sozinho (nem um usuário mal-intencionado contorna pela tela):
--   * saldo e custo médio só mudam por entrada, saída de requisição ou ajuste
--   * movimentações e auditoria nunca são editadas nem apagadas
--   * ninguém aprova nem atende a própria requisição
--   * gestor só aprova os setores que gerencia; almoxarife não aprova; gestor não dá baixa
--   * usuário novo entra inativo, como solicitante, até o administrador liberar

-- ============ tipos ============
create type perfil_t as enum ('solicitante','gestor','almoxarife','admin');
create type status_req_t as enum ('pendente','aprovada','parcial','atendida','reprovada','cancelada');
create type tipo_mov_t as enum ('entrada','saida','ajuste');

-- ============ tabelas ============
create table setores (
  id serial primary key,
  nome text not null unique
);

create table contas (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  nome text not null,
  senha_hash text not null,
  criado_em timestamptz not null default now()
);

create table usuarios (
  id uuid primary key references contas(id) on delete cascade,
  nome text not null,
  email text not null unique,
  perfil perfil_t not null default 'solicitante',
  setor_id int references setores(id),
  ativo boolean not null default false,
  criado_em timestamptz not null default now()
);

create table gestor_setores (
  usuario_id uuid references usuarios(id) on delete cascade,
  setor_id int references setores(id) on delete cascade,
  primary key (usuario_id, setor_id)
);

create table itens (
  id serial primary key,
  codigo text not null unique,
  descricao text not null,
  categoria text not null,
  unidade text not null default 'UN',
  estoque_min numeric(12,2) not null default 0 check (estoque_min >= 0),
  estoque_max numeric(12,2) not null check (estoque_max > 0),
  localizacao text,
  saldo numeric(12,2) not null default 0 check (saldo >= 0),
  custo_medio numeric(12,4) not null default 0,
  ativo boolean not null default true,
  check (estoque_min <= estoque_max)
);

create sequence req_seq;
create table requisicoes (
  id serial primary key,
  numero text not null unique,
  solicitante_id uuid not null references usuarios(id),
  setor_id int not null references setores(id),
  status status_req_t not null default 'pendente',
  justificativa text not null,
  aprovador_id uuid references usuarios(id),
  atendente_id uuid references usuarios(id),
  criada_em timestamptz not null default now()
);

create table requisicao_itens (
  id serial primary key,
  requisicao_id int not null references requisicoes(id) on delete cascade,
  item_id int not null references itens(id),
  qtd numeric(12,2) not null check (qtd > 0),
  qtd_atendida numeric(12,2) not null default 0,
  unique (requisicao_id, item_id)
);

create table requisicao_historico (
  id bigserial primary key,
  requisicao_id int not null references requisicoes(id) on delete cascade,
  usuario_id uuid not null references usuarios(id),
  acao text not null,
  obs text,
  data timestamptz not null default now()
);

create table movimentacoes (
  id bigserial primary key,
  data timestamptz not null default now(),
  tipo tipo_mov_t not null,
  item_id int not null references itens(id),
  qtd numeric(12,2) not null,           -- positiva na entrada, negativa na saída, com sinal no ajuste
  saldo_apos numeric(12,2) not null,
  custo_unit numeric(12,4) not null,
  documento text,                        -- NF, número da requisição ou código do ajuste
  fornecedor text,
  obs text,
  requisicao_id int references requisicoes(id),
  usuario_id uuid not null references usuarios(id)
);
create index on movimentacoes (item_id, data);
create index on movimentacoes (data);

create table auditoria (
  id bigserial primary key,
  data timestamptz not null default now(),
  usuario_id uuid references usuarios(id),
  acao text not null,
  detalhe text
);

-- ============ funções de apoio ============
-- A API da Vercel grava o id de quem está logado em app.uid a cada requisição.
create or replace function uid() returns uuid
language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;

-- Papel usado nas consultas feitas em nome do usuário (as regras abaixo valem para ele).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  execute format('grant authenticated to %I', current_user);
end $$;

create or replace function eu() returns usuarios
language sql stable security definer set search_path = public as $$
  select * from usuarios where id = uid() and ativo
$$;

create or replace function tem_perfil(variadic p perfil_t[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select perfil = any(p) from usuarios where id = uid() and ativo), false)
$$;

create or replace function gerencia_setor(s int) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from gestor_setores g join usuarios u on u.id = g.usuario_id
                where g.usuario_id = uid() and g.setor_id = s and u.ativo and u.perfil = 'gestor')
$$;

create or replace function auditar(a text, d text) returns void
language sql security definer set search_path = public as $$
  insert into auditoria(usuario_id, acao, detalhe) values (uid(), a, d)
$$;

-- cadastro automático ao criar a conta: entra inativo, aguardando o administrador
create or replace function novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- a primeira conta criada vira administradora já liberada; as demais entram inativas
  if not exists (select 1 from usuarios) then
    insert into usuarios(id, nome, email, perfil, ativo, setor_id)
    values (new.id, new.nome, new.email, 'admin', true, (select id from setores where nome = 'Administração'));
  else
    insert into usuarios(id, nome, email) values (new.id, new.nome, new.email);
  end if;
  return new;
end $$;
create trigger ao_criar_conta after insert on contas
  for each row execute function novo_usuario();

-- ============ operações (a tela só chama estas funções) ============
create or replace function criar_requisicao(p_itens jsonb, p_justificativa text) returns text
language plpgsql security definer set search_path = public as $$
declare u usuarios := eu(); r_id int; num text; l jsonb;
begin
  if u.id is null then raise exception 'Usuário sem acesso liberado.'; end if;
  if u.setor_id is null then raise exception 'Seu usuário não tem setor definido. Fale com o administrador.'; end if;
  if length(coalesce(trim(p_justificativa),'')) < 5 then raise exception 'Escreva uma justificativa.'; end if;
  if jsonb_array_length(p_itens) = 0 then raise exception 'Informe ao menos um item.'; end if;
  num := 'REQ-' || extract(year from now()) || '-' || lpad(nextval('req_seq')::text, 4, '0');
  insert into requisicoes(numero, solicitante_id, setor_id, justificativa)
    values (num, u.id, u.setor_id, trim(p_justificativa)) returning id into r_id;
  for l in select * from jsonb_array_elements(p_itens) loop
    insert into requisicao_itens(requisicao_id, item_id, qtd)
      select r_id, (l->>'item_id')::int, (l->>'qtd')::numeric
      from itens where id = (l->>'item_id')::int and ativo;
  end loop;
  insert into requisicao_historico(requisicao_id, usuario_id, acao) values (r_id, u.id, 'Requisição aberta');
  perform auditar('Requisição aberta', num);
  return num;
end $$;

create or replace function decidir_requisicao(p_id int, p_aprovar boolean, p_parecer text) returns void
language plpgsql security definer set search_path = public as $$
declare r requisicoes;
begin
  select * into r from requisicoes where id = p_id for update;
  if r.status <> 'pendente' then raise exception 'Esta requisição não está aguardando aprovação.'; end if;
  if r.solicitante_id = uid() then raise exception 'Ninguém aprova a própria requisição.'; end if;
  if not (tem_perfil('admin') or gerencia_setor(r.setor_id)) then raise exception 'Você não aprova requisições deste setor.'; end if;
  if not p_aprovar and length(coalesce(trim(p_parecer),'')) < 5 then raise exception 'Informe o motivo da reprovação.'; end if;
  update requisicoes set status = case when p_aprovar then 'aprovada'::status_req_t else 'reprovada' end,
         aprovador_id = uid() where id = p_id;
  insert into requisicao_historico(requisicao_id, usuario_id, acao, obs)
    values (p_id, uid(), case when p_aprovar then 'Aprovada' else 'Reprovada' end, nullif(trim(p_parecer),''));
  perform auditar(case when p_aprovar then 'Requisição aprovada' else 'Requisição reprovada' end, r.numero);
end $$;

create or replace function cancelar_requisicao(p_id int) returns void
language plpgsql security definer set search_path = public as $$
declare r requisicoes;
begin
  select * into r from requisicoes where id = p_id for update;
  if r.solicitante_id <> uid() or r.status <> 'pendente' then raise exception 'Só o solicitante cancela, e só antes da aprovação.'; end if;
  update requisicoes set status = 'cancelada' where id = p_id;
  insert into requisicao_historico(requisicao_id, usuario_id, acao) values (p_id, uid(), 'Cancelada pelo solicitante');
  perform auditar('Requisição cancelada', r.numero);
end $$;

-- p_qtds: [{"item_id": 3, "qtd": 5}, ...]
create or replace function atender_requisicao(p_id int, p_qtds jsonb, p_obs text) returns void
language plpgsql security definer set search_path = public as $$
declare r requisicoes; l jsonb; ri requisicao_itens; it itens; q numeric; completo boolean;
begin
  if not tem_perfil('almoxarife','admin') then raise exception 'Só o almoxarifado atende requisições.'; end if;
  select * into r from requisicoes where id = p_id for update;
  if r.status not in ('aprovada','parcial') then raise exception 'A requisição precisa estar aprovada.'; end if;
  if r.solicitante_id = uid() then raise exception 'Você não pode atender a própria requisição.'; end if;
  for l in select * from jsonb_array_elements(p_qtds) loop
    q := (l->>'qtd')::numeric;
    continue when q is null or q <= 0;
    select * into ri from requisicao_itens where requisicao_id = p_id and item_id = (l->>'item_id')::int;
    if ri.id is null then raise exception 'Item não pertence a esta requisição.'; end if;
    select * into it from itens where id = ri.item_id for update;
    if q > ri.qtd - ri.qtd_atendida then raise exception '%: quantidade maior que o pedido.', it.codigo; end if;
    if q > it.saldo then raise exception '%: saldo disponível é %.', it.codigo, it.saldo; end if;
    update itens set saldo = saldo - q where id = it.id;
    update requisicao_itens set qtd_atendida = qtd_atendida + q where id = ri.id;
    insert into movimentacoes(tipo, item_id, qtd, saldo_apos, custo_unit, documento, obs, requisicao_id, usuario_id)
      values ('saida', it.id, -q, it.saldo - q, it.custo_medio, r.numero, p_obs, p_id, uid());
  end loop;
  select bool_and(qtd_atendida >= qtd) into completo from requisicao_itens where requisicao_id = p_id;
  update requisicoes set status = case when completo then 'atendida'::status_req_t else 'parcial' end,
         atendente_id = uid() where id = p_id;
  insert into requisicao_historico(requisicao_id, usuario_id, acao, obs)
    values (p_id, uid(), case when completo then 'Atendida (material entregue)' else 'Atendida parcialmente' end, nullif(trim(p_obs),''));
  perform auditar(case when completo then 'Requisição atendida' else 'Requisição atendida parcialmente' end, r.numero);
end $$;

create or replace function encerrar_requisicao(p_id int, p_obs text) returns void
language plpgsql security definer set search_path = public as $$
declare r requisicoes;
begin
  if not tem_perfil('almoxarife','admin') then raise exception 'Sem permissão.'; end if;
  if length(coalesce(trim(p_obs),'')) < 5 then raise exception 'Explique por que o restante não será entregue.'; end if;
  select * into r from requisicoes where id = p_id for update;
  if r.status <> 'parcial' then raise exception 'Só requisições parciais podem ser encerradas.'; end if;
  update requisicoes set status = 'atendida' where id = p_id;
  insert into requisicao_historico(requisicao_id, usuario_id, acao, obs) values (p_id, uid(), 'Encerrada com saldo pendente', p_obs);
  perform auditar('Requisição encerrada', r.numero || ' · ' || p_obs);
end $$;

create or replace function registrar_entrada(p_item int, p_qtd numeric, p_custo numeric, p_nf text, p_fornecedor text, p_obs text) returns void
language plpgsql security definer set search_path = public as $$
declare it itens; novo_saldo numeric;
begin
  if not tem_perfil('almoxarife','admin') then raise exception 'Só o almoxarifado registra entradas.'; end if;
  if p_qtd <= 0 or p_custo < 0 then raise exception 'Quantidade e custo inválidos.'; end if;
  if coalesce(trim(p_nf),'') = '' or coalesce(trim(p_fornecedor),'') = '' then raise exception 'Nota fiscal e fornecedor são obrigatórios.'; end if;
  select * into it from itens where id = p_item for update;
  novo_saldo := it.saldo + p_qtd;
  update itens set saldo = novo_saldo,
         custo_medio = (it.saldo * it.custo_medio + p_qtd * p_custo) / novo_saldo
   where id = p_item;
  insert into movimentacoes(tipo, item_id, qtd, saldo_apos, custo_unit, documento, fornecedor, obs, usuario_id)
    values ('entrada', p_item, p_qtd, novo_saldo, p_custo, trim(p_nf), trim(p_fornecedor), p_obs, uid());
  perform auditar('Entrada registrada', trim(p_nf) || ' · ' || it.codigo || ' · ' || p_qtd || ' ' || it.unidade);
end $$;

create or replace function ajustar_inventario(p_item int, p_contado numeric, p_motivo text, p_obs text) returns void
language plpgsql security definer set search_path = public as $$
declare it itens; dif numeric;
begin
  if not tem_perfil('almoxarife','admin') then raise exception 'Só o almoxarifado faz ajustes.'; end if;
  if p_contado < 0 then raise exception 'Contagem inválida.'; end if;
  if length(coalesce(trim(p_obs),'')) < 5 then raise exception 'A justificativa é obrigatória em ajustes.'; end if;
  select * into it from itens where id = p_item for update;
  dif := p_contado - it.saldo;
  if dif = 0 then raise exception 'A contagem bate com o sistema.'; end if;
  update itens set saldo = p_contado where id = p_item;
  insert into movimentacoes(tipo, item_id, qtd, saldo_apos, custo_unit, documento, obs, usuario_id)
    values ('ajuste', p_item, dif, p_contado, it.custo_medio, 'AJ-' || to_char(now(),'YYYYMMDD'), p_motivo || ' · ' || p_obs, uid());
  perform auditar('Ajuste de inventário', it.codigo || ' · ' || dif || ' ' || it.unidade || ' · ' || p_motivo || ' · ' || p_obs);
end $$;

-- ============ segurança por linha (RLS) ============
alter table contas enable row level security;
alter table setores enable row level security;
alter table usuarios enable row level security;
alter table gestor_setores enable row level security;
alter table itens enable row level security;
alter table requisicoes enable row level security;
alter table requisicao_itens enable row level security;
alter table requisicao_historico enable row level security;
alter table movimentacoes enable row level security;
alter table auditoria enable row level security;

-- leitura
create policy ler on setores for select to authenticated using (true);
create policy ler on usuarios for select to authenticated using (id = uid() or (eu()).id is not null);
create policy ler on gestor_setores for select to authenticated using ((eu()).id is not null);
create policy ler on itens for select to authenticated using ((eu()).id is not null);
create policy ler on requisicoes for select to authenticated using (
  solicitante_id = uid() or tem_perfil('almoxarife','admin') or gerencia_setor(setor_id));
create policy ler on requisicao_itens for select to authenticated using (
  exists(select 1 from requisicoes r where r.id = requisicao_id));
create policy ler on requisicao_historico for select to authenticated using (
  exists(select 1 from requisicoes r where r.id = requisicao_id));
create policy ler on movimentacoes for select to authenticated using (tem_perfil('gestor','almoxarife','admin'));
create policy ler on auditoria for select to authenticated using (tem_perfil('admin'));

-- escrita direta: só cadastros. Estoque e requisições mudam apenas pelas funções acima.
create policy gravar on itens for insert to authenticated with check (tem_perfil('almoxarife','admin') and saldo = 0 and custo_medio = 0);
create policy alterar on itens for update to authenticated using (tem_perfil('almoxarife','admin'));
revoke update on itens from authenticated;
grant update (codigo, descricao, categoria, unidade, estoque_min, estoque_max, localizacao, ativo) on itens to authenticated;

create policy gravar on setores for all to authenticated using (tem_perfil('admin')) with check (tem_perfil('admin'));
create policy alterar on usuarios for update to authenticated using (tem_perfil('admin'));
revoke update on usuarios from authenticated;
grant update (nome, perfil, setor_id, ativo) on usuarios to authenticated;
create policy gravar on gestor_setores for all to authenticated using (tem_perfil('admin')) with check (tem_perfil('admin'));


-- ============ permissões explícitas ============
revoke all on contas from authenticated;
grant usage on schema public to authenticated;
grant select, insert, delete on setores, usuarios, gestor_setores, itens, requisicoes, requisicao_itens,
  requisicao_historico, movimentacoes, auditoria to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke execute on all functions in schema public from public;
grant execute on all functions in schema public to authenticated;
revoke execute on function novo_usuario() from authenticated;
grant update on setores, gestor_setores to authenticated;
grant update (nome, perfil, setor_id, ativo) on usuarios to authenticated;
grant update (codigo, descricao, categoria, unidade, estoque_min, estoque_max, localizacao, ativo) on itens to authenticated;

-- ============ dados iniciais ============
insert into setores(nome) values ('Administração'), ('Almoxarifado'), ('TI'), ('Manutenção'), ('Operações');




