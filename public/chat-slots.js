// Regras de fixação do PrixChat compartilhadas entre o painel e os testes.
(function (root) {
  'use strict';

  const PENDING_CARD = '@infoboard/pendentes';

  function parseStoredObject(raw, fallback = {}) {
    try {
      const value = JSON.parse(raw || 'null');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
    } catch {
      return fallback;
    }
  }

  function normalizeGroups(savedGroups) {
    const groups = { 0: [], 1: [], 2: [] };
    const used = new Set();
    for (let slot = 0; slot < 3; slot++) {
      const members = savedGroups && savedGroups[slot];
      if (!Array.isArray(members)) continue;
      for (const name of members) {
        if (typeof name === 'string' && name.length > 0 && !used.has(name)) {
          groups[slot].push(name);
          used.add(name);
        }
      }
    }
    return groups;
  }

  function migrateGroups(savedGroups, showPending) {
    const groups = normalizeGroups(savedGroups);
    return showPending
      ? { 0: [], 1: groups[0], 2: [...groups[1], ...groups[2]] }
      : groups;
  }

  function getVisibleLayout(savedGroups, busyAgents, showPending) {
    const activeNames = new Set(busyAgents.map(agent => agent.name));
    if (showPending) activeNames.add(PENDING_CARD);
    const slots = Object.values(normalizeGroups(savedGroups))
      .map(members => members.filter(name => activeNames.has(name)));

    let pendingSlot = slots.findIndex(members => members.includes(PENDING_CARD));
    if (showPending && pendingSlot === -1) {
      pendingSlot = 0;
      slots[pendingSlot].unshift(PENDING_CARD);
    }

    const pinnedNames = new Set(slots.flat());
    return {
      slots,
      pendingSlot,
      rotatingAgents: busyAgents.filter(agent => !pinnedNames.has(agent.name))
    };
  }

  function normalizeOrder(mode) {
    return ['livre', 'alfabetica', 'atendimentos', 'menos-atendimentos'].includes(mode) ? mode : 'livre';
  }

  function distributeAgents(slots, agents, pendingSlot, mode, placements, stacked) {
    const available = slots.map((_, index) => index).filter(index => index !== pendingSlot);
    const buckets = slots.map(() => []);
    const byName = new Map(agents.map(agent => [agent.name, agent]));
    const compareNames = (a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base', numeric: true });

    if (mode !== 'livre') {
      const sorted = [...agents].sort((a, b) => {
        if (mode === 'alfabetica') return compareNames(a, b);
        const difference = a.tickets.length - b.tickets.length;
        return (mode === 'atendimentos' ? -difference : difference) || compareNames(a, b);
      });
      if (stacked) {
        // Em uma coluna na tela, lê-se um grupo inteiro antes do próximo.
        const size = Math.floor(sorted.length / available.length);
        let start = 0;
        available.forEach((slot, index) => {
          const end = start + size + (index < sorted.length % available.length ? 1 : 0);
          buckets[slot].push(...sorted.slice(start, end));
          start = end;
        });
      } else {
        sorted.forEach((agent, index) => buckets[available[index % available.length]].push(agent));
      }
      return buckets;
    }

    // Mantém os cartões automáticos onde estavam até saírem da lista.
    for (const [name, slot] of placements) {
      if (byName.has(name) && available.includes(slot)) buckets[slot].push(byName.get(name));
      else placements.delete(name);
    }
    for (const agent of agents) {
      if (placements.has(agent.name)) continue;
      const size = slot => slots[slot].length + buckets[slot].length;
      const slot = available.reduce((smallest, candidate) => size(candidate) < size(smallest) ? candidate : smallest);
      buckets[slot].push(agent);
      placements.set(agent.name, slot);
    }
    return buckets;
  }

  function applyDropToGroups(savedGroups, draggedName, slot, visibleNames, beforeName) {
    const groups = normalizeGroups(savedGroups);
    if (typeof draggedName !== 'string' || !draggedName ||
        !Number.isInteger(slot) || slot < 0 || slot >= 3) return groups;

    const visible = visibleNames.filter(name => name !== draggedName);
    const index = visible.indexOf(beforeName);
    visible.splice(index === -1 ? visible.length : index, 0, draggedName);

    // Persistir a ordem visível também mantém os cartões que estavam no carrossel no destino.
    const arranged = new Set(visible);
    for (const key of Object.keys(groups)) {
      groups[key] = groups[key].filter(name => !arranged.has(name));
    }
    groups[slot].unshift(...visible);
    return groups;
  }

  const api = { PENDING_CARD, parseStoredObject, normalizeGroups, migrateGroups, getVisibleLayout,
    normalizeOrder, distributeAgents, applyDropToGroups };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InfoBoardChatSlots = api;
})(typeof window !== 'undefined' ? window : globalThis);
