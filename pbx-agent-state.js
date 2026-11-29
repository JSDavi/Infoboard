function normalizeAnalystName(name) {
  return String(name ?? '').normalize('NFD').replace(/\p{M}/gu, '')
    .trim().toLowerCase().replace(/\s+/g, ' ');
}

function getAnalystPbxMapping(agent, map) {
  const code = String(agent.code ?? agent.extension ?? '').trim();
  const entries = Object.entries(map).filter(([, value]) => value != null);
  if (code) {
    const matches = entries.filter(([, value]) => String(value.npxCode ?? '') === code);
    if (matches.length) return matches.length === 1 ? matches[0][1] : null;
  }

  const name = normalizeAnalystName(agent.name);
  if (!name) return null;
  const legacy = entries.filter(([, value]) => !value.npxCode);
  const exact = legacy.filter(([key]) => normalizeAnalystName(key) === name);
  if (exact.length) return exact.length === 1 ? exact[0][1] : null;

  const aliases = legacy.filter(([key]) => {
    const candidate = normalizeAnalystName(key);
    return candidate && (candidate.startsWith(name + ' ') || name.startsWith(candidate + ' '));
  });
  return aliases.length === 1 ? aliases[0][1] : null;
}

function getMappedPbxObservation(agent, map, pbxData) {
  const mapping = getAnalystPbxMapping(agent, map);
  const ramal = (typeof mapping === 'object' ? mapping?.ramal : mapping) || null;
  const pbxInfo = ramal ? pbxData[ramal] : undefined;
  const expectedUsername = String(mapping?.pbxUsername ?? '').trim().toLowerCase();
  const matchesDevice = !expectedUsername ||
    String(pbxInfo?.username ?? '').toLowerCase() === expectedUsername;
  return { ramal, pbxInfo: matchesDevice ? pbxInfo : undefined, mappedQueue: mapping?.departamento };
}

// O registro SIP pertence ao ramal, não à fila em que o monitor NPX o exibe.
// Aplicamos a desconexão PBX confirmada em qualquer fila, preservando a
// precedência dos cards PBX livres/ocupados no departamento cadastrado.
function applyPbxObservationToAgent(agent, { pbxInfo, ramal, mappedQueue, currentQueue }) {
  const confirmed = !!ramal && ['Offline', 'Free', 'Busy'].includes(pbxInfo?.status);
  agent.pbxMonitorConfirmed = confirmed;
  if (!confirmed) return;

  if (mappedQueue !== currentQueue) {
    if (pbxInfo.status === 'Offline') agent.pbxStatus = 'Offline';
    return;
  }

  agent.pbxStatus = pbxInfo.status;
  agent.pbxExtension = String(ramal);
  agent.pbxNumber = pbxInfo.number;
  agent.pbxDuration = pbxInfo.duration;
  agent.pbxDurationStr = pbxInfo.durationStr;
  agent.pbxDirection = pbxInfo.direction;
}

module.exports = { applyPbxObservationToAgent, getMappedPbxObservation };
