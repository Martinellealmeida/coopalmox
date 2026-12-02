// Servidor local para ver a tela com um Postgres embutido: node scripts/local.js (http://localhost:3000)
const http = require('http'), fs = require('fs'), path = require('path');
(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const esq = require('./_esquema');
  await pg.exec(esq.base());
  for (const m of esq.migracoes()) await pg.exec(m.sql);
  globalThis.__alxPglite = pg;
  const rotas = { '/api/auth': require('../api/auth'), '/api/db': require('../api/db') };
  http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (rotas[u]) {
      res.status = (c) => { res.statusCode = c; return res; };
      res.json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
      return rotas[u](req, res);
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html')));
  }).listen(3000, () => console.log('http://localhost:3000'));
})();
