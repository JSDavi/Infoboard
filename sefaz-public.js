// API pública de disponibilidade da SEFAZ por UF.
const INTEGRANOTAS_BASE_URL = 'https://integranotas.com.br/api/sefaz';
const INTEGRANOTAS_PROVIDER = 'IntegraNotas';
const DEFAULT_UF = 'CE';
const DOCUMENT_TYPES = Object.freeze(['nfe', 'nfce', 'cte', 'mdfe']);
const MAX_SOURCE_AGE_MS = 3 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;

const STATUS_BY_SITUATION = new Map([
  ['normal', { status: 'OK', description: 'operação normal' }],
  ['instavel', { status: 'WARNING', description: 'instabilidade' }],
  ['lenta', { status: 'WARNING', description: 'lentidão' }],
  ['parada', { status: 'DANGER', description: 'indisponibilidade' }],
  ['contingencia', { status: 'CONTINGENCY', description: 'contingência ativa' }],
  ['sem_servico', { status: 'UNKNOWN', description: 'sem dados para o serviço' }]
]);

function parseIntegraNotasMonitor(payload, documentType, result) {
  if (payload?.tipo !== documentType || !Array.isArray(payload.estados)) {
    return { ...result, detail: 'Formato inválido na resposta do IntegraNotas' };
  }

  const sourceCheckedAt = payload.consultado_em;
  const timestamp = typeof sourceCheckedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(sourceCheckedAt)
    ? Date.parse(sourceCheckedAt)
    : NaN;
  const age = Date.parse(result.checkedAt) - timestamp;
  if (!Number.isFinite(age) || age < -MAX_CLOCK_SKEW_MS || age > MAX_SOURCE_AGE_MS) {
    return { ...result, detail: 'IntegraNotas sem horário de consulta recente e válido' };
  }

  const states = payload.estados.filter(entry => entry?.uf === result.uf);
  if (states.length !== 1) {
    return { ...result, detail: `UF ${result.uf} ausente ou duplicada no IntegraNotas` };
  }

  const reading = STATUS_BY_SITUATION.get(states[0].situacao);
  if (!reading) {
    return { ...result, detail: `Situação desconhecida para a UF ${result.uf} no IntegraNotas` };
  }

  return {
    ...result,
    status: reading.status,
    detail: `IntegraNotas (${result.uf}): ${reading.description}`
  };
}

async function fetchPublicSefazDocumentStatus(axiosClient, documentType, options = {}) {
  const key = String(documentType || '').trim().toLowerCase();
  const uf = String(options.uf || DEFAULT_UF).trim().toUpperCase() || DEFAULT_UF;
  const source = DOCUMENT_TYPES.includes(key) ? `${INTEGRANOTAS_BASE_URL}/${key}` : null;
  const result = {
    status: 'UNKNOWN',
    detail: 'Não foi possível consultar o monitor público IntegraNotas',
    uf,
    component: uf,
    provider: INTEGRANOTAS_PROVIDER,
    source: source || INTEGRANOTAS_BASE_URL,
    checkedAt: options.checkedAt || new Date().toISOString(),
    latency: null
  };

  if (!source) return result;

  try {
    const response = await axiosClient.get(source, {
      timeout: 10000,
      maxRedirects: 3,
      maxContentLength: 256 * 1024,
      responseType: 'json',
      headers: { Accept: 'application/json', 'User-Agent': 'InfoBoard/1.1 (monitor fiscal)' }
    });

    if (response?.status !== 200) return result;
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers?.['content-type'] || '')) {
      return { ...result, detail: 'IntegraNotas retornou um conteúdo diferente de JSON' };
    }

    return parseIntegraNotasMonitor(response.data, key, result);
  } catch (_) {
    return result;
  }
}

async function fetchPublicSefazStatuses(axiosClient, options = {}) {
  const checkedAt = options.checkedAt || new Date().toISOString();
  const entries = await Promise.all(
    DOCUMENT_TYPES.map(async documentType => [
      documentType,
      await fetchPublicSefazDocumentStatus(axiosClient, documentType, { ...options, checkedAt })
    ])
  );
  return Object.fromEntries(entries);
}

module.exports = { fetchPublicSefazDocumentStatus, fetchPublicSefazStatuses };
