const test = require('node:test');
const assert = require('node:assert/strict');
const { PENDING_CARD, parseStoredObject, normalizeGroups, migrateGroups, getVisibleLayout,
  normalizeOrder, distributeAgents, applyDropToGroups } = require('../public/chat-slots');

const agents = ['Germano', 'Lili', 'Davi', 'Igor'].map(name => ({ name }));
const saved = { 0: ['Germano', 'Igor'], 1: ['Lili'], 2: ['Davi'] };

test('migração preserva a posição visual das preferências anteriores', () => {
  assert.deepEqual(migrateGroups(saved, false), saved);
  const migrated = migrateGroups(saved, true);
  const layout = getVisibleLayout(migrated, agents, true);
  assert.deepEqual(layout.slots, [[PENDING_CARD], ['Germano', 'Igor'], ['Lili', 'Davi']]);
  assert.equal(layout.pendingSlot, 0);
});

test('preferências quebradas ou grupos duplicados são tratados sem interromper o painel', () => {
  assert.deepEqual(parseStoredObject('{json inválido}', {}), {});
  assert.deepEqual(parseStoredObject('[]', {}), {});
  assert.deepEqual(normalizeGroups({ 0: ['Davi', 'Davi', 123], 1: 'erro', 2: ['Davi', 'Lili'] }), {
    0: ['Davi'], 1: [], 2: ['Lili']
  });
});

test('soltar antes, depois ou no fim reordena o grupo na mesma coluna', () => {
  const reordered = applyDropToGroups(saved, 'Igor', 0, ['Germano'], 'Germano');
  assert.deepEqual(reordered[0], ['Igor', 'Germano']);
  assert.deepEqual(applyDropToGroups(reordered, 'Igor', 0, ['Germano']), saved);
});

test('soltar em outra coluna mantém a ordem local e fixa os cartões visíveis do destino', () => {
  const layout = { 0: ['Germano', 'Igor'], 1: ['Lili'], 2: ['Ausente'] };
  const moved = applyDropToGroups(layout, 'Igor', 2, ['Davi'], 'Davi');
  assert.deepEqual(moved, { 0: ['Germano'], 1: ['Lili'], 2: ['Igor', 'Davi', 'Ausente'] });
  assert.deepEqual(layout[0], ['Germano', 'Igor']);
  assert.deepEqual(getVisibleLayout(layout, agents, false).rotatingAgents.map(agent => agent.name), ['Davi']);
});

test('Pendentes pode compartilhar a coluna e reaparece na mesma posição', () => {
  const moved = applyDropToGroups(saved, PENDING_CARD, 0, ['Germano', 'Igor'], 'Igor');
  assert.deepEqual(getVisibleLayout(moved, agents, true).slots[0], ['Germano', PENDING_CARD, 'Igor']);
  assert.deepEqual(getVisibleLayout(moved, agents, false).slots[0], ['Germano', 'Igor']);
  const movedAgain = applyDropToGroups(moved, PENDING_CARD, 2, ['Davi']);
  assert.deepEqual(getVisibleLayout(movedAgain, agents, true).slots, [['Germano', 'Igor'], ['Lili'], ['Davi', PENDING_CARD]]);
});

test('as três colunas aceitam destino e posições fora da grade são ignoradas', () => {
  assert.deepEqual(applyDropToGroups(saved, 'Davi', 3, []), saved);
  assert.deepEqual(applyDropToGroups(saved, '', 1, []), saved);
  assert.deepEqual(applyDropToGroups(saved, 'Davi', 1, []), { 0: ['Germano', 'Igor'], 1: ['Davi', 'Lili'], 2: [] });
});

test('a ordem automática é global e preenche as duas colunas por linha', () => {
  const names = (mode, stacked = false) => distributeAgents(
    [[PENDING_CARD], [], []],
    [['Zeca', 2], ['Ana', 1], ['Davi', 4], ['Bruno', 2], ['Igor', 1]]
      .map(([name, count]) => ({ name, tickets: Array(count).fill({}) })),
    0, mode, new Map(), stacked
  ).map(bucket => bucket.map(agent => agent.name));
  assert.equal(normalizeOrder('inválida'), 'livre');
  assert.deepEqual(names('alfabetica'), [[], ['Ana', 'Davi', 'Zeca'], ['Bruno', 'Igor']]);
  assert.deepEqual(names('atendimentos'), [[], ['Davi', 'Zeca', 'Igor'], ['Bruno', 'Ana']]);
  assert.equal(normalizeOrder('menos-atendimentos'), 'menos-atendimentos');
  assert.deepEqual(names('menos-atendimentos'), [[], ['Ana', 'Bruno', 'Davi'], ['Igor', 'Zeca']]);
  assert.deepEqual(names('menos-atendimentos', true), [[], ['Ana', 'Igor', 'Bruno'], ['Zeca', 'Davi']]);
  assert.deepEqual(names('alfabetica', true), [[], ['Ana', 'Bruno', 'Davi'], ['Igor', 'Zeca']]);
});

test('no modo livre, o novo analista entra na coluna menor e os anteriores ficam no lugar', () => {
  const slots = [[PENDING_CARD], ['Ana', 'Bruno', 'Davi'], ['Igor']];
  const placements = new Map([['Lili', 2]]);
  const assigned = distributeAgents(slots, [{ name: 'Lili' }, { name: 'Caio' }], 0, 'livre', placements, false);
  assert.deepEqual(assigned.map(bucket => bucket.map(agent => agent.name)), [[], [], ['Lili', 'Caio']]);
  assert.deepEqual([...placements], [['Lili', 2], ['Caio', 2]]);
  distributeAgents(slots, [{ name: 'Caio' }], 0, 'livre', placements, false);
  assert.deepEqual([...placements], [['Caio', 2]]);
});
