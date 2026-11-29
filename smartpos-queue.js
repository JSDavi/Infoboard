'use strict';

const LIVE_URL = 'https://smartpos-infobrasil.ai.studio/api/v1/war-room/live';
const POLL_INTERVAL = 25_000;
const MAX_RETRY_INTERVAL = 120_000;
const text = value => typeof value === 'string' ? value.trim() : '';

function getRequestedTime(item) {
  for (const value of [text(item.timestamp_criacao), text(item.data_solicitacao)]) {
    const date = value.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1');
    if (!/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date)) continue;
    const timestamp = Date.parse(date);
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return null;
}

function getWaitStatus(urgency, minutes) {
  const label = text(urgency).toLowerCase();
  if (urgency === true || urgency === 1 || /^(critical|alta|urgente|cr[ií]tica)$/.test(label)) return 'critical';
  if (label === 'warning' || label === 'normal') return label;
  // Faixas do Modo TV do SmartPOS quando a integração não informa a urgência.
  return minutes >= 360 ? 'critical' : minutes >= 120 ? 'warning' : 'normal';
}

function normalizeQueue(data) {
  if (!Array.isArray(data?.fila_homologacao) || !Number.isFinite(Date.parse(data.timestamp)) ||
      data.fila_homologacao.some(item => typeof item?.status !== 'string' || typeof item.plataforma !== 'string')) {
    throw new Error('Resposta inválida da fila SmartPOS');
  }
  const snapshotTime = Date.parse(data.timestamp);
  const queue = data.fila_homologacao
    .filter(item => item.status === 'PENDENTE' && ['TEF', 'SmartPOS'].includes(item.plataforma))
    .map(item => {
      const reference = text(item.codigo_referencia);
      const requestedTime = getRequestedTime(item);
      const minutes = Number.isFinite(item.minutos_esperando) && item.minutos_esperando >= 0
        ? item.minutos_esperando
        : requestedTime === null ? null : Math.max(0, Math.floor((snapshotTime - requestedTime) / 60_000));
      const waitStatus = getWaitStatus(item.urgencia, minutes);
      // A identificação TEF da API pode conter o documento do cliente.
      return {
        client: text(item.cliente) || 'Cliente sem nome',
        platform: item.plataforma,
        status: text(item.status_original),
        reference: item.plataforma === 'TEF' && /^\d{11,14}$/.test(reference.replace(/[.\-/\s]/g, '')) ? '' : reference,
        acquirer: text(item.adquirente),
        terminals: Number.isInteger(item.quantidade_pos) && item.quantidade_pos >= 0 ? item.quantidade_pos : null,
        owner: text(item.responsavel),
        waiting: text(item.tempo_espera),
        minutes,
        waitStatus,
        urgent: waitStatus === 'critical',
        requestedTime,
        requestedAt: text(item.timestamp_criacao) || text(item.data_solicitacao)
      };
    });
  queue.sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1) ||
    (a.requestedTime ?? Infinity) - (b.requestedTime ?? Infinity) || a.client.localeCompare(b.client, 'pt-BR'));
  return { timestamp: data.timestamp, queue: queue.map(({ requestedTime, ...item }) => item) };
}

function startSmartposQueue(apiKey, { fetchData = fetch, schedule = setTimeout } = {}) {
  let snapshot = null;
  let status = apiKey ? 'connecting' : 'unconfigured';
  let delay = POLL_INTERVAL;

  async function poll() {
    try {
      const response = await fetchData(LIVE_URL, {
        headers: { 'x-api-key': apiKey },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) throw new Error('Falha na consulta SmartPOS');
      snapshot = normalizeQueue(await response.json());
      status = 'ready';
      delay = POLL_INTERVAL;
    } catch {
      status = snapshot ? 'stale' : 'unavailable';
      delay = Math.min(delay * 2, MAX_RETRY_INTERVAL);
    }
    schedule(poll, delay).unref?.();
  }

  if (apiKey) schedule(poll, 0).unref?.();
  return () => ({ ...snapshot, status });
}

module.exports = { startSmartposQueue };
