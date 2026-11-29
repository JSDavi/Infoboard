const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const source = script.slice(script.indexOf('function setVoiceQueueStale('), script.indexOf('// Atualiza o Status de Conexão'));

test('resposta 401 limpa dados e mostra acesso restrito, sem pedir login', async () => {
  const rendered = [];
  const elements = new Map();
  const sandbox = {
    Date, AbortSignal, dataRequestPending: false, lastChatData: { pending: [{ client: 'anterior' }] }, chatPointerDown: true,
    document: { getElementById: id => {
      if (!elements.has(id)) elements.set(id, { style: {}, className: '', textContent: '' });
      return elements.get(id);
    } },
    fetch: async () => ({ status: 401, ok: false }),
    renderInstallations: data => { sandbox.installations = data; },
    finishChatDrag() { sandbox.dragFinished = true; },
    updateUI: data => rendered.push(data),
    setConnectionStatus: (...args) => { sandbox.connectionStatus = args; },
    startCountdownTimer() { throw new Error('Não iniciar contador sem autorização'); },
    console: { error() { throw new Error('401 não é falha de rede'); } }
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(source, context);
  await context.fetchData();
  assert.equal(sandbox.lastChatData, null);
  assert.equal(sandbox.installations.status, 'restricted');
  assert.equal(sandbox.dragFinished, true);
  assert.equal(sandbox.chatPointerDown, false);
  assert.equal(sandbox.loginUpdated, undefined);
  assert.equal(rendered.length, 1);
  assert.deepEqual(Object.values(rendered[0].departments).map(d => d.agents.length), [0, 0, 0, 0, 0]);
  assert.equal(rendered[0].prixchat.agents.length, 0);
  assert.equal(elements.get('npx-alert-message').textContent, 'Acesso à leitura permitido somente na rede interna autorizada.');
  assert.equal(sandbox.connectionStatus[2], 'ACESSO RESTRITO');
});

test('atualizações concorrentes compartilham a janela da consulta em andamento', async () => {
  let requests = 0;
  let resolveRequest;
  const context = vm.createContext({
    Date, AbortSignal, dataRequestPending: false, renderInstallations() {}, updateUI() {},
    document: { getElementById: () => ({ textContent: '' }) },
    fetch() {
      requests++;
      return new Promise(resolve => { resolveRequest = resolve; });
    }
  });
  vm.runInContext(source, context);
  const first = context.fetchData();
  await context.fetchData();
  assert.equal(requests, 1);
  resolveRequest({ ok: true, json: async () => ({}) });
  await first;
  const next = context.fetchData();
  assert.equal(requests, 2);
  resolveRequest({ ok: true, json: async () => ({}) });
  await next;
  assert.equal(context.dataRequestPending, false);
});

test('a fila de Voz indica coleta desatualizada até receber uma resposta válida', async () => {
  const status = { textContent: '' };
  let fails = true;
  const context = vm.createContext({
    Date, AbortSignal, dataRequestPending: false, lastInstallationSnapshot: null,
    document: { getElementById: () => status },
    renderInstallations() {}, updateUI() {}, setConnectionStatus() {},
    console: { error() {} },
    fetch: async () => {
      if (fails) throw new Error('indisponivel');
      return { ok: true, json: async () => ({}) };
    }
  });
  vm.runInContext(source, context);
  await context.fetchData();
  assert.equal(status.textContent, 'Fila e espera desatualizadas');
  fails = false;
  await context.fetchData();
  assert.equal(status.textContent, '');
});
