-- Troca de senha obrigatória: contas criadas pelo administrador (senha inicial) ou com senha
-- redefinida por ele ficam marcadas até a pessoa escolher a própria senha.
alter table contas add column trocar_senha boolean not null default false;
