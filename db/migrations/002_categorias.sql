-- Categorias fixas para o almoxarife escolher (em vez de digitar) e código sugerido por categoria.

create table categorias (
  id serial primary key,
  nome text not null unique,
  prefixo text not null unique check (prefixo ~ '^[A-Z][A-Z0-9]{1,3}$'),
  ativo boolean not null default true
);

insert into categorias(nome, prefixo) values
  ('Material de escritório', 'ESC'),
  ('Limpeza e higiene', 'LIM'),
  ('EPI e segurança', 'EPI'),
  ('Elétrica', 'ELE'),
  ('Manutenção e ferramentas', 'MAN'),
  ('Informática e TI', 'INF'),
  ('Copa e cozinha', 'COP'),
  ('Embalagens e expedição', 'EMB'),
  ('Outros', 'OUT');

-- itens que já existiam com outra categoria viram categorias também (prefixo C01, C02...)
insert into categorias(nome, prefixo)
select categoria, 'C' || lpad((row_number() over (order by categoria))::text, 2, '0')
from (select distinct categoria from itens where categoria not in (select nome from categorias)) x;

alter table itens add constraint itens_categoria_fk
  foreign key (categoria) references categorias(nome) on update cascade;

-- próximo código livre da categoria: PREFIXO-0001, PREFIXO-0002...
create or replace function proximo_codigo(p_categoria text) returns text
language plpgsql stable security definer set search_path = public as $$
declare pre text; n int;
begin
  if (eu()).id is null then raise exception 'Usuário sem acesso liberado.'; end if;
  select prefixo into pre from categorias where nome = p_categoria;
  if pre is null then raise exception 'Categoria inválida.'; end if;
  select coalesce(max((substring(codigo from '^' || pre || '-([0-9]+)$'))::int), 0) + 1 into n
    from itens where codigo ~ ('^' || pre || '-[0-9]+$');
  return pre || '-' || lpad(n::text, 4, '0');
end $$;

alter table categorias enable row level security;
create policy ler on categorias for select to authenticated using ((eu()).id is not null);
create policy gravar on categorias for all to authenticated using (tem_perfil('admin')) with check (tem_perfil('admin'));
revoke update on categorias from authenticated;
grant select, insert, delete on categorias to authenticated;
grant update (nome, prefixo, ativo) on categorias to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke execute on function proximo_codigo(text) from public;
grant execute on function proximo_codigo(text) to authenticated;
