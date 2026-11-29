const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchPublicSefazDocumentStatus, fetchPublicSefazStatuses } = require('../sefaz-public');

const checkedAt = '2026-11-26T19:30:00.000Z';

function response(tipo = 'nfe', situacao = 'normal', overrides = {}) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    data: {
      tipo,
      consultado_em: '2026-11-26T19:29:58+00:00',
      estados: [
        { uf: 'RS', situacao: 'parada' },
        { uf: 'CE', situacao, tempo_medio: 0, svc_disponivel: false }
      ],
      ...overrides
    }
  };
}

function run(mockResponse, options = {}) {
  return fetchPublicSefazDocumentStatus(
    { get: async () => mockResponse }, 'nfe', { checkedAt, ...options }
  );
}

test('consulta os quatro endpoints públicos em JSON e usa a situação do Ceará', async () => {
  const calls = [];
  const axios = {
    async get(url, options) {
      calls.push(url);
      assert.equal(options.headers.Accept, 'application/json');
      assert.equal(options.responseType, 'json');
      assert.equal(options.timeout, 10000);
      assert.equal(options.headers.Authorization, undefined);
      return response(url.split('/').at(-1));
    }
  };
  const results = await fetchPublicSefazStatuses(axios, { checkedAt });
  assert.deepEqual(calls, ['nfe', 'nfce', 'cte', 'mdfe'].map(
    tipo => `https://integranotas.com.br/api/sefaz/${tipo}`
  ));
  for (const [i, result] of Object.values(results).entries()) {
    assert.equal(result.status, 'OK');
    assert.equal(result.uf, 'CE');
    assert.equal(result.provider, 'IntegraNotas');
    assert.equal(result.source, calls[i]);
    assert.equal(result.checkedAt, checkedAt);
    assert.equal(result.latency, null);
  }
});

test('converte as situações do provedor nos estados aceitos pelo painel', async () => {
  const statuses = [
    ['normal', 'OK'],
    ['instavel', 'WARNING'],
    ['lenta', 'WARNING'],
    ['parada', 'DANGER'],
    ['contingencia', 'CONTINGENCY'],
    ['sem_servico', 'UNKNOWN'],
    ['valor_desconhecido', 'UNKNOWN'],
    ['constructor', 'UNKNOWN']
  ];
  for (const [providerStatus, expected] of statuses) {
    assert.equal((await run(response('nfe', providerStatus))).status, expected, providerStatus);
  }
});

test('disponibilidade de SVC por si só não indica contingência ativa', async () => {
  const input = response('nfe', 'normal', {
    estados: [{ uf: 'CE', situacao: 'normal', svc_disponivel: true }]
  });
  assert.equal((await run(input)).status, 'OK');
});

test('exige um único registro para a UF e o tipo do documento solicitado', async () => {
  const ce = { uf: 'CE', situacao: 'normal' };
  assert.equal((await run(response('nfe', 'normal', { estados: [ce, ce] }))).status, 'UNKNOWN');
  assert.equal((await run(response(), { uf: 'BA' })).status, 'UNKNOWN');
  assert.equal((await run(response(), { uf: 'rs' })).status, 'DANGER');
  assert.equal((await run(response('nfce'))).status, 'UNKNOWN');
});

test('rejeita respostas sem horário, antigas ou no futuro além da tolerância', async () => {
  for (const time of [undefined, 'inválido', '2026-11-26', '2026-11-26T19:26:59Z', '2026-11-26T19:31:01Z']) {
    const r = await run(response('nfe', 'normal', { consultado_em: time }));
    assert.equal(r.status, 'UNKNOWN');
    assert.match(r.detail, /horário de consulta/);
  }
  assert.equal((await run(response('nfe', 'normal', {
    consultado_em: '2026-11-26T16:30:00-03:00'
  }))).status, 'OK');
});

test('distingue HTML, formato antigo e erros HTTP ou de rede', async () => {
  const html = await run({
    status: 200,
    headers: { 'content-type': 'text/html' },
    data: '<html>Monitor</html>'
  });
  assert.equal(html.status, 'UNKNOWN');
  assert.match(html.detail, /diferente de JSON/);

  const legacy = await run({ ...response(), data: { dados: { labels: ['CE'] } } });
  assert.equal(legacy.status, 'UNKNOWN');
  assert.match(legacy.detail, /Formato inválido/);
  assert.equal((await run({ ...response(), status: 503 })).status, 'UNKNOWN');

  const timeout = await fetchPublicSefazDocumentStatus({
    async get() { throw new Error('timeout'); }
  }, 'nfe', { checkedAt });
  assert.equal(timeout.status, 'UNKNOWN');
  assert.equal(timeout.latency, null);
});

test('a falha de um documento não apaga os resultados válidos dos demais', async () => {
  const results = await fetchPublicSefazStatuses({
    async get(url) {
      const tipo = url.split('/').at(-1);
      if (tipo === 'cte') throw new Error('timeout');
      return response(tipo);
    }
  }, { checkedAt });
  assert.deepEqual(Object.values(results).map(result => result.status), ['OK', 'OK', 'UNKNOWN', 'OK']);
});
