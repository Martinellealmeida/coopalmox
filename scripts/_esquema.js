// Lê db/schema.sql (base) e db/migrations/*.sql (em ordem).
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'db');
exports.base = () => fs.readFileSync(path.join(dir, 'schema.sql'), 'utf8');
exports.migracoes = () => {
  const d = path.join(dir, 'migrations');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('.sql')).sort().map((f) => ({ nome: f, sql: fs.readFileSync(path.join(d, f), 'utf8') }));
};
