const test = require('node:test');
const assert = require('node:assert/strict');
const { startSmartposQueue } = require('../smartpos-queue');

test('a fila sem chave não inicia consultas', () => {
  const read = startSmartposQueue('', { schedule: () => assert.fail('Consulta sem chave') });
  assert.deepEqual(read(), { status: 'unconfigured' });
});

test('consulta serial da fila preserva o último resultado em falha e se recupera', async () => {
  const scheduled = [];
  const timestamp = new Date().toISOString();
  const requests = [
    { ok: false },
    { ok: true, json: async () => ({
      timestamp,
      fila_homologacao: [
        { cliente: 'Mercado', plataforma: 'SmartPOS', status: 'PENDENTE', quantidade_pos: 2,
          minutos_esperando: 500, urgencia: 'warning', responsavel: 'Equipe POS' },
        { id: 'tef:12345678000190', cliente: 'Loja', plataforma: 'TEF', status: 'PENDENTE',
          minutos_esperando: 360, urgencia: 'critical', quantidade_pos: null,
          documento: '12345678000190', codigo_referencia: '12.345.678/0001-90' },
        { cliente: 'Zeta', plataforma: 'TEF', status: 'PENDENTE',
          minutos_esperando: 119, data_solicitacao: '26/11/2026' },
        { cliente: 'Alfa', plataforma: 'TEF', status: 'PENDENTE',
          minutos_esperando: 119, timestamp_criacao: '2026-11-27T08:00:00Z' },
        { cliente: 'Ativo', plataforma: 'TEF', status: 'ATIVO' }
      ]
    }) },
    { ok: true, json: async () => ({ timestamp, error: 'sem dados' }) },
    { ok: true, json: async () => ({ timestamp, fila_homologacao: [] }) }
  ];
  const read = startSmartposQueue('chave-do-teste', {
    schedule(poll, delay) {
      scheduled.push({ poll, delay });
      return {};
    },
    async fetchData(url, options) {
      assert.equal(url, 'https://smartpos-infobrasil.ai.studio/api/v1/war-room/live');
      assert.equal(options.headers['x-api-key'], 'chave-do-teste');
      assert.equal(options.redirect, 'error');
      assert.equal(scheduled.length, 0);
      return requests.shift();
    }
  });
  async function tick(delay) {
    const next = scheduled.shift();
    assert.equal(next.delay, delay);
    await next.poll();
    assert.equal(scheduled.length, 1);
  }
  assert.equal(read().status, 'connecting');
  await tick(0);
  assert.equal(read().status, 'unavailable');
  await tick(50_000);
  assert.equal(read().status, 'ready');
  const queue = read().queue;
  assert.deepEqual(queue.map(item => [item.client, item.waitStatus]), [
    ['Mercado', 'warning'], ['Loja', 'critical'], ['Zeta', 'normal'], ['Alfa', 'normal']
  ]);
  assert.equal(queue[0].owner, 'Equipe POS');
  assert.equal(queue[0].terminals, 2);
  assert.equal(queue[1].terminals, null);
  assert.equal(queue[1].reference, '');
  assert.equal(queue[1].urgent, true);
  assert.equal(JSON.stringify(queue).includes('12345678000190'), false);
  await tick(25_000);
  assert.deepEqual(read(), { status: 'stale', timestamp, queue });
  await tick(50_000);
  assert.deepEqual(read(), { status: 'ready', timestamp, queue: [] });
  assert.equal(scheduled[0].delay, 25_000);
});
