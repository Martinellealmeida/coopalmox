# Almoxarifado OCERN

Sistema interno de controle de estoque (requisições, aprovação, entradas, saídas e inventário) do Sistema OCERN | SESCOOP/RN.

- **Tela:** `index.html` (página única, sem build). Conecta ao Supabase com a chave pública (anon), que é feita para ficar no navegador; a segurança está nas regras do banco (RLS).
- **Banco:** PostgreSQL no Supabase. As migrações em `supabase/migrations/` já foram aplicadas no projeto.
- **Deploy:** Vercel, ligado a este repositório. Todo push na branch `main` publica automaticamente.

## Perfis
- **Solicitante:** abre requisições do seu setor.
- **Gestor:** aprova ou reprova requisições dos setores que gerencia.
- **Almoxarife:** atende requisições, registra entradas e faz ajustes de inventário.
- **Admin:** tudo acima, mais a liberação de usuários e setores.

Quem cria conta entra inativo até um administrador liberar.
