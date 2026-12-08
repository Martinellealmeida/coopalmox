# Almoxarifado OCERN

Sistema interno de controle de estoque (requisições, aprovação, entradas, saídas e inventário) do Sistema OCERN | SESCOOP/RN.

- **Tela:** `public/index.html` (página única, sem build), com o mesmo layout e as mesmas funções da versão anterior.
- **API:** funções da Vercel em `api/` (`auth.js` para login e senha, `db.js` para as consultas). Cada chamada roda no banco como a pessoa logada, então as regras de segurança por linha (RLS) continuam valendo.
- **Banco:** PostgreSQL no Neon (plano gratuito, pelo Marketplace da Vercel). Esquema em `db/schema.sql`; `scripts/migrate.js` cria as tabelas na primeira publicação.
- **Login:** e-mail e senha próprios (senha com scrypt, cookie de sessão HttpOnly). Não há envio de e-mail: quem esquecer a senha pede ao administrador, que define uma nova na tela de Usuários.
- **Primeiro acesso:** a primeira conta criada vira administradora já liberada. As demais entram inativas até o administrador liberar.

## Rodar e testar localmente

```bash
npm install
npm test               # testes de ponta a ponta com Postgres embutido (PGlite)
node scripts/local.js  # tela em http://localhost:3000, sem precisar do Neon
```

## Publicar

Conecte o Neon ao projeto na Vercel (Storage > Neon). A variável `DATABASE_URL` é criada sozinha e o build aplica o esquema.

## Perfis
- **Solicitante:** abre requisições do seu setor.
- **Gestor:** aprova ou reprova requisições dos setores que gerencia.
- **Almoxarife:** atende requisições, registra entradas e faz ajustes de inventário.
- **Admin:** tudo acima, mais a liberação de usuários e setores.

Quem cria conta entra inativo até um administrador liberar.
