-- Exclusão de usuário pelo administrador, com confirmação por e-mail.
-- A tela envia um código ao e-mail do administrador; ao digitá-lo, o Supabase cria uma sessão
-- marcada como "otp". A função só aceita excluir se essa confirmação tiver menos de 10 minutos.

-- a auditoria não deve impedir a exclusão: o registro fica, sem o vínculo com a pessoa
alter table auditoria drop constraint auditoria_usuario_id_fkey,
  add constraint auditoria_usuario_id_fkey foreign key (usuario_id) references usuarios(id) on delete set null;

create or replace function excluir_usuario(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare alvo usuarios; confirmado boolean;
begin
  if not tem_perfil('admin') then raise exception 'Só o administrador exclui usuários.'; end if;
  select exists(
    select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]'::jsonb)) a
    where a->>'method' in ('otp','magiclink')
      and to_timestamp((a->>'timestamp')::bigint) > now() - interval '10 minutes'
  ) into confirmado;
  if not confirmado then raise exception 'Confirme a exclusão com o código enviado ao seu e-mail.'; end if;
  if p_id = auth.uid() then raise exception 'Você não pode excluir o próprio usuário.'; end if;
  select * into alvo from usuarios where id = p_id;
  if alvo.id is null then raise exception 'Usuário não encontrado.'; end if;
  if alvo.perfil = 'admin' and alvo.ativo
     and (select count(*) from usuarios where perfil = 'admin' and ativo) <= 1 then
    raise exception 'Não é possível excluir o último administrador.';
  end if;
  if exists(select 1 from requisicoes where p_id in (solicitante_id, aprovador_id, atendente_id))
     or exists(select 1 from requisicao_historico where usuario_id = p_id)
     or exists(select 1 from movimentacoes where usuario_id = p_id) then
    raise exception 'Este usuário tem requisições ou movimentações no histórico e não pode ser excluído. Desative o acesso em vez disso.';
  end if;
  perform auditar('Usuário excluído', alvo.nome || ' · ' || alvo.email);
  delete from auth.users where id = p_id;   -- apaga também o cadastro e os setores que aprovava
end $$;

revoke execute on function excluir_usuario(uuid) from public, anon;
grant execute on function excluir_usuario(uuid) to authenticated;
