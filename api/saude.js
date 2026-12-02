// Confere se a API alcança o banco (sem expor dados): GET /api/saude
const { owner } = require('./_db');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const r = await owner("select to_regclass('public.contas') is not null as pronto");
    res.status(200).json({ banco: true, esquema: r[0].pronto });
  } catch (e) {
    res.status(503).json({ banco: false });
  }
};
