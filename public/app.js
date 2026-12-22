// Configurações e Estado Global do Frontend
const CONFIG = {
  limits: {
    queue: { warning: 2, critical: 4 },
    wait: { warning: 180, critical: 300 } // em segundos
  },
  updateInterval: 3000 // atualiza a cada 3 segundos
};
let previousTotalQueue = 0;
const escapePanelHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeChatSector = sector => {
  const value = String(sector ?? '').toLowerCase();
  return ['suporte', 'comercial', 'financeiro', 'sped'].includes(value) ? value : 'outros';
};
let chatCarouselIndex = 0;
let chatCarouselPages = 1;
let lastChatData = null; // Armazena a última resposta real obtida do PrixChat
// Agrupamento por slots (0 = esquerda, 1 = centro, 2 = direita).
function readChatPreference(key, fallback) {
  try {
    return InfoBoardChatSlots.parseStoredObject(localStorage.getItem(key), fallback);
  } catch {
    return fallback; // Storage indisponível: inicia com preferências padrão.
  }
}
const CHAT_LAYOUT_STORAGE = 'chat_slot_groups_v2';
const CHAT_ORDER_STORAGE = 'chat_order';
const PRIX_PANELS_STORAGE = 'prix_panels';
const { PENDING_CARD } = InfoBoardChatSlots;
const savedChatLayout = readChatPreference(CHAT_LAYOUT_STORAGE, null);
let chatSlotGroups = savedChatLayout ? InfoBoardChatSlots.normalizeGroups(savedChatLayout) : null;
let chatOrder = InfoBoardChatSlots.normalizeOrder(readChatPreference(CHAT_ORDER_STORAGE, {}).mode);
const freeChatPlacements = new Map();
let previousPendingSlot = -1;
let openChatAnalyst = null;
let renderedChatDetails = '';
let carouselPaused = false;
let carouselUserChoice = false;
let chatPointerDown = false;
let chatDraggedCard = null;
let chatDropTarget = null;
const voiceCardMarkup = new WeakMap();
const expandedAnalysts = new Set(); // Armazena as chaves dos analistas com card expandido por clique
let dataRequestPending = false;

function saveChatPreference(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // O painel segue funcionando em navegadores com armazenamento desabilitado.
  }
}

let lastInstallationSnapshot;

function canScrollInstallations(list) {
  return list.clientHeight > 0 && list.scrollHeight - list.clientHeight > 1;
}

function updateInstallationScrollControl(list) {
  document.getElementById('installations-scroll-toggle').hidden = !canScrollInstallations(list);
}

function advanceInstallationQueue(list, behavior = 'smooth') {
  if (!canScrollInstallations(list)) return;
  const limit = list.scrollHeight - list.clientHeight;
  if (list.scrollTop >= limit - 1) {
    list.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }

  const top = list.getBoundingClientRect().top + list.clientTop;
  const bottom = top + list.clientHeight;
  let step = list.clientHeight * 0.8;
  for (const row of list.children) {
    const rect = row.getBoundingClientRect();
    if (rect.top >= bottom) break;
    if (rect.top > top + 1 && rect.bottom > bottom + 1) {
      step = rect.top - top;
      break;
    }
  }
  list.scrollTo({ top: Math.min(limit, list.scrollTop + step), behavior });
}

function initInstallationList() {
  const list = document.getElementById('installations-queue');
  const toggle = document.getElementById('installations-scroll-toggle');
  const dialog = document.getElementById('installation-details');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const scrollPauseMs = 12_000;
  let userEnabled;
  let pointerOver = false;
  let manualUntil = 0;
  let advanceTimer;
  let autoScrolling = false;
  const enabled = () => userEnabled ?? !reducedMotion.matches;

  function updateToggle() {
    const label = enabled() ? 'Pausar rolagem automática' : 'Retomar rolagem automática';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.firstElementChild.classList.toggle('fa-pause', enabled());
    toggle.firstElementChild.classList.toggle('fa-play', !enabled());
  }

  toggle.addEventListener('click', () => {
    userEnabled = !enabled();
    if (!userEnabled) list.scrollTo({ top: list.scrollTop, behavior: 'instant' });
    updateToggle();
  });
  reducedMotion.addEventListener('change', updateToggle);
  list.addEventListener('pointerenter', event => {
    if (event.pointerType === 'touch') return;
    pointerOver = true;
    list.scrollTo({ top: list.scrollTop, behavior: 'instant' });
  });
  list.addEventListener('pointerleave', () => { pointerOver = false; });
  list.addEventListener('pointerdown', () => { manualUntil = Date.now() + 8000; });
  list.addEventListener('click', openInstallationDetails);
  new ResizeObserver(() => updateInstallationScrollControl(list)).observe(list);
  updateToggle();

  function scheduleAdvance() {
    clearTimeout(advanceTimer);
    advanceTimer = setTimeout(advance, scrollPauseMs);
  }

  function advance() {
    scheduleAdvance();
    autoScrolling = false;
    if (!enabled() || document.hidden || pointerOver || list.contains(document.activeElement) ||
        dialog.open || Date.now() < manualUntil || !canScrollInstallations(list)) return;
    autoScrolling = true;
    advanceInstallationQueue(list, reducedMotion.matches ? 'instant' : 'smooth');
  }

  list.addEventListener('scrollend', () => {
    if (!autoScrolling) return;
    autoScrolling = false;
    scheduleAdvance();
  });
  scheduleAdvance();
}

function renderInstallations(snapshot = { status: 'unavailable' }) {
  const status = document.getElementById('installations-status');
  const list = document.getElementById('installations-queue');
  const dialog = document.getElementById('installation-details');
  const queue = snapshot.queue || [];
  const time = snapshot.timestamp && new Date(snapshot.timestamp).toLocaleTimeString('pt-BR', {
    hour: '2-digit', minute: '2-digit', timeZone: 'America/Fortaleza'
  });
  const summaries = {
    connecting: 'Conectando à fila de instalações…',
    unconfigured: 'Aguardando configuração da integração.',
    unavailable: 'Fila de instalações indisponível no momento.',
    restricted: 'Fila disponível na rede interna autorizada.',
    stale: 'Dados desatualizados' + (time ? ' · Última atualização às ' + time : '')
  };
  const tef = queue.filter(item => item.platform === 'TEF').length;
  const urgent = queue.filter(item => item.urgent).length;
  const urgentBadge = document.getElementById('installations-urgent');
  const urgentLabel = urgent === 1 ? '1 urgente' : `${urgent} urgentes`;
  if (urgentBadge.textContent !== urgentLabel) urgentBadge.textContent = urgentLabel;
  urgentBadge.hidden = snapshot.status !== 'ready' || urgent === 0;
  const summary = snapshot.status !== 'ready' ? summaries[snapshot.status] || summaries.unavailable : (queue.length
    ? `${queue.length} na fila · TEF ${tef} · SmartPOS ${queue.length - tef}`
    : 'Nenhuma instalação pendente.');
  if (status.textContent !== summary) status.textContent = summary;
  status.dataset.state = snapshot.status;
  if (JSON.stringify(lastInstallationSnapshot?.queue || []) !== JSON.stringify(queue)) {
    const scrollTop = list.scrollTop;
    const focusedIndex = list.contains(document.activeElement) ? document.activeElement.dataset.installationIndex : null;
    const focusedItem = lastInstallationSnapshot?.queue?.[focusedIndex];
    list.innerHTML = queue.map((item, index) => {
      const waitStatus = item.urgent ? 'critical' : item.waitStatus === 'warning' ? 'warning' : 'normal';
      const waitLabel = { critical: 'Urgente', warning: 'Atenção', normal: '' }[waitStatus];
      return `
      <li><button type="button" class="installation-row" data-wait-status="${waitStatus}" data-installation-index="${index}" aria-haspopup="dialog">
        <span class="installation-platform" data-platform="${item.platform}">${item.platform}</span>
        <span class="installation-client">
          <strong class="installation-name">${escapePanelHtml(item.client)}</strong>
          <span class="installation-owner">${escapePanelHtml(item.owner || 'Sem responsável')}</span>
        </span>
        <span class="installation-wait">
          ${waitLabel ? `<span class="installation-wait-label">${waitLabel}</span>` : ''}
          <span>${escapePanelHtml(installationWait(item) || '—')}</span>
        </span>
        <i class="fa-solid fa-angle-right" aria-hidden="true"></i>
      </button></li>`;
    }).join('');
    list.scrollTop = scrollTop;
    if (focusedItem) {
      const index = queue.findIndex(item => item.client === focusedItem.client &&
        item.platform === focusedItem.platform && item.requestedAt === focusedItem.requestedAt &&
        item.reference === focusedItem.reference);
      list.children[index]?.firstElementChild.focus({ preventScroll: true });
    }
    updateInstallationScrollControl(list);
  }
  if (snapshot.status === 'restricted' && dialog.open) dialog.close();
  lastInstallationSnapshot = snapshot;
}

function installationWait(item) {
  if (item.waiting) return item.waiting;
  if (item.minutes == null) return '';
  const minutes = Math.floor(item.minutes);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function openInstallationDetails(event) {
  const button = event.target.closest('[data-installation-index]');
  const item = button && lastInstallationSnapshot?.queue?.[Number(button.dataset.installationIndex)];
  if (!item) return;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(item.requestedAt)
    ? item.requestedAt.split('-').reverse().join('/')
    : item.requestedAt.includes('T') && Number.isFinite(Date.parse(item.requestedAt))
      ? new Date(item.requestedAt).toLocaleString('pt-BR', {
        dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Fortaleza'
      })
      : item.requestedAt;
  const fields = [
    ['Situação', item.status || 'Pendente'],
    ['Solicitação', item.reference],
    ['Responsável', item.owner],
    ['Adquirente', item.acquirer],
    ['Terminais', item.terminals ?? 'Quantidade não informada'],
    ['Solicitado em', date],
    ['Tempo na fila', installationWait(item)]
  ];
  document.getElementById('installation-client').textContent = item.client;
  document.getElementById('installation-platform').textContent = item.platform + (item.urgent ? ' · Urgente' : '');
  document.getElementById('installation-fields').innerHTML = fields
    .filter(([, value]) => value !== '')
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${escapePanelHtml(value)}</dd></div>`)
    .join('');
  document.getElementById('installation-details').showModal();
}

function initPrixPanels() {
  const panels = document.getElementById('prix-panels');
  const overview = document.getElementById('prix-overview');
  const reserved = document.getElementById('prix-reserved');
  const splitter = document.getElementById('prix-splitter');
  const saved = readChatPreference(PRIX_PANELS_STORAGE, {});
  const min = Number(splitter.getAttribute('aria-valuemin'));
  const max = Number(splitter.getAttribute('aria-valuemax'));
  let topPercent = 50;
  let prixBelow = saved.prixBelow === true;
  let resizeStart = null;
  let draggedPane = null;

  function setHeight(percent) {
    topPercent = Math.round(Math.max(min, Math.min(max, percent)));
    panels.style.setProperty('--prix-top-height', topPercent + 'fr');
    panels.style.setProperty('--prix-bottom-height', (100 - topPercent) + 'fr');
    splitter.setAttribute('aria-valuenow', topPercent);
    splitter.setAttribute('aria-valuetext', topPercent + '% da altura disponível');
  }

  function setOrder() {
    const first = prixBelow ? reserved : overview;
    if (panels.firstElementChild !== first) {
      panels.insertBefore(first, splitter);
      panels.append(prixBelow ? overview : reserved);
    }
    splitter.setAttribute('aria-controls', first.id);
    overview.querySelector('.prix-pane-move').setAttribute('aria-label', 'Mover PrixChat para ' + (prixBelow ? 'cima' : 'baixo'));
    reserved.querySelector('.prix-pane-move').setAttribute('aria-label', 'Mover Monitor TEF para ' + (prixBelow ? 'baixo' : 'cima'));
  }

  function saveLayout() {
    saveChatPreference(PRIX_PANELS_STORAGE, { topPercent, prixBelow });
  }

  function swapPanels(handle) {
    prixBelow = !prixBelow;
    setOrder();
    saveLayout();
    handle.focus({ preventScroll: true });
  }

  function endPaneDrag() {
    draggedPane = null;
    panels.querySelector('.prix-pane-drop-target')?.classList.remove('prix-pane-drop-target');
  }

  setHeight(Number.isFinite(saved.topPercent) ? saved.topPercent : 50);
  setOrder();

  splitter.addEventListener('pointerdown', event => {
    if (event.button !== 0 || resizeStart) return;
    const height = panels.clientHeight - splitter.offsetHeight;
    if (height <= 0) return;
    event.preventDefault();
    splitter.focus({ preventScroll: true });
    resizeStart = { id: event.pointerId, y: event.clientY, percent: topPercent, height };
    splitter.setPointerCapture(event.pointerId);
  });
  splitter.addEventListener('pointermove', event => {
    if (event.pointerId !== resizeStart?.id) return;
    setHeight(resizeStart.percent + (event.clientY - resizeStart.y) * 100 / resizeStart.height);
  });
  splitter.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== resizeStart?.id) return;
    resizeStart = null;
    saveLayout();
  });
  splitter.addEventListener('keydown', event => {
    const next = { ArrowUp: topPercent - 5, ArrowDown: topPercent + 5, Home: min, End: max }[event.key];
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    setHeight(next);
    saveLayout();
  });

  for (const pane of [overview, reserved]) {
    const handle = pane.querySelector('.prix-pane-move');
    handle.addEventListener('click', () => swapPanels(handle));
    handle.addEventListener('dragstart', event => {
      draggedPane = pane;
      event.dataTransfer.setData('text/plain', pane.id);
      event.dataTransfer.effectAllowed = 'move';
    });
    handle.addEventListener('dragend', endPaneDrag);
    pane.addEventListener('dragover', event => {
      if (!draggedPane || draggedPane === pane) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      pane.classList.add('prix-pane-drop-target');
    });
    pane.addEventListener('dragleave', event => {
      if (!pane.contains(event.relatedTarget)) pane.classList.remove('prix-pane-drop-target');
    });
    pane.addEventListener('drop', event => {
      if (!draggedPane || draggedPane === pane) return;
      event.preventDefault();
      const sourceHandle = draggedPane.querySelector('.prix-pane-move');
      endPaneDrag();
      swapPanels(sourceHandle);
    });
  }
}

function initVoiceView() {
  const panel = document.getElementById('voice-half');
  const controls = panel.querySelector('.voice-view-switch');
  const buttons = [...controls.querySelectorAll('[data-voice-mode]')];
  const support = document.getElementById('InfoBrasil_Suporte');
  const others = document.getElementById('InfoBrasil_Outros_Setores');
  const storageKey = 'voice_view';

  function applyView(mode) {
    panel.dataset.voiceView = mode;
    support.classList.toggle('voice-compact', mode === 'others');
    others.classList.toggle('voice-compact', mode === 'support');
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.voiceMode === mode));
    }
  }

  const saved = readChatPreference(storageKey, {}).mode;
  applyView(buttons.some(button => button.dataset.voiceMode === saved) ? saved : 'balanced');
  controls.addEventListener('click', event => {
    const button = event.target.closest('[data-voice-mode]');
    if (!button) return;
    const mode = button.dataset.voiceMode;
    applyView(mode);
    saveChatPreference(storageKey, { mode });
  });
}

// Função para fixar/desafixar analista (compatível com slots)
function togglePinAgent(name, event) {
  event.stopPropagation();
  let foundInSlot = -1;
  for (let s in chatSlotGroups) {
    if (chatSlotGroups[s] && chatSlotGroups[s].includes(name)) {
      foundInSlot = parseInt(s);
      break;
    }
  }

  if (foundInSlot > -1) {
    // Desafixa: remove do slot e volta ao carrossel rotativo
    chatSlotGroups[foundInSlot] = chatSlotGroups[foundInSlot].filter(n => n !== name);
  } else {
    const targetSlot = event.currentTarget.closest('.chat-slot-zone').dataset.slotIndex;
    chatSlotGroups[targetSlot].push(name);
  }

  saveChatPreference(CHAT_LAYOUT_STORAGE, chatSlotGroups);
  renderPrixChat(lastChatData);
}

function handleChatDragStart(event) {
  chatDraggedCard = event.currentTarget.closest('[data-chat-card]');
  event.dataTransfer.setData('text/plain', chatDraggedCard.dataset.chatCard);
  event.dataTransfer.effectAllowed = 'move';
  const card = chatDraggedCard;
  requestAnimationFrame(() => {
    if (chatDraggedCard !== card) return;
    card.classList.add('chat-dragging');
    card.closest('#chat-kanban-board').classList.add('chat-is-dragging');
  });
}

function clearChatDropTarget() {
  chatDropTarget?.zone.classList.remove('chat-drag-over');
  chatDropTarget?.before?.classList.remove('chat-drop-before');
  chatDropTarget = null;
}

function getChatDropTarget(event) {
  const zone = event.currentTarget;
  const cards = [...zone.children].filter(card => card !== chatDraggedCard);
  const before = cards.find(card => {
    const { top, height } = card.getBoundingClientRect();
    return event.clientY < top + height / 2;
  });
  return { zone, cards, before };
}

function handleChatDragOver(event) {
  if (!chatDraggedCard) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const target = getChatDropTarget(event);
  if (chatDropTarget?.zone === target.zone && chatDropTarget.before === target.before) return;
  clearChatDropTarget();
  chatDropTarget = target;
  target.zone.classList.add('chat-drag-over');
  target.before?.classList.add('chat-drop-before');
}

function handleChatDragLeave(event) {
  if (chatDropTarget?.zone === event.currentTarget && !event.currentTarget.contains(event.relatedTarget)) {
    clearChatDropTarget();
  }
}

function finishChatDrag() {
  if (!chatDraggedCard) return;
  clearChatDropTarget();
  chatDraggedCard.classList.remove('chat-dragging');
  document.getElementById('chat-kanban-board').classList.remove('chat-is-dragging');
  chatDraggedCard = null;
  chatPointerDown = false;
  renderPrixChat(lastChatData);
}

function handleChatDrop(event) {
  if (!chatDraggedCard) return;
  event.preventDefault();
  const { zone, cards, before } = getChatDropTarget(event);
  const manualOrder = chatOrder === 'livre';
  const stayedInPlace = zone === chatDraggedCard.parentElement &&
    (!manualOrder || (before || null) === chatDraggedCard.nextElementSibling);
  if (!stayedInPlace) {
    movePrixCard(
      chatDraggedCard.dataset.chatCard, Number(zone.dataset.slotIndex),
      manualOrder ? cards : [],
      manualOrder ? before?.dataset.chatCard : undefined
    );
  }
  finishChatDrag();
}

function movePrixCard(card, slot, cards, before) {
  chatSlotGroups = InfoBoardChatSlots.applyDropToGroups(
    chatSlotGroups, card, slot, cards.map(item => item.dataset.chatCard), before
  );
  saveChatPreference(CHAT_LAYOUT_STORAGE, chatSlotGroups);
}

function initPrixReorder(settings) {
  const form = document.getElementById('prix-reorder');
  const { card, column, before } = form.elements;
  const result = document.getElementById('prix-reorder-result');
  const cardName = name => name === PENDING_CARD ? 'Pendentes' : name;
  const getActiveCards = () => [
    ...(lastChatData?.pending?.length ? [PENDING_CARD] : []),
    ...(chatOrder === 'livre' ? (lastChatData?.agents || [])
      .filter(agent => agent.tickets?.length).map(agent => agent.name) : [])
  ];
  const getDestinationCards = () => chatOrder === 'livre'
    ? [...document.querySelectorAll('#chat-kanban-board .chat-slot-zone[data-slot-index="' + column.value + '"] > [data-chat-card]')]
      .filter(item => item.dataset.chatCard !== card.value)
    : [];

  function updatePositions() {
    before.replaceChildren(new Option('Fim da coluna', ''), ...getDestinationCards()
      .map(item => new Option('Antes de ' + cardName(item.dataset.chatCard), item.dataset.chatCard)));
    before.disabled = chatOrder !== 'livre';
  }

  function updateCards() {
    const selected = card.value;
    const active = [...new Set(getActiveCards())];
    form.hidden = active.length === 0;
    card.replaceChildren(...active.map(name => new Option(cardName(name), name)));
    if (active.includes(selected)) card.value = selected;
    updatePositions();
    result.textContent = '';
  }

  settings.addEventListener('toggle', event => {
    if (event.newState === 'open') updateCards();
  });
  settings.addEventListener('change', event => {
    if (event.target.name === 'prix-order') updateCards();
  });
  card.addEventListener('change', updatePositions);
  column.addEventListener('change', updatePositions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = card.value;
    const destination = getDestinationCards();
    if (!getActiveCards().includes(name) || (before.value && !destination.some(item => item.dataset.chatCard === before.value))) {
      updateCards();
      result.textContent = 'O quadro mudou. Selecione o destino novamente.';
      return;
    }
    movePrixCard(name, Number(column.value), destination, before.value || undefined);
    renderPrixChat(lastChatData);
    updatePositions();
    result.textContent = cardName(name) + ' movido para a coluna ' + (Number(column.value) + 1) + '.';
  });
}

function setCarouselPaused(paused) {
  carouselPaused = paused;
  const button = document.getElementById('carousel-toggle-btn');
  const icon = document.getElementById('carousel-toggle-icon');
  const label = paused ? 'Retomar carrossel' : 'Pausar carrossel';
  button.setAttribute('aria-pressed', String(paused));
  button.setAttribute('aria-label', label);
  button.title = label;
  button.classList.toggle('paused', paused);
  icon.className = paused ? 'fa-solid fa-play' : 'fa-solid fa-pause';
}

window.toggleCarousel = function() {
  carouselUserChoice = true;
  setCarouselPaused(!carouselPaused);
};

// Inicializa a aplicação
document.addEventListener('DOMContentLoaded', () => {
  startClock();
  initTickerMotion();
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  setCarouselPaused(motionPreference.matches);
  motionPreference.addEventListener('change', event => {
    if (!carouselUserChoice) setCarouselPaused(event.matches);
  });
  initEventControls();
  document.addEventListener('click', event => {
    const button = event.target.closest('.details-btn');
    if (!button) return;
    const card = button.closest('.analyst-card');
    const key = card.dataset.voiceKey;
    const expanded = !expandedAnalysts.has(key);
    if (expanded) expandedAnalysts.add(key);
    else expandedAnalysts.delete(key);
    setVoiceMetricsExpanded(card, expanded);
  });
  loadColumnOrder(); // Restaura a ordem das colunas salva pelo usuário
  initDragAndDrop(); // Ativa o suporte a arrastar e soltar (Drag and Drop)
  initVoiceView();
  initPrixPanels();
  initInstallationList();
  const prixSettings = document.getElementById('prix-settings');
  for (const option of prixSettings.querySelectorAll('input[name="prix-order"]')) {
    option.checked = option.value === chatOrder;
  }
  prixSettings.addEventListener('change', event => {
    if (!event.target.matches('input[name="prix-order"]')) return;
    chatOrder = InfoBoardChatSlots.normalizeOrder(event.target.value);
    chatCarouselIndex = 0;
    saveChatPreference(CHAT_ORDER_STORAGE, { mode: chatOrder });
    if (lastChatData) renderPrixChat(lastChatData);
  });
  initPrixReorder(prixSettings);
  const prixDialog = document.getElementById('prix-details');
  prixDialog.addEventListener('close', () => {
    if (prixDialog.open) return;
    const trigger = Array.from(document.querySelectorAll('.chat-header-name'))
      .find(button => button.dataset.analyst === openChatAnalyst);
    openChatAnalyst = null;
    (trigger || document.querySelector('.prix-open-link')).focus();
  });
  const pendingDialog = document.getElementById('prix-pending-details');
  pendingDialog.addEventListener('close', () => {
    if (pendingDialog.open) return;
    const trigger = document.querySelector(`[data-pending-key="${CSS.escape(pendingDialog.dataset.pendingKey)}"]`);
    (trigger || document.getElementById('chat-kanban-board')).focus();
  });
  fetchData();
  
  // Ciclo principal de atualização
  setInterval(fetchData, CONFIG.updateInterval);

  // Previne congelamento quando a aba fica em 2º plano no modo "Projetar Tela" do Windows
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      fetchData();
    }
  });

  window.addEventListener('focus', () => {
    fetchData();
  });

  const board = document.getElementById('chat-kanban-board');
  board.addEventListener('pointerdown', event => {
    if (event.button === 0 && event.target.closest('[data-chat-card]')) chatPointerDown = true;
  });
  const releaseChatPointer = () => { chatPointerDown = false; };
  window.addEventListener('pointerup', releaseChatPointer, true);
  window.addEventListener('pointercancel', releaseChatPointer, true);
  window.addEventListener('blur', releaseChatPointer);
  new ResizeObserver(() => {
    if (lastChatData) renderPrixChat(lastChatData);
  }).observe(board);

  setInterval(() => {
    if (chatCarouselPages <= 1 || chatDraggedCard || chatPointerDown || carouselPaused ||
        openChatAnalyst !== null || pendingDialog.open || prixSettings.matches(':popover-open') || board.querySelector(':focus-visible')) return;
    chatCarouselIndex = (chatCarouselIndex + 1) % chatCarouselPages;
    renderPrixChat(lastChatData);
  }, 8000);
});

function initTickerMotion() {
  const ticker = document.getElementById('ticker-bar');
  const toggle = document.getElementById('ticker-motion-btn');
  const viewport = document.getElementById('ticker-viewport');
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let userChoice = false;

  function setMoving(moving) {
    ticker.dataset.scrollMode = moving ? 'moving' : 'manual';
    viewport.tabIndex = moving ? -1 : 0;
    viewport.scrollLeft = 0;
    toggle.textContent = moving ? 'Pausar' : 'Animar';
    toggle.setAttribute('aria-label', moving ? 'Pausar escala' : 'Animar escala');
  }

  toggle.addEventListener('click', () => {
    userChoice = true;
    setMoving(ticker.dataset.scrollMode !== 'moving');
  });
  preference.addEventListener('change', event => {
    if (!userChoice) setMoving(!event.matches);
  });
  setMoving(!preference.matches);
}

// Relógio digital em tempo real no cabeçalho e no letreiro fixo
function startClock() {
  const clockEl = document.getElementById('live-clock') || document.getElementById('current-time');
  const dateEl = document.getElementById('live-date') || document.getElementById('current-date');
  const tickerTimeEl = document.getElementById('ticker-time');
  const tickerDateEl = document.getElementById('ticker-date');
  
  const updateTime = () => {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('pt-BR');
    const options = { day: '2-digit', month: 'short', year: 'numeric' };
    const dateStr = now.toLocaleDateString('pt-BR', options).toUpperCase();

    if (clockEl) clockEl.textContent = timeStr;
    if (dateEl) dateEl.textContent = dateStr;
    if (tickerTimeEl) tickerTimeEl.textContent = timeStr;
    if (tickerDateEl) tickerDateEl.textContent = dateStr;
  };
  
  updateTime();
  setInterval(updateTime, 1000);
}

function setVoiceQueueStale(stale) {
  const status = document.getElementById('suporte-queue-status');
  const label = stale ? 'Fila e espera desatualizadas' : '';
  if (status.textContent !== label) status.textContent = label;
}

// Busca os dados do servidor local (sempre forçando requisição nova sem cache)
async function fetchData() {
  if (dataRequestPending) return;
  dataRequestPending = true;
  try {
    const response = await fetch(`/api/data?t=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000)
    });
    if (response.status === 401) {
      // Ao perder acesso à rede interna, limpe os dados exibidos.
      lastChatData = null;
      const pendingDialog = document.getElementById('prix-pending-details');
      if (pendingDialog?.open) pendingDialog.close();
      const pendingPreview = document.getElementById('prix-pending-preview');
      if (pendingPreview) pendingPreview.textContent = '';
      renderInstallations({ status: 'restricted' });
      finishChatDrag();
      chatPointerDown = false;
      const emptyDept = () => ({ queue: 0, wait_time_sec: 0, agents: [], calls: [], agents_online: 0 });
      updateUI({
        status: { npx: { authenticated: false }, pbx: { authenticated: false }, prix: { authenticated: false } },
        departments: {
          InfoBrasil_Comercial: emptyDept(), Infobrasil_finan: emptyDept(),
          InfoBrasil_SPED_Fiscal: emptyDept(), InfoBrasil_Suporte: emptyDept(),
          InfoBrasil_Ponto: emptyDept()
        },
        prixchat: { pending: [], agents: [] }, horarios: null, hospedagens: null
      });
      setVoiceQueueStale(false);
      setConnectionStatus('npx', 'offline', 'ACESSO RESTRITO');
      const banner = document.getElementById('npx-alert-banner');
      const bannerText = document.getElementById('npx-alert-message');
      if (banner) { banner.className = 'npx-alert-banner'; banner.style.display = 'flex'; }
      if (bannerText) bannerText.textContent = 'Acesso à leitura permitido somente na rede interna autorizada.';
      return;
    }
    if (!response.ok) throw new Error('Erro na resposta do integrador');
    
    const data = await response.json();
    renderInstallations(data.installations);
    lastChatData = data.prixchat; // Persiste os dados reais de chat na variável global
    updateUI(data);
    setVoiceQueueStale(false);
  } catch (error) {
    setVoiceQueueStale(true);
    console.error('[Wallboard TV] Falha ao obter dados:', error);
    renderInstallations({
      ...lastInstallationSnapshot,
      status: Array.isArray(lastInstallationSnapshot?.queue) ? 'stale' : 'unavailable'
    });
    setConnectionStatus('npx', 'offline', 'NPX Off');
    setConnectionStatus('pbx', 'offline', 'PBX Off');
    setConnectionStatus('prix', 'offline', 'PRIX Off');
  } finally {
    dataRequestPending = false;
  }
}

// Atualiza o Status de Conexão no Cabeçalho e no Rodapé (Visíveis no F11)
function setConnectionStatus(service, type, label) {
  if (service === 'prix') {
    const overview = document.getElementById('prix-overview');
    if (overview) overview.dataset.dataAvailable = String(type === 'connected' || label === 'PRIX DEMO');
  }
  // Badges do Header
  const indicator = document.getElementById(`connection-status-${service}`);
  const statusText = document.getElementById(`status-text-${service}`);
  if (indicator && statusText) {
    indicator.className = 'status-indicator ' + type;
    statusText.textContent = label;
  }

  // Badges do Rodapé (Visíveis no F11)
  const tickerIndicator = document.getElementById(`connection-status-${service}-ticker`);
  const tickerText = document.getElementById(`status-text-${service}-ticker`);
  if (tickerIndicator && tickerText) {
    tickerIndicator.className = 'status-indicator ' + type + ' ticker-status-pill';
    tickerText.textContent = label;
  }
}

// Utilitário para formatar segundos em MM:SS ou HH:MM:SS
function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return '00:00';
  
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  
  const pad = (num) => String(num).padStart(2, '0');
  
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

// Beep sonoro sintetizado nativo (Web Audio API)
function playQueueBeep() {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const playTone = (freq, duration, delay) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime + delay);
      
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + delay + duration);
      
      osc.start(audioCtx.currentTime + delay);
      osc.stop(audioCtx.currentTime + delay + duration);
    };

    playTone(784, 0.2, 0);     // Sol (G5)
    playTone(1046, 0.25, 0.12); // Dó (C6)
  } catch (e) {
    console.warn('[Audio] Não foi possível reproduzir som:', e);
  }
}

// --- ARRASTAR E SOLTAR (DRAG AND DROP) DE BLOCOS DE VOZ ---

function initDragAndDrop() {
  const zones = document.querySelectorAll('.voice-zone');
  const columns = document.querySelectorAll('.dept-column');
  
  columns.forEach(column => {
    column.addEventListener('dragstart', (e) => {
      column.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    
    column.addEventListener('dragend', () => {
      column.classList.remove('dragging');
      saveColumnOrder(); // Salva a nova disposição
    });
  });
  
  zones.forEach(zone => {
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('drag-over');
      
      const draggingEl = document.querySelector('.dragging');
      if (!draggingEl) return;
      
      const siblings = [...zone.querySelectorAll('.dept-column:not(.dragging)')];
      
      const nextSibling = siblings.find(sibling => {
        const box = sibling.getBoundingClientRect();
        return e.clientY <= box.top + box.height / 2;
      });
      
      if (nextSibling) {
        zone.insertBefore(draggingEl, nextSibling);
      } else {
        zone.appendChild(draggingEl);
      }
    });

    zone.addEventListener('dragleave', () => {
      zone.classList.remove('drag-over');
    });

    zone.addEventListener('drop', () => {
      zone.classList.remove('drag-over');
    });
  });
}

// Salva a distribuição dos dois blocos nas duas zonas de voz
function saveColumnOrder() {
  const zone1 = document.getElementById('zone-1');
  const zone2 = document.getElementById('zone-2');
  if (!zone1 || !zone2) return;
  
  const layoutState = {
    zone1: [...zone1.querySelectorAll('.dept-column')].map(col => col.id),
    zone2: [...zone2.querySelectorAll('.dept-column')].map(col => col.id)
  };
  
  localStorage.setItem('npx-column-order-v5', JSON.stringify(layoutState));
  console.log('[Wallboard TV] Disposição dos blocos de voz salva:', layoutState);
}

// Restaura a distribuição dos dois blocos nas duas zonas de voz
function loadColumnOrder() {
  try {
    const savedOrder = localStorage.getItem('npx-column-order-v5');
    if (!savedOrder) return;
    
    const layoutState = JSON.parse(savedOrder);
    const zone1 = document.getElementById('zone-1');
    const zone2 = document.getElementById('zone-2');
    
    if (layoutState.zone1) {
      layoutState.zone1.forEach(id => {
        const col = document.getElementById(id);
        if (col && zone1) zone1.appendChild(col);
      });
    }
    
    if (layoutState.zone2) {
      layoutState.zone2.forEach(id => {
        const col = document.getElementById(id);
        if (col && zone2) zone2.appendChild(col);
      });
    }
    console.log('[Wallboard TV] Disposição dos blocos de voz carregada.');
  } catch (e) {
    console.error('[Wallboard TV] Erro ao carregar disposição dos blocos de voz:', e);
  }
}

function getPrixConversationUrl(ticket, portal) {
  if (typeof ticket.uuid !== 'string' || !/^[\w-]+$/.test(ticket.uuid)) return null;
  return new URL(`/tickets/${ticket.uuid}`, portal).href;
}

function renderChatTicket(ticket, slaLimit, { pendingKey = null, conversationUrl = null } = {}) {
  const slaAlert = ticket.timeSec > slaLimit;
  const sector = safeChatSector(ticket.sector);
  return `
    <li class="chat-kanban-card${slaAlert ? ' alert-card-sla' : ''}">
      ${pendingKey === null ? '' : `<button type="button" class="chat-pending-open" data-pending-key="${escapePanelHtml(pendingKey)}" aria-haspopup="dialog" aria-controls="prix-pending-details">`}
      <span class="chat-kanban-client">${escapePanelHtml(ticket.client)}</span>
      <span class="chat-kanban-snippet">${escapePanelHtml(ticket.msg)}</span>
      <span class="chat-kanban-meta">
        <time class="chat-kanban-time chat-ticket-time${slaAlert ? ' alert' : ''}"${ticket.lastInteractionAt ? ` datetime="${escapePanelHtml(ticket.lastInteractionAt)}"` : ''}>${escapePanelHtml(ticket.time || 'Sem horário')}</time>
        <span class="chat-kanban-sector ${sector}">${sector.toUpperCase()}</span>
      </span>
      ${pendingKey === null ? '' : '</button>'}
      ${conversationUrl ? `<a class="prix-conversation-link" href="${escapePanelHtml(conversationUrl)}" target="_blank" rel="noopener noreferrer">Abrir conversa<span class="visually-hidden"> de ${escapePanelHtml(ticket.client || 'Cliente')}</span></a>` : ''}
    </li>`;
}

function openPendingConversation(ticket, trigger) {
  const dialog = document.getElementById('prix-pending-details');
  const link = document.getElementById('prix-pending-link');
  const portal = document.querySelector('#prix-overview .prix-open-link').href;
  const conversationUrl = getPrixConversationUrl(ticket, portal);

  dialog.dataset.pendingKey = trigger.dataset.pendingKey;
  document.getElementById('prix-pending-title').textContent = ticket.client || 'Cliente';
  document.getElementById('prix-pending-preview').textContent = ticket.msg || 'Nenhuma mensagem disponível.';
  link.href = conversationUrl || portal;
  link.textContent = conversationUrl ? 'Abrir conversa no PrixChat' : 'Abrir PrixChat';
  dialog.showModal();
}

function getChatAnalystKey(agent) {
  return String(agent.id ?? agent.name);
}

function getChatTicketDate(ticket, now) {
  const timestamp = Date.parse(ticket.lastInteractionAt);
  if (Number.isFinite(timestamp)) return timestamp;
  return ticket.timeSec > 0 ? now - ticket.timeSec * 1000 : -Infinity;
}

function renderPrixDetails(agents) {
  if (openChatAnalyst === null) return;
  const agent = agents.find(item => getChatAnalystKey(item) === openChatAnalyst);
  const now = Date.now();
  const tickets = [...(agent?.tickets || [])].sort((a, b) =>
    getChatTicketDate(b, now) - getChatTicketDate(a, now));
  const summary = document.getElementById('prix-details-summary');
  summary.textContent = tickets.length
    ? `${tickets.length} ${tickets.length === 1 ? 'atendimento' : 'atendimentos'} · mais recentes primeiro`
    : 'Nenhum atendimento ativo.';
  const list = document.getElementById('prix-details-list');
  const portal = document.querySelector('#prix-overview .prix-open-link').href;
  const markup = tickets.map(ticket => renderChatTicket(ticket, 1800, {
    conversationUrl: getPrixConversationUrl(ticket, portal)
  })).join('');
  if (renderedChatDetails !== markup) {
    list.innerHTML = markup;
    renderedChatDetails = markup;
  }
}

function createChatAnalystColumn(agent, isPinned, maxActiveCount) {
  const col = document.createElement('div');
  col.className = 'chat-column chat-analyst' + (agent.online === false ? ' offline' : '') +
    (isPinned ? ' pinned-active' : '');
  col.dataset.chatCard = agent.name;
  if (chatOrder === 'livre') {
    col.draggable = true;
    col.addEventListener('dragstart', handleChatDragStart);
    col.addEventListener('dragend', finishChatDrag);
  }

  const pinTitle = isPinned ? 'Desafixar analista' : 'Fixar analista nesta coluna';
  const key = getChatAnalystKey(agent);
  const count = agent.tickets.length;
  const countLabel = count === 1 ? 'atendimento' : 'atendimentos';
  col.innerHTML = `
    <div class="chat-column-header">
      ${chatOrder === 'livre' ? `<button type="button" class="chat-pin-btn" title="${pinTitle}" aria-label="${pinTitle}" aria-pressed="${isPinned}">
        <i aria-hidden="true" class="fa-solid fa-thumbtack${isPinned ? ' pinned-active' : ''}"></i>
      </button>` : ''}
      <button type="button" class="chat-header-name" data-analyst="${escapePanelHtml(key)}" aria-haspopup="dialog">
        <span class="chat-analyst-name" title="${escapePanelHtml(agent.name)}">${escapePanelHtml(agent.name)}</span>
        <span class="prix-pill-count">${count}<span class="visually-hidden"> ${countLabel}</span></span>
        <i class="fa-solid fa-chevron-right prix-details-chevron" aria-hidden="true"></i>
      </button>
    </div>
    <progress class="prix-volume" value="${count}" max="${maxActiveCount}" aria-hidden="true"></progress>
  `;
  col.querySelector('.chat-pin-btn')?.addEventListener('click', e => togglePinAgent(agent.name, e));
  col.querySelector('.chat-header-name').addEventListener('click', () => {
    openChatAnalyst = key;
    document.getElementById('prix-details-title').textContent = agent.name;
    renderPrixDetails(lastChatData?.agents || []);
    document.getElementById('prix-details').showModal();
  });
  return col;
}

function renderPrixChat(realData) {
  const container = document.getElementById('chat-kanban-board');
  const { pending = [], agents = [] } = realData || {};
  renderPrixDetails(agents);
  if (chatDraggedCard || chatPointerDown) return;

  const busyAgents = agents.filter(agent => agent.tickets?.length)
    .sort((a, b) => b.tickets.length - a.tickets.length);
  const activeCount = busyAgents.reduce((count, agent) => count + agent.tickets.length, 0);
  const maxActiveCount = busyAgents[0]?.tickets.length ?? 1;
  document.getElementById('chat-summary-count').textContent = `${activeCount} ativos`;
  const pendingBadge = document.getElementById('chat-summary-pending');
  pendingBadge.textContent = `${pending.length} aguardando`;
  pendingBadge.classList.toggle('has-pending', pending.length > 0);

  const board = document.createElement('div');
  if (!chatSlotGroups && (pending.length || busyAgents.length)) {
    chatSlotGroups = InfoBoardChatSlots.migrateGroups(readChatPreference('chat_slot_groups', {}), pending.length > 0);
    saveChatPreference(CHAT_LAYOUT_STORAGE, chatSlotGroups);
  }

  let pendingCard = null;
  if (pending.length) {
    const column = document.createElement('section');
    column.className = 'chat-column chat-pending';
    column.innerHTML = `
      <h3 class="chat-column-header pending">Pendentes <span class="prix-pill-count">${pending.length}</span></h3>
      <ul class="chat-cards-container">${pending.map((ticket, index) =>
        renderChatTicket(ticket, 300, { pendingKey: ticket.uuid || ticket.id || `index-${index}` })).join('')}</ul>
    `;
    column.querySelectorAll('.chat-pending-open').forEach((trigger, index) => {
      trigger.addEventListener('click', () => openPendingConversation(pending[index], trigger));
    });
    column.dataset.chatCard = PENDING_CARD;
    const header = column.querySelector('h3');
    header.draggable = true;
    header.addEventListener('dragstart', handleChatDragStart);
    header.addEventListener('dragend', finishChatDrag);
    pendingCard = column;
  }

  const layoutGroups = chatOrder === 'livre' ? chatSlotGroups : Object.values(chatSlotGroups || {}).map(
    members => members.filter(name => name === PENDING_CARD)
  );
  const { slots, rotatingAgents, pendingSlot } = InfoBoardChatSlots.getVisibleLayout(layoutGroups, busyAgents, pending.length > 0);
  if (pendingSlot === -1 && previousPendingSlot !== -1) {
    // A coluna liberada volta a receber cartões automáticos sem mexer nos fixados.
    freeChatPlacements.clear();
    chatCarouselIndex = 0;
  }
  previousPendingSlot = pendingSlot;
  const styles = getComputedStyle(container);
  const rowHeight = parseFloat(styles.getPropertyValue('--prix-pill-height'));
  const gap = parseFloat(styles.getPropertyValue('--prix-pill-gap'));
  const stacked = window.matchMedia('(max-width: 768px)').matches;
  const rows = stacked ? busyAgents.length :
    Math.max(1, Math.floor((container.clientHeight + gap) / (rowHeight + gap)));

  const rotatingBySlot = InfoBoardChatSlots.distributeAgents(slots, rotatingAgents, pendingSlot, chatOrder, freeChatPlacements, stacked);
  const capacity = slots.map(members => Math.max(1, rows - members.length));
  chatCarouselPages = Math.max(1, ...rotatingBySlot.map((bucket, index) => Math.ceil(bucket.length / capacity[index])));
  if (chatCarouselIndex >= chatCarouselPages) chatCarouselIndex = 0;
  document.getElementById('carousel-toggle-btn').hidden = chatCarouselPages <= 1;
  const agentsByName = new Map(busyAgents.map(agent => [agent.name, agent]));

  slots.forEach((members, slotIndex) => {
    const zone = document.createElement('div');
    zone.className = 'chat-slot-zone';
    zone.dataset.slotIndex = slotIndex;
    zone.addEventListener('dragover', handleChatDragOver);
    zone.addEventListener('dragleave', handleChatDragLeave);
    zone.addEventListener('drop', handleChatDrop);

    members.forEach(name => zone.append(name === PENDING_CARD ? pendingCard : createChatAnalystColumn(agentsByName.get(name), true, maxActiveCount)));
    const start = chatCarouselIndex * capacity[slotIndex];
    rotatingBySlot[slotIndex].slice(start, start + capacity[slotIndex])
      .forEach(agent => zone.append(createChatAnalystColumn(agent, false, maxActiveCount)));
    board.append(zone);
  });

  const active = document.activeElement;
  const analystKey = container.contains(active) && active.dataset.analyst;
  const pendingKey = container.contains(active) && active.dataset.pendingKey;
  const children = [...board.children];
  children.forEach((child, index) => {
    const current = container.children[index];
    if (!current) container.append(child);
    else if (!current.isEqualNode(child)) current.replaceWith(child);
  });
  while (container.children.length > children.length) container.lastElementChild.remove();
  if ((analystKey || pendingKey) && !container.contains(active)) {
    const replacement = container.querySelector(analystKey
      ? `[data-analyst="${CSS.escape(analystKey)}"]`
      : `[data-pending-key="${CSS.escape(pendingKey)}"]`);
    (replacement || container).focus();
  }
}

// --- RENDERIZAÇÃO E ATUALIZAÇÃO DA UI ---

// Helper para categorizar erros de APIs externas com Selo da Plataforma
function categorizeError(errText, tagLabel, service = 'NPX') {
  const text = (errText || '').toLowerCase();
  const tagHtml = `<span class="alert-tag-badge">${tagLabel}</span>`;
  const serviceName = { NPX: 'NPX', PBX: 'PBX', PRIX: 'PrixChat' }[service] || 'serviço';

  if (text.includes('modo simulador')) {
    return {
      type: 'simulated',
      className: 'alert-banner-auth',
      iconHtml: '<i class="fa-solid fa-flask"></i>',
      msg: `${tagHtml} MODO SIMULADO: Dados de demonstracao, sem conexao ao ${serviceName} real.`
    };
  }

  if (text.includes('coleta parcial npx')) {
    return {
      type: 'partial',
      className: 'alert-banner-network',
      iconHtml: '<i class="fa-solid fa-triangle-exclamation"></i>',
      msg: `${tagHtml} COLETA PARCIAL: Estados dos analistas disponíveis; algumas métricas de fila não puderam ser atualizadas.`
    };
  }

  if (text.includes('err_tls_cert_altname_invalid') ||
      text.includes('hostname/ip does not match certificate')) {
    return {
      type: 'tls',
      className: 'alert-banner-server',
      iconHtml: '<i class="fa-solid fa-shield-halved"></i>',
      msg: `${tagHtml} CERTIFICADO TLS INCOMPATÍVEL: O endereço da API do ${serviceName} não corresponde ao certificado apresentado. Verifique a URL e o certificado.`
    };
  }

  if (text.includes('cert_has_expired') || text.includes('self_signed_cert') ||
      text.includes('unable_to_verify_leaf_signature') || text.includes('unable_to_get_issuer_cert')) {
    return {
      type: 'tls',
      className: 'alert-banner-server',
      iconHtml: '<i class="fa-solid fa-shield-halved"></i>',
      msg: `${tagHtml} FALHA NO CERTIFICADO TLS: Não foi possível validar o certificado da API do ${serviceName}. Verifique o certificado e sua cadeia de confiança.`
    };
  }

  if (text.includes('status npx indisponivel') || text.includes('status pbx indisponivel') || text.includes('status prixchat indisponivel')) {
    return {
      type: 'unavailable',
      className: 'alert-banner-network',
      iconHtml: '<i class="fa-solid fa-triangle-exclamation"></i>',
      msg: `${tagHtml} STATUS INDISPONIVEL: Nao foi possivel confirmar a conexao com o servico.`
    };
  }
  
  if (text.includes('401') || text.includes('403') || text.includes('login') || text.includes('senha') || text.includes('credencial') || text.includes('unauthorized')) {
    return {
      type: 'auth',
      className: 'alert-banner-auth',
      iconHtml: '<i class="fa-solid fa-key"></i>',
      msg: service === 'PBX'
        ? `${tagHtml} FALHA DE AUTENTICAÇÃO: Verifique as credenciais de integração do PBX.`
        : `${tagHtml} FALHA DE AUTENTICAÇÃO: Verifique as credenciais de integração do ${serviceName}.`
    };
  }

  if (text.includes('404')) {
    return {
      type: 'server',
      className: 'alert-banner-server',
      iconHtml: '<i class="fa-solid fa-globe"></i>',
      msg: `${tagHtml} API RESPONDEU HTTP 404: Tentando novamente; se persistir, revise a integração.`
    };
  }
  
  if (text.includes('502') || text.includes('500') || text.includes('503') || text.includes('504') || text.includes('bad gateway') || text.includes('server error')) {
    return {
      type: 'server',
      className: 'alert-banner-server',
      iconHtml: '<i class="fa-solid fa-globe"></i>',
      msg: `${tagHtml} 🌐 SERVIDOR INDISPONÍVEL: A API retornou instabilidade. Reconectando...`
    };
  }

  return {
    type: 'network',
    className: 'alert-banner-network',
    iconHtml: '<i class="fa-solid fa-satellite-dish"></i>',
    msg: `${tagHtml} 📡 CONEXÃO OSCILOU: Tentando restabelecer a comunicação com a API do ${serviceName} automaticamente...`
  };
}

// Helper para converter string de tempo "HH:MM:SS" ou "MM:SS" em segundos
function parseTimeToSeconds(timeStr) {
  if (!timeStr) return 0;
  const parts = String(timeStr).split(':').map(Number);
  if (parts.length === 3) {
    return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  }
  if (parts.length === 2) {
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  }
  return 0;
}

// Helper para extrair o tempo limite de uma pausa a partir do seu nome (ex: Banheiro_10 -> 10min, Atend Externo_2h -> 2h, Almoço -> 2h, sem tempo -> Indefinida)
function getPauseLimitSeconds(pauseName) {
  if (!pauseName) return Infinity; // Indefinida
  
  const name = pauseName.toLowerCase().trim();
  
  // 1. Caso especial: Almoço = 2 horas (7200 segundos)
  if (name.includes('almoço') || name.includes('almoco')) {
    return 7200; // 2 horas padrão
  }
  
  // 2. Procura padrão de Horas com Minutos opcionais (ex: Atend Externo_2h, Treinamento_1h30, 2h, 3 horas)
  const hourCompoundMatch = name.match(/[_-\s]?(\d+)\s*h(?:oras?)?(?:[_-\s]?(\d+))?/);
  if (hourCompoundMatch) {
    const hours = parseInt(hourCompoundMatch[1], 10);
    const mins = hourCompoundMatch[2] ? parseInt(hourCompoundMatch[2], 10) : 0;
    return (hours * 3600) + (mins * 60);
  }
  
  // 3. Procura padrão de Minutos (ex: Banheiro_10, Lanche_10', WhatsApp_45', Pausa_30m, 15min)
  const minMatch = name.match(/[_-\s](\d+)\s*(?:'|m|min|minutos)?$/) || name.match(/[_-\s](\d+)/);
  if (minMatch) {
    return parseInt(minMatch[1], 10) * 60;
  }
  
  // 4. Sem tempo no nome -> Pausa Indefinida (não gera alerta de estouro de limite)
  return Infinity;
}

// Helper para definir a cor do botão com base na Psicologia das Cores
function getErrorStateClass(errText) {
  if (!errText) return 'warning';
  const text = errText.toLowerCase();
  if (text.includes('401') || text.includes('403') || text.includes('login') || text.includes('senha') || text.includes('credencial')) {
    return 'warning'; // Laranja Âmbar (#f59e0b) - Autenticação/Senha
  }
  if (text.includes('timeout') || text.includes('etimedout') || text.includes('enotfound') || text.includes('rede')) {
    return 'network-warning'; // Laranja Vivo (#ea580c) - Oscilação de Rede
  }
  return 'offline'; // Vermelho Queda Total (#ef4444) - HTTP 502/Servidor Fora
}

function setVoiceMetricsExpanded(card, expanded) {
  card.classList.toggle('active', expanded);
  card.querySelector('.details-btn').setAttribute('aria-expanded', String(expanded));
  card.querySelector('.analyst-metrics-drawer').hidden = !expanded;
}

const voiceLabelMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const voiceLabels = new Map();

function updateVoiceLabelMotion(label) {
  const state = voiceLabels.get(label);
  if (!state) return;
  const width = label.clientWidth;
  const contentWidth = state.track.offsetWidth;
  const distance = !voiceLabelMotion.matches && width > 0 && contentWidth > width + 1
    ? width + contentWidth : 0;
  if (distance === state.distance && (!distance || width === state.width)) return;
  state.distance = distance;
  state.width = width;
  state.animation?.cancel();
  const millisecondsPerPixel = 40;
  // A faixa sai totalmente pela esquerda e reaparece pela direita.
  // O atraso negativo começa com o texto já visível.
  state.animation = distance ? state.track.animate([
    { transform: `translateX(${width}px)` },
    { transform: `translateX(-${contentWidth}px)` }
  ], {
    duration: distance * millisecondsPerPixel,
    delay: -width * millisecondsPerPixel,
    easing: 'linear',
    iterations: Infinity
  }) : null;
}

const voiceLabelObserver = new ResizeObserver(entries => {
  const labels = new Set(entries.map(({ target }) => target.closest('.badge-scroll-viewport')));
  labels.forEach(updateVoiceLabelMotion);
});
voiceLabelMotion.addEventListener('change', () => voiceLabels.forEach((state, label) => updateVoiceLabelMotion(label)));

function syncVoiceLabels() {
  for (const [label, { track, animation }] of voiceLabels) {
    if (label.isConnected) continue;
    animation?.cancel();
    voiceLabelObserver.unobserve(label);
    voiceLabelObserver.unobserve(track);
    voiceLabels.delete(label);
  }
  for (const track of document.querySelectorAll('#voice-half .badge-scroll-track')) {
    const label = track.parentElement;
    if (voiceLabels.has(label)) continue;
    voiceLabels.set(label, { track, distance: 0, animation: null });
    voiceLabelObserver.observe(label);
    voiceLabelObserver.observe(track);
  }
}

function renderVoiceBadgeContent(icon, text, time) {
  const safeText = escapePanelHtml(text);
  return `<span class="badge-scroll-viewport"><span class="badge-scroll-track"><span class="badge-detail-label">${icon}<span class="badge-detail-text" title="${safeText}">${safeText}</span></span><span class="badge-divider">|</span><span class="badge-time">${escapePanelHtml(time)}</span></span></span>`;
}

function patchVoiceCard(current, update) {
  if (current.className !== update.className) current.className = update.className;
  if (current.title !== update.title) current.title = update.title;
  if (current.dataset.agentRamal !== update.dataset.agentRamal) {
    current.dataset.agentRamal = update.dataset.agentRamal;
  }

  for (const selector of ['.penalty-tag', '.analyst-name', '.analyst-ramal-center', '.voice-compact-status', '.metrics-grid']) {
    const element = current.querySelector(selector);
    const replacement = update.querySelector(selector);
    if (!element.isEqualNode(replacement)) element.replaceWith(replacement);
  }

  const button = current.querySelector('.details-btn');
  const label = update.querySelector('.details-btn').getAttribute('aria-label');
  if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);

  const badge = current.querySelector('.analyst-row-main > .status-text-badge');
  const replacementBadge = update.querySelector('.analyst-row-main > .status-text-badge');
  if (badge && replacementBadge) {
    const time = badge.querySelector('.badge-time');
    const nextTime = replacementBadge.querySelector('.badge-time');
    const label = badge.querySelector('.badge-detail-label');
    const sameLabel = label?.isEqualNode(replacementBadge.querySelector('.badge-detail-label'));
    const sameAttributes = badge.attributes.length === replacementBadge.attributes.length &&
      Array.from(badge.attributes).every(({ name, value }) => replacementBadge.getAttribute(name) === value);
    // O cronômetro atualiza sem recriar a faixa animada.
    if (time && nextTime && sameLabel && sameAttributes) {
      if (time.textContent !== nextTime.textContent) time.textContent = nextTime.textContent;
    } else if (!badge.isEqualNode(replacementBadge)) {
      badge.replaceWith(replacementBadge);
    }
  } else if (badge) badge.remove();
  else if (replacementBadge) current.querySelector('.analyst-ramal-center').before(replacementBadge);
}

function updateUI(data) {
  if (typeof checkEventOverlay === 'function') checkEventOverlay(data);
  // 1. Atualiza Status de Conexão no topo e no rodapé (F11)
  const status = data.status || {};
  const npxMonitorAvailable = status.npx?.authenticated === true && !status.npx.error;
  const pbxMonitorAvailable = status.pbx?.authenticated === true && !status.pbx.error;
  const alertBanner = document.getElementById('npx-alert-banner');
  const alertMsg = document.getElementById('npx-alert-message');

  let npxErrorMsg = null;
  let npxWarningMsg = null;
  let pbxErrorMsg = null;
  let prixErrorMsg = null;

  // Status NPX (Infobrasil NPX)
  if (status.npx) {
    const errText = status.npx.error || '';
    if (status.npx.isSimulated) {
      npxErrorMsg = 'Modo simulador ativo';
      setConnectionStatus('npx', 'warning', 'NPX DEMO');
    } else if (status.npx.authenticated !== true || errText) {
      npxErrorMsg = errText || 'Desconectado';
      const errCodeMatch = errText.match(/\b\d{3}\b/);
      const errLabel = errCodeMatch ? `NPX ERRO ${errCodeMatch[0]}` : 'NPX OFF';
      const errClass = getErrorStateClass(errText);
      setConnectionStatus('npx', errClass, errLabel);
    } else if (status.npx.warning) {
      npxWarningMsg = status.npx.warning;
      setConnectionStatus('npx', 'warning', 'NPX PARCIAL');
    } else {
      setConnectionStatus('npx', 'connected', 'NPX');
    }
  } else {
    npxErrorMsg = 'Status NPX indisponivel';
    setConnectionStatus('npx', 'offline', 'NPX OFF');
  }

  // Status PBX (Nossa Tel PBX)
  if (status.pbx) {
    const errText = status.pbx.error || '';
    if (status.pbx.authenticated !== true || errText) {
      pbxErrorMsg = errText || 'Desconectado';
      let errLabel = 'PBX OFF';
      if (errText.includes('status code')) {
        const match = errText.match(/status code (\d{3})/);
        if (match) errLabel = `PBX ERRO ${match[1]}`;
      } else if (errText.includes('ECONN') || errText.includes('TIMEOUT')) {
        errLabel = 'PBX S/ REDE';
      }

      const errClass = getErrorStateClass(errText);
      setConnectionStatus('pbx', errClass, errLabel);
    } else {
      setConnectionStatus('pbx', 'connected', 'PBX');
    }
  } else {
    pbxErrorMsg = 'Status PBX indisponivel';
    setConnectionStatus('pbx', 'offline', 'PBX Off');
  }

  // Status PRIX (PrixChat)
  if (status.prix) {
    const errText = status.prix.error || '';
    if (status.prix.isSimulated) {
      prixErrorMsg = 'Modo simulador ativo';
      setConnectionStatus('prix', 'warning', 'PRIX DEMO');
    } else if (status.prix.authenticated !== true || errText) {
      prixErrorMsg = errText || 'Desconectado';
      let errLabel = 'PRIX OFF';
      if (errText.includes('status code')) {
        const match = errText.match(/status code (\d{3})/);
        if (match) errLabel = `PRIX ERRO ${match[1]}`;
      } else if (errText.includes('ECONN') || errText.includes('TIMEOUT')) {
        errLabel = 'PRIX S/ REDE';
      }

      const errClass = getErrorStateClass(errText);
      setConnectionStatus('prix', errClass, errLabel);
    } else {
      setConnectionStatus('prix', 'connected', 'PRIX');
    }
  } else {
    prixErrorMsg = 'Status PrixChat indisponivel';
    setConnectionStatus('prix', 'offline', 'PRIX OFF');
  }

  // Gerencia a exibição do Banner Inteligente de Alerta com Selo da Plataforma
  const activeErrInfo = npxErrorMsg ? categorizeError(npxErrorMsg, '<i class="fa-solid fa-phone"></i> INFOBRASIL NPX', 'NPX') :
                        pbxErrorMsg ? categorizeError(pbxErrorMsg, '<i class="fa-solid fa-phone-volume"></i> NOSSATEL PBX', 'PBX') :
                        prixErrorMsg ? categorizeError(prixErrorMsg, '<i class="fa-brands fa-whatsapp"></i> PRIXCHAT', 'PRIX') :
                        npxWarningMsg ? categorizeError(npxWarningMsg, '<i class="fa-solid fa-phone"></i> INFOBRASIL NPX', 'NPX') : null;

  if (alertBanner) {
    if (activeErrInfo) {
      alertBanner.style.backgroundColor = '';
      alertBanner.className = `npx-alert-banner ${activeErrInfo.className}`;
      if (alertMsg) {
        alertMsg.innerHTML = `${activeErrInfo.iconHtml} &nbsp; ${activeErrInfo.msg}`;
      }
    } else {
      alertBanner.style.backgroundColor = '';
      alertBanner.className = 'npx-alert-banner hidden';
    }
  }

  // 2. Renderiza o Widget SEFAZ Fiscal
  if (data.sefaz) {
    renderSefazWidget(data.sefaz);
  }

  let currentTotalQueue = 0;
  let allQueueCountsKnown = true;

  // Mapeamento dos elementos HTML de cada coluna/subsetor
  const deptMapping = {
    'InfoBrasil_Comercial': { prefix: 'comercial' },
    'Infobrasil_finan': { prefix: 'finan' },
    'InfoBrasil_SPED_Fiscal': { prefix: 'sped' },
    'InfoBrasil_Suporte': { prefix: 'suporte' },
    'InfoBrasil_Ponto': { prefix: 'ponto' }
  };

  const { getAgentConnectionState, getAgentPriority, getAgentDisplayedCall } = window.InfoBoardAgentState;
  const internalPeers = npxMonitorAvailable
    ? window.InfoBoardAgentState.getNpxInternalPeers(Object.values(data.departments).flatMap(dept => dept.agents || []))
    : new Map();

  // 3. Atualiza os dados de cada setor
  Object.entries(deptMapping).forEach(([key, domInfo]) => {
    const deptData = data.departments[key];
    if (!deptData) return;

    if (deptData.queue == null) allQueueCountsKnown = false;
    else currentTotalQueue += Number(deptData.queue) || 0;
    const prefix = domInfo.prefix;
    const agents = (deptData.agents || []).map(agent => ({ ...agent, npxQueue: key }));

    // Fila e Tempo de Espera
    const queueEl = document.getElementById(`${prefix}-queue`);
    const waitEl = document.getElementById(`${prefix}-wait`);
    const queueBar = document.getElementById(`${prefix}-queue-bar`);

    // Atualiza valores
    if (queueEl) queueEl.textContent = deptData.queue == null ? '—' : deptData.queue;
    if (waitEl) waitEl.textContent = deptData.wait_time_sec == null ? '—' : formatTime(deptData.wait_time_sec);

    // Alerta de SLA na barra de fila (se o elemento existir, como no Suporte)
    if (queueBar) {
      const queueCount = Number(deptData.queue);
      const critical = queueCount >= CONFIG.limits.queue.critical;
      queueBar.classList.toggle('queue-has-waiting', queueCount > 0);
      queueBar.classList.toggle('queue-alert-warning', !critical && queueCount >= CONFIG.limits.queue.warning);
      queueBar.classList.toggle('queue-alert-critical', critical);
    }

    // Badge com contagem de agentes online do setor
    const onlineBadge = document.getElementById(`${prefix}-online-badge`);
    if (prefix === 'suporte' && onlineBadge) {
      const counts = { npx: 0, pbx: 0 };
      for (const agent of agents) {
        const { connectionSource } = getAgentConnectionState(agent);
        if (connectionSource) counts[connectionSource]++;
      }
      const monitorAvailable = { npx: npxMonitorAvailable, pbx: pbxMonitorAvailable };
      for (const source of ['npx', 'pbx']) {
        const count = document.getElementById(`suporte-online-${source}`);
        const value = monitorAvailable[source] ? String(counts[source]) : '—';
        if (count && count.textContent !== value) count.textContent = value;
      }
    } else if (onlineBadge) {
      onlineBadge.textContent = `${deptData.agents_online || 0} ON`;
    }

    // --- SEÇÃO DE CHAMADAS EM FILA ---
    const waitingSection = document.getElementById(`${prefix}-waiting-section`);
    const waitingList = document.getElementById(`${prefix}-waiting-list`);
    
    if (waitingList) {
      waitingList.innerHTML = '';
      const queuedCalls = deptData.calls.filter(c => c.status === 'Fila');

      if (queuedCalls.length > 0 && waitingSection) {
        waitingSection.style.display = 'block';
        queuedCalls.forEach(call => {
          const item = document.createElement('div');
          item.className = 'wait-client-item';
          item.innerHTML = `
            <span><i class="fa-solid fa-phone-volume"></i> ${escapePanelHtml(call.client)}</span>
            <span class="wait-duration-badge">${formatTime(call.time_sec)}</span>
          `;
          waitingList.appendChild(item);
        });
      } else if (waitingSection) {
        waitingSection.style.display = 'none';
      }
    }

    // --- SEÇÃO DE ANALISTAS ---
    const analystsList = document.getElementById(`${prefix}-analysts-list`);
    if (analystsList) {
      const previousCards = new Map(Array.from(analystsList.children, card => [card.dataset.voiceKey, card]));
      const focused = document.activeElement;
      if (agents.length === 0) {
        if (!analystsList.querySelector('.no-analysts')) {
          analystsList.innerHTML = '<div class="no-analysts">Sem analistas logados</div>';
        }
      } else {
        // Hierarquia Rígida de Blocos:
        // 1. Ocupado PBX (Vermelho Claro)
        // 2. Ocupado NPX (Vermelho Sólido)
        // 3. Pausado (Azul)
        // 4. Livre PBX (Verde Claro / Borda)
        // 5. Livre NPX (Verde Sólido)
        // 6. Offline (Cinza)
        agents.sort((a, b) => {
          const stateA = resolveAgentRealPauseState(a, getAgentConnectionState(a));
          const priorityA = (stateA.isPaused && !stateA.connection.isCallActive && !stateA.connection.isNpxBusy) ? 3 : getAgentPriority(a);
          const stateB = resolveAgentRealPauseState(b, getAgentConnectionState(b));
          const priorityB = (stateB.isPaused && !stateB.connection.isCallActive && !stateB.connection.isNpxBusy) ? 3 : getAgentPriority(b);
          
          if (priorityA !== priorityB) {
            return priorityA - priorityB;
          }
          
          // Desempate alfabético por nome
          const nameA = a.name || '';
          const nameB = b.name || '';
          return nameA.localeCompare(nameB, 'pt-BR');
        });

        agents.forEach((agent, index) => {
          const agentKey = `${prefix}:${agent.code || agent.name}`;
          const drawerId = 'metrics-' + encodeURIComponent(agentKey);
          const previous = previousCards.get(agentKey);
          previousCards.delete(agentKey);
          const card = document.createElement('div');
          card.className = 'analyst-card';
          card.dataset.voiceKey = agentKey;
          let statusClass = 'status-offline';
          let badgeHtml = '';
          let statusLabel = 'Offline';
          const connection = getAgentConnectionState(agent);
          const pauseState = resolveAgentRealPauseState(agent, connection);
          const { pauseName, isRealNpxCall, isCallActive, isPaused } = pauseState;

          let isOverLimit = false;
          if (isPaused) {
            const pauseLimit = getPauseLimitSeconds(pauseName);
            const pauseSeconds = agent.duration || parseTimeToSeconds(agent.time);
            isOverLimit = (pauseSeconds >= pauseLimit);
          }

          const { source: activeCallSource, number: realNumber, outbound: isOutbound } = getAgentDisplayedCall(agent);
          const usesPbxRamal = connection.isPbxRegistered && activeCallSource !== 'npx' && !connection.isNpxBusy;
          const ramalDisplay = usesPbxRamal
            ? String(agent.pbxExtension || agent.ramal || '')
            : String(agent.code || agent.extension || agent.ramal || '').slice(-4);
          const ramalSource = usesPbxRamal ? ' PBX' : connection.isNpxQueueOnline ? ' NPX' : '';
          if (card.dataset) {
            card.dataset.agentRamal = ramalDisplay;
            card.dataset.agentQueue = key;
          }

          // Numero, direcao e duracao devem ser do mesmo ramal exibido no card.
          const callDirection = isOutbound ? 'outbound' : 'inbound';
          const directionLabel = isOutbound ? 'Chamada realizada (saída)' : 'Chamada recebida (entrada)';
          const dirIcon = `<span class="dir-badge ${callDirection}" role="img" aria-label="${directionLabel}" title="${directionLabel}"></span>`;

          // Tempo e Duração Real da Chamada (separado do tempo de pausa)
          let formattedCallTime = '00:00';
          let callSeconds = 0;
          if (activeCallSource === 'npx') {
            callSeconds = agent.duration || parseTimeToSeconds(agent.time);
            formattedCallTime = agent.time || '00:00';
          } else if (activeCallSource === 'pbx') {
            callSeconds = agent.pbxDuration || (agent.pbxDurationStr ? parseTimeToSeconds(agent.pbxDurationStr) : 0);
            if (agent.pbxDurationStr) {
              formattedCallTime = agent.pbxDurationStr;
            } else if (agent.pbxDuration) {
              const m = Math.floor(agent.pbxDuration / 60);
              const s = agent.pbxDuration % 60;
              formattedCallTime = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            }
          }

          // Alerta de ligação longa: A partir de 1 hora de atendimento (3600 segundos)
          const isLongCall = isCallActive && (callSeconds >= 3600);

          if (isLongCall) {
            isOverLimit = true;
          }

          if (isPaused && isCallActive) {
            statusClass = activeCallSource === 'pbx' ? 'status-pbx-busy' : connection.isPbxRegistered ? 'status-2' : 'status-5';

            badgeHtml = `
              <span class="status-text-badge status-2 call-direction-${callDirection} ${isLongCall ? 'alert' : ''}" title="Ligação ativa${activeCallSource === 'pbx' ? ' no PBX' : ''} durante a Pausa (${escapePanelHtml(pauseName)}) ${isLongCall ? ' - EXCEDEU 1 HORA!' : ''}">
                ${renderVoiceBadgeContent(dirIcon, realNumber, formattedCallTime)}
              </span>
            `;
          } else if (isCallActive) {
            statusClass = isRealNpxCall ? 'status-2' : 'status-pbx-busy';

            badgeHtml = `
              <span class="status-text-badge status-2 call-direction-${callDirection} ${isLongCall ? 'alert' : ''}" title="${isLongCall ? 'ATENDIMENTO EXCEDEU 1 HORA!' : 'Em Ligação'}">
                ${renderVoiceBadgeContent(dirIcon, realNumber, formattedCallTime)}
              </span>
            `;
          } else if (isPaused && !connection.isNpxBusy) {
            statusClass = 'status-5';
            statusLabel = pauseName;
            badgeHtml = buildPausePillHtml(statusLabel, agent.time || '00:00', isOverLimit);
          } else if (connection.isPbxRegistered && !connection.isNpxBusy) {
            statusClass = 'status-pbx-free';
            badgeHtml = '';
          } else if (!npxMonitorAvailable) {
            statusClass = 'status-npx-unverified';
            // Falha global da coleta aparece no cabeçalho, sem rótulo repetido por analista.
            badgeHtml = '';
          } else if (connection.isNpxBusy) {
            statusClass = 'status-2';
            const internalCall = internalPeers.get(String(agent.code ?? '').trim());
            const peerName = internalCall?.peer?.name;
            const endpoint = peerName || internalCall?.ramal;
            const hint = peerName
              ? (internalCall.outbound ? 'Ligação interna para ' : 'Ligação interna de ') + peerName
              : endpoint
                ? (internalCall.outbound ? 'Ramal de destino informado pelo NPX: ' : 'Ramal de origem informado pelo NPX: ') + endpoint
                : 'O monitor NPX informa ocupado. A outra ponta da ligação não foi identificada.';
            const badgeContent = endpoint
              ? `${peerName ? 'Interna' : 'Ramal'} <span class="internal-call-arrow ${internalCall.outbound ? 'outbound' : 'inbound'}"><span class="visually-hidden">${internalCall.outbound ? '→' : '←'}</span></span> <span class="badge-detail-text">${escapePanelHtml(endpoint)}</span>`
              : 'Ocupado na NPX';
            badgeHtml = `<span class="status-text-badge status-2" title="${escapePanelHtml(hint)}">${badgeContent}</span>`;
          } else if (connection.isNpxRinging) {
            statusClass = 'status-npx-unverified';
            card.classList.add('status-npx-ringing');
            badgeHtml = '<span class="status-text-badge status-npx-unverified" title="O monitor oficial NPX informa chamada tocando neste ramal">Chamando</span>';
          } else if (connection.isNpxQueueOnline) {
            statusClass = 'status-1';
            // Estado operacional atual do monitor oficial; SIP continua independente.
            badgeHtml = '';
          } else if (connection.isNpxQueueDisconnected) {
            if (connection.isDisconnectedBoth && pbxMonitorAvailable) {
              card.classList.add('offline-card');
              badgeHtml = '<span class="status-text-badge status-offline" title="NPX: desligado na fila. PBX: dispositivo sem registro, confirmado por consulta atual. O MicroSIP pode estar aberto.">Sem conexão NPX/PBX</span>';
            } else {
              // Falta de observação do PBX é diagnóstico interno, não um aviso
              // operacional a ser repetido em cada cartão de analista.
              statusClass = 'status-npx-unverified';
              badgeHtml = '';
            }
          } else if (connection.isNpxOperationalUnknown) {
            statusClass = 'status-npx-unverified';
            badgeHtml = '<span class="status-text-badge status-npx-unverified" title="Sem observacao operacional valida e recente do monitor oficial">Status NPX não confirmado</span>';
          } else if (connection.isNpxSipUnknown) {
            statusClass = 'status-npx-unverified';
            badgeHtml = '<span class="status-text-badge status-npx-unverified" title="Presente na fila NPX, mas sem confirmacao de registro SIP">SIP não confirmado</span>';
          } else if (connection.isNpxSipDisconnected) {
            statusClass = 'status-npx-disconnected';
            badgeHtml = '<span class="status-text-badge status-npx-disconnected" title="Presente na fila NPX, mas com ramal SIP informado como desconectado">Ramal desconectado</span>';
          } else {
            card.classList.add('offline-card');
            badgeHtml = '<span class="status-text-badge status-offline" title="Sem presença confirmada no monitor da fila NPX ou registro PBX">Offline</span>';
          }

          // Aplica a mesma cor de estado em todos os departamentos.
          card.classList.add(statusClass);
          card.classList.toggle('paused-with-pbx', statusClass === 'status-5' && connection.isPbxRegistered);
          if (statusClass === 'status-npx-unverified' && !connection.isNpxRinging) {
            card.title = connection.isNpxQueueDisconnected
              ? 'NPX: desconectado. PBX: consulta indisponível; conexão do ramal não confirmada.'
              : 'Estado não confirmado: aguardando dados atuais dos monitores NPX/PBX.';
          }
          if (isOverLimit) card.classList.add('alert-blink');

          const platformLabel = ramalSource
            ? `<span class="analyst-ramal-source${usesPbxRamal ? ' analyst-ramal-source-pbx' : ''}">${ramalSource.trim()}</span> `
            : '';
          const ramalRightHtml = ramalDisplay
            ? `<span class="analyst-ramal-center" title="Ramal${ramalSource} ${escapePanelHtml(ramalDisplay)}${connection.isPbxRegistered && !usesPbxRamal ? ' · PBX conectado' : ''}">${platformLabel}${escapePanelHtml(ramalDisplay)}</span>`
            : '<span class="analyst-ramal-center"></span>';

          const compactStatus = ({
            'status-1': 'Livre',
            'status-2': isRealNpxCall ? 'Em ligação' : 'Ocupado',
            'status-5': isRealNpxCall ? 'Em ligação durante pausa' : 'Pausa',
            'status-pbx-free': 'Livre',
            'status-pbx-busy': 'Em ligação',
            'status-npx-unverified': connection.isNpxRinging ? 'Chamando' : 'Estado não confirmado',
            'status-npx-disconnected': 'Ramal desconectado',
            'status-offline': 'Offline'
          })[statusClass];
          const markup = `
            <div class="analyst-row-main">
              <div class="analyst-name-info">
                <span class="penalty-tag">${escapePanelHtml(agent.penalty || 1)}</span>
                <span class="analyst-name" title="${escapePanelHtml(agent.name)}">${escapePanelHtml(agent.name)}</span>
                <button type="button" class="details-btn" title="Ver métricas" aria-label="Métricas de ${escapePanelHtml(agent.name)}" aria-controls="${drawerId}" aria-expanded="false">
                  <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
                </button>
              </div>
              ${badgeHtml}
              ${ramalRightHtml}
              <span class="visually-hidden voice-compact-status">${compactStatus}</span>
            </div>
            <div class="analyst-metrics-drawer" id="${drawerId}" hidden>
              <div class="metrics-grid">
                <div class="metric-item">
                  <span class="metric-lbl"><i class="fa-solid fa-right-to-bracket"></i> Logado</span>
                  <span class="metric-val">${escapePanelHtml(agent.total_loged_time || '00:00:00')}</span>
                </div>
                <div class="metric-item">
                  <span class="metric-lbl"><i class="fa-solid fa-circle-pause"></i> Pausado</span>
                  <span class="metric-val">${escapePanelHtml(agent.total_paused_time || '00:00:00')}</span>
                </div>
                <div class="metric-item">
                  <span class="metric-lbl"><i class="fa-solid fa-phone"></i> Atend.</span>
                  <span class="metric-val">${escapePanelHtml(agent.total_call_time || '00:00:00')}</span>
                </div>
                <div class="metric-item">
                  <span class="metric-lbl"><i class="fa-solid fa-mug-hot"></i> Ocioso</span>
                  <span class="metric-val">${escapePanelHtml(agent.total_lazy_time || '00:00:00')}</span>
                </div>
              </div>
            </div>
          `;

          const expanded = expandedAnalysts.has(agentKey);
          card.classList.toggle('active', expanded);
          const target = previous || card;
          if (!previous || voiceCardMarkup.get(previous) !== markup ||
              previous.className !== card.className || previous.title !== card.title ||
              previous.dataset.agentRamal !== card.dataset.agentRamal) {
            card.innerHTML = markup;
            if (previous) patchVoiceCard(previous, card);
            setVoiceMetricsExpanded(target, expanded);
            voiceCardMarkup.set(target, markup);
          }

          const atPosition = analystsList.children[index] || null;
          if (atPosition !== target) analystsList.insertBefore(target, atPosition);
        });
        for (const unused of previousCards.values()) unused.remove();
        if (focused?.isConnected && analystsList.contains(focused) && document.activeElement !== focused) {
          focused.focus({ preventScroll: true });
        }
      }
    }
  });

  // 4. Calcula contagens agregadas do painel de Voz
  syncVoiceLabels();
  const totalComercial = data.departments['InfoBrasil_Comercial']?.agents_online || 0;
  const totalFinan = data.departments['Infobrasil_finan']?.agents_online || 0;
  const totalSped = data.departments['InfoBrasil_SPED_Fiscal']?.agents_online || 0;
  const totalSuporte = data.departments['InfoBrasil_Suporte']?.agents_online || 0;
  const totalPonto = data.departments['InfoBrasil_Ponto']?.agents_online || 0;

  const totalOutros = totalComercial + totalFinan + totalSped + totalPonto;
  const totalVoz = totalOutros + totalSuporte;

  const outrosOnlineBadge = document.getElementById('outros-online-badge');
  if (outrosOnlineBadge) {
    outrosOnlineBadge.textContent = `${totalOutros} Online`;
  }

  const voiceSummaryCount = document.getElementById('voice-summary-count');
  if (voiceSummaryCount) {
    voiceSummaryCount.textContent = `${totalVoz} Online`;
  }

  // 5. Renderiza a metade do Chat (PrixChat)
  renderPrixChat(data.prixchat);

  // 6. Atualiza o Ticker da Escala de Sábado, Sobreaviso e Férias com Pills Coloridas
  const tickerTextEl = document.getElementById('ticker-text');
  if (!data.horarios && tickerTextEl) {
    tickerTextEl.textContent = 'Escala e sobreaviso indisponíveis — aguardando conexão com o servidor de horários.';
  }
  if (data.horarios) {
    if (tickerTextEl) {
      const htmlContent = data.horarios.tickerHtml;
      if (htmlContent) {
        if (tickerTextEl.innerHTML !== htmlContent) {
          tickerTextEl.innerHTML = htmlContent;
        }
      } else {
        const plainText = data.horarios.tickerText || '';
        if (tickerTextEl.textContent !== plainText) {
          tickerTextEl.textContent = plainText;
        }
      }
    }

    // --- BIRTHDAY MODE: decora o painel inteiro ---
    const hasToday = data.horarios.aniversariantesHojeData && data.horarios.aniversariantesHojeData.length > 0;
    if (hasToday) {
      if (!document.body.classList.contains('birthday-mode')) {
        document.body.classList.add('birthday-mode');
        startPartyDecorations(data.horarios.aniversariantesHojeData);
      }
    } else {
      if (document.body.classList.contains('birthday-mode')) {
        document.body.classList.remove('birthday-mode');
        stopPartyDecorations();
      }
    }
  }

  // 7. Efeito Sonoro quando a fila total aumenta
  if (allQueueCountsKnown && previousTotalQueue != null && currentTotalQueue > previousTotalQueue) {
    playQueueBeep();
  }
  previousTotalQueue = allQueueCountsKnown ? currentTotalQueue : null;
}

// --- CONTROLE DE TELA CHEIA (F11) ---
function checkFullscreen() {
  const isFullscreen = 
    window.innerHeight === window.screen.height || 
    window.matchMedia('(display-mode: fullscreen)').matches ||
    document.fullscreenElement !== null;

  if (isFullscreen) {
    document.body.classList.add('fullscreen-mode');
  } else {
    document.body.classList.remove('fullscreen-mode');
  }
}

// --- SEMÁFORO DE DISPONIBILIDADE SEFAZ ---
function renderSefazWidget(sefazData) {
  if (!sefazData) return;
  const radarList = document.getElementById('sefaz-radar-list');
  if (!radarList) return;

  const lastUpdateMs = Date.parse(sefazData.lastUpdate);
  const isStale = !Number.isFinite(lastUpdateMs) || Math.abs(Date.now() - lastUpdateMs) > 180000;
  const presentation = {
    OK: ['status-ok', 'NORMAL'],
    WARNING: ['status-warning', 'INSTÁVEL'],
    CONTINGENCY: ['status-warning', 'INSTÁVEL'],
    DANGER: ['status-danger', 'INDISPONÍVEL'],
    OFF: ['status-danger', 'INDISPONÍVEL'],
    UNKNOWN: ['status-unknown', 'SEM DADOS'],
    STALE: ['status-unknown status-stale', 'DESATUALIZADO']
  };
  const seen = new Set();

  for (const row of radarList.querySelectorAll('[data-sefaz-document]')) {
    const doc = sefazData[row.dataset.sefazDocument];
    const rawStatus = doc?.status;
    const candidate = isStale ? 'STALE' :
      (rawStatus !== 'STALE' && Object.hasOwn(presentation, rawStatus) ? rawStatus : 'UNKNOWN');
    const [classes, label] = presentation[candidate];
    seen.add(candidate);

    const name = row.querySelector('.doc-badge').textContent;
    const description = isStale ? 'Consulta do painel desatualizada' :
      (doc?.detail || 'Aguardando consulta ao monitor IntegraNotas');
    const title = name + ' (CE): ' + description;
    const ariaLabel = name + ' CE: ' + label;
    const className = 'sefaz-radar-row ' + classes;
    const statusText = row.querySelector('.latency-text');
    if (row.className !== className) row.className = className;
    if (row.title !== title) row.title = title;
    if (row.getAttribute('aria-label') !== ariaLabel) row.setAttribute('aria-label', ariaLabel);
    if (statusText.textContent !== label) statusText.textContent = label;
  }

  const globalBadge = document.getElementById('sefaz-global-badge');
  if (!globalBadge) return;
  let summary = ['status-ok', 'fa-circle-check', ''];
  if (seen.has('DANGER') || seen.has('OFF')) {
    summary = ['status-danger', 'fa-circle-xmark', 'SERVIÇO OFFLINE'];
  } else if (seen.has('WARNING') || seen.has('CONTINGENCY')) {
    summary = ['status-warning', 'fa-triangle-exclamation', 'OSCILANDO'];
  } else if (seen.has('UNKNOWN') || seen.has('STALE')) {
    summary = ['status-unknown', 'fa-circle-question', 'SEM CONFIRMAÇÃO'];
  }

  const [status, icon, label] = summary;
  const className = 'sefaz-global-badge ' + status;
  const badgeIcon = globalBadge.querySelector('i');
  const badgeLabel = globalBadge.querySelector('span');
  const iconClass = 'fa-solid ' + icon;
  if (globalBadge.hidden !== !label) globalBadge.hidden = !label;
  if (globalBadge.className !== className) globalBadge.className = className;
  if (badgeIcon.className !== iconClass) badgeIcon.className = iconClass;
  if (badgeLabel.textContent !== label) badgeLabel.textContent = label;
}

window.addEventListener('resize', checkFullscreen);
document.addEventListener('fullscreenchange', checkFullscreen);
// Execução inicial
checkFullscreen();

// --- SISTEMA DE DECORAÇÃO DE FESTA (BIRTHDAY MODE) ---
let _partyInterval = null;
let _partyContainer = null;

function startPartyDecorations(birthdayPeople) {
  if (_partyContainer) return; // já ativo

  // Container principal de decorações
  _partyContainer = document.createElement('div');
  _partyContainer.id = 'party-decorations';
  _partyContainer.style.cssText = 'position:fixed;inset:0;z-index:5;pointer-events:none;overflow:hidden;';
  document.body.appendChild(_partyContainer);

  // Cria balões flutuantes
  const balloons = ['🎈','🎈','🎈','🎈','🎈','🎈','🎈','🎈'];
  const colors = ['#ff4d4d','#ff9900','#ffee00','#44cc44','#4499ff','#cc44ff','#ff44aa','#00cccc'];
  balloons.forEach((b, i) => {
    const el = document.createElement('div');
    const left = 3 + (i / balloons.length) * 94;
    const dur = 12 + Math.random() * 10;
    const delay = -(Math.random() * dur);
    const size = 28 + Math.random() * 16;
    el.style.cssText = `
      position:absolute;
      bottom:-80px;
      left:${left}%;
      font-size:${size}px;
      filter: hue-rotate(${i * 45}deg);
      animation: balloon-float ${dur}s ease-in-out ${delay}s infinite;
      user-select:none;
      line-height:1;
    `;
    el.textContent = b;
    _partyContainer.appendChild(el);
  });

  // Cria fitas/streamers caindo do topo
  const streamerColors = ['#ff4d4d','#ffee00','#44cc44','#4499ff','#ff44aa','#ff9900','#cc44ff','#ffffff'];
  for (let i = 0; i < 20; i++) {
    const el = document.createElement('div');
    const left = Math.random() * 100;
    const dur = 4 + Math.random() * 5;
    const delay = -(Math.random() * dur);
    const width = 4 + Math.random() * 5;
    const height = 18 + Math.random() * 20;
    const color = streamerColors[i % streamerColors.length];
    el.style.cssText = `
      position:absolute;
      top:-30px;
      left:${left}%;
      width:${width}px;
      height:${height}px;
      background:${color};
      border-radius:2px;
      opacity:0.7;
      animation: streamer-fall ${dur}s linear ${delay}s infinite;
    `;
    _partyContainer.appendChild(el);
  }

  // Banner de aniversário no topo do painel
  const names = birthdayPeople.map(p => p.nome).join(' & ');
  const banner = document.createElement('div');
  banner.id = 'birthday-banner';
  banner.style.cssText = `
    position:absolute;
    top:0;left:0;right:0;
    height:4px;
    background: linear-gradient(90deg, #ff0000,#ff8800,#ffff00,#00cc44,#0088ff,#aa00ff,#ff00aa,#ff0000);
    background-size: 200% auto;
    animation: banner-slide 3s linear infinite;
    z-index:10;
  `;
  _partyContainer.appendChild(banner);

  // Segundo banner embaixo (espelhado)
  const banner2 = banner.cloneNode();
  banner2.style.top = 'auto';
  banner2.style.bottom = '0';
  _partyContainer.appendChild(banner2);

  // Chapeuzinhos de festa flutuando pela tela (subindo e descendo)
  const hatEmojis = ['🎉', '🎊', '🎉', '🎊', '🎉', '🎊'];
  const hatDirections = ['up', 'down', 'up', 'down', 'up', 'down']; // alternados
  hatEmojis.forEach((emoji, i) => {
    const hat = document.createElement('div');
    const left = 8 + (i / hatEmojis.length) * 84; // espalhados horizontalmente
    const size = 30 + Math.random() * 20;
    const dur = 10 + Math.random() * 8;
    const delay = -(Math.random() * dur);
    const rot = (Math.random() - 0.5) * 40;
    const goUp = hatDirections[i] === 'up';
    const anim = goUp ? 'hat-float-up' : 'hat-float-down';

    hat.style.cssText = `
      position: absolute;
      left: ${left}%;
      ${goUp ? 'bottom: -60px' : 'top: -60px'};
      font-size: ${size}px;
      transform: rotate(${rot}deg);
      line-height: 1;
      user-select: none;
      animation: ${anim} ${dur}s ease-in-out ${delay}s infinite;
      filter: drop-shadow(0 2px 8px rgba(0,0,0,0.35));
      z-index: 6;
    `;
    hat.textContent = emoji;
    _partyContainer.appendChild(hat);
  });
}

function stopPartyDecorations() {
  if (_partyContainer) {
    _partyContainer.style.transition = 'opacity 1s ease';
    _partyContainer.style.opacity = '0';
    setTimeout(() => {
      if (_partyContainer) { _partyContainer.remove(); _partyContainer = null; }
    }, 1000);
  }
  clearInterval(_partyInterval);
  _partyInterval = null;
}

// Confete em POPPERS LATERAIS — estoura das bordas esquerda e direita da foto
function launchSideConfetti(photoLeft, photoTop, photoSize) {
  const colors = ['#ff0000','#ff8800','#ffff00','#00cc44','#0088ff','#aa00ff','#ff00aa','#ffffff','#ffdd00','#ff69b4'];
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;inset:0;z-index:10001;pointer-events:none;overflow:hidden;';
  document.body.appendChild(container);

  const leftX  = photoLeft;                     // borda esquerda
  const rightX = photoLeft + photoSize;          // borda direita
  const midY   = photoTop  + photoSize * 0.45;  // altura do centro da foto

  for (let i = 0; i < 100; i++) {
    const fromRight = i >= 50;                  // metade de cada lado
    const startX = fromRight ? rightX : leftX;
    const startY = midY + (Math.random() - 0.5) * photoSize * 0.35;

    // Ângulo: estoura para fora em leque de ±75° na horizontal
    const spreadDeg = (Math.random() * 150) - 75;        // -75° a +75°
    const rad = (spreadDeg * Math.PI) / 180;
    const dist = 180 + Math.random() * 400;

    // Direção base: para fora da foto + queda com gravidade
    const dx = fromRight
      ?  Math.cos(rad) * dist                            // direita: vai para direita
      : -Math.cos(rad) * dist;                           // esquerda: vai para esquerda
    const dy = Math.abs(Math.sin(rad)) * dist * 0.6      // spread vertical
             + 150 + Math.random() * 200;                // gravidade para baixo

    const piece    = document.createElement('div');
    const color    = colors[Math.floor(Math.random() * colors.length)];
    const sz       = 6 + Math.random() * 8;
    const isCircle = Math.random() > 0.5;
    const dur      = 1.5 + Math.random() * 1.8;
    const delay    = Math.random() * 0.4;
    const spin     = (Math.random() - 0.5) * 900;

    piece.style.cssText = `
      position:absolute;
      left:${startX - sz/2}px;
      top:${startY  - sz/2}px;
      width:${sz}px;
      height:${isCircle ? sz : sz * 0.35}px;
      background:${color};
      border-radius:${isCircle ? '50%' : '2px'};
      opacity:1;
    `;

    const animName = `sc${i}_${Date.now()}`;
    const styleEl  = document.createElement('style');
    styleEl.textContent = `@keyframes ${animName}{0%{transform:translate(0,0) rotate(0deg);opacity:1;}75%{opacity:1;}100%{transform:translate(${dx}px,${dy}px) rotate(${spin}deg);opacity:0;}}`;
    document.head.appendChild(styleEl);
    piece.style.animation = `${animName} ${dur}s ease-out ${delay}s forwards`;
    container.appendChild(piece);
    setTimeout(() => styleEl.remove(), (dur + delay + 0.5) * 1000);
  }
  return container;
}

// --- ZOOM DO ANIVERSARIANTE QUANDO PASSAR NO LETREIRO ---
(function initBirthdayZoom() {
  let zooming = false;
  let birthdayIndex = 0; // reveza entre os aniversariantes do dia

  function checkBirthdayPillPosition() {
    if (zooming) return;
    const pill = document.querySelector('.pill-aniversariantes');
    if (!pill) return;

    // Usa a posição da 1ª foto para detectar o momento de disparar
    const firstImg = pill.querySelector('strong img');
    if (!firstImg) return;

    const rect = firstImg.getBoundingClientRect();
    const screenCenterX = window.innerWidth / 2;

    if (rect.width > 0 && rect.left < screenCenterX + 80 && rect.right > screenCenterX - 80) {
      // Pega todos os aniversariantes do dia e seleciona pelo índice atual
      const allImgs = pill.querySelectorAll('strong img');
      const imgToShow = allImgs[birthdayIndex % allImgs.length];
      // Avança o índice para o próximo ciclo (revezamento)
      birthdayIndex = (birthdayIndex + 1) % allImgs.length;
      triggerBirthdayZoom(imgToShow);
    }
  }

  function triggerBirthdayZoom(imgEl) {
    zooming = true;

    const strong = imgEl.closest('strong');
    const rawText = strong ? strong.textContent : '';
    const nome = rawText.replace(/🎉|🎂/g, '').replace(/Feliz Aniversário[,\s]*/i, '').trim();

    const srcRect = imgEl.getBoundingClientRect();

    // Overlay escuro
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(0,0,0,0);pointer-events:none;transition:background 0.5s ease;';
    document.body.appendChild(overlay);

    // Avatar flutuante com chapeuzinho
    const size = Math.min(window.innerWidth, window.innerHeight) * 0.32;
    const cx = (window.innerWidth - size) / 2;
    const cy = (window.innerHeight - size) / 2 - 50;

    const flyEl = document.createElement('div');
    flyEl.style.cssText = `position:fixed;left:${srcRect.left}px;top:${srcRect.top}px;width:${srcRect.width}px;height:${srcRect.height}px;border-radius:50%;z-index:9999;pointer-events:none;overflow:visible;`;
    flyEl.innerHTML = `
      <div style="width:100%;height:100%;border-radius:50%;overflow:hidden;position:relative;z-index:1;background:#1e293b;display:flex;align-items:center;justify-content:center;">
        <img src="${escapePanelHtml(imgEl.src)}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;display:block;" onerror="this.style.display='none'; this.parentElement.innerHTML='<span style=\'font-size:3.5rem;\'>🎂</span>';">
      </div>
      <div class="birthday-hat" style="position:absolute;top:-55%;left:50%;transform:translateX(-60%) rotate(-20deg);font-size:0;z-index:2;transition:font-size 0.5s ease;line-height:1;">🎩</div>`;
    document.body.appendChild(flyEl);

    // Texto "Parabéns!"
    const nameEl = document.createElement('div');
    nameEl.style.cssText = 'position:fixed;left:50%;top:calc(50% + 115px);transform:translateX(-50%);z-index:9999;color:#ffeb3b;font-size:2.2rem;font-weight:800;text-shadow:0 2px 15px rgba(255,235,59,0.6),0 0 30px rgba(255,235,59,0.3);opacity:0;transition:opacity 0.5s ease;pointer-events:none;white-space:nowrap;font-family:inherit;letter-spacing:1px;';
    nameEl.textContent = `🎉 Parabéns, ${nome}! 🎂`;
    document.body.appendChild(nameEl);

    // Fase 1: expande para o centro
    requestAnimationFrame(() => requestAnimationFrame(() => {
      overlay.style.background = 'rgba(0,0,0,0.65)';

      flyEl.style.transition = 'left 0.8s ease, top 0.8s ease, width 0.8s ease, height 0.8s ease';
      flyEl.style.left = `${cx}px`;
      flyEl.style.top = `${cy}px`;
      flyEl.style.width = `${size}px`;
      flyEl.style.height = `${size}px`;

      // Anel arco-íris
      flyEl.style.padding = '5px';
      flyEl.style.background = 'linear-gradient(45deg,#ff0000,#ff8000,#ffff00,#00ff00,#0000ff,#8000ff,#ff0080)';
      flyEl.style.backgroundSize = '400% 400%';
      flyEl.style.animation = 'rainbow-glow 2s linear infinite';
      flyEl.style.boxShadow = '0 0 50px rgba(255,255,255,0.5)';

      // Chapeuzinho e nome aparecem após expansão
      setTimeout(() => {
        const hat = flyEl.querySelector('.birthday-hat');
        if (hat) hat.style.fontSize = '70%';
        nameEl.style.opacity = '1';
      }, 800);
    }));

    // Fase 2: encolhe de volta para o rodapé após 10s
    setTimeout(() => {
      nameEl.style.opacity = '0';
      const hat = flyEl.querySelector('.birthday-hat');
      if (hat) hat.style.fontSize = '0';
      flyEl.style.transition = 'left 0.8s ease, top 0.8s ease, width 0.8s ease, height 0.8s ease, opacity 0.6s ease';
      flyEl.style.left = `${srcRect.left}px`;
      flyEl.style.top = `${srcRect.top}px`;
      flyEl.style.width = `${srcRect.width}px`;
      flyEl.style.height = `${srcRect.height}px`;
      flyEl.style.opacity = '0';
      overlay.style.background = 'rgba(0,0,0,0)';
    }, 10000);

    // Fase 3: limpa tudo
    setTimeout(() => {
      flyEl.remove();
      overlay.remove();
      nameEl.remove();
      // Aguarda ~15 minutos antes de permitir o próximo disparo
      // O trigger só acontece quando a foto passar no centro do ticker novamente
      setTimeout(() => { zooming = false; }, 15 * 60 * 1000 - 11000);
    }, 11000);
  }

  setInterval(checkBirthdayPillPosition, 300);
})();



// Categorias visuais de pausas observadas no NPX; nenhuma ação é enviada.
const pauseVisualCategories = [
  {
    title: "☕ Pausas Pessoais / Fisiológicas",
    color: "#ea580c",
    items: [
      { id: "Água_5'", label: "Água", time: "5 min", icon: "fa-solid fa-glass-water" },
      { id: "Banheiro_10'", label: "Banheiro", time: "10 min", icon: "fa-solid fa-restroom" },
      { id: "Lanche_10'", label: "Lanche", time: "10 min", icon: "fa-solid fa-burger" },
      { id: "Almoço", label: "Almoço", time: "2h", icon: "fa-solid fa-utensils" },
      { id: "AssuntoPessoal_45'", label: "Assunto Pessoal", time: "45 min", icon: "fa-solid fa-user-clock" }
    ]
  },
  {
    title: "💻 Operacional / Atendimento",
    color: "#2563eb",
    items: [
      { id: "Em Atend_45'", label: "Em Atendimento", time: "45 min", icon: "fa-solid fa-headset" },
      { id: "WhatsApp_45'", label: "WhatsApp", time: "45 min", icon: "fa-brands fa-whatsapp" },
      { id: "ProcTestes_45'", label: "Processos/Testes", time: "45 min", icon: "fa-solid fa-vial" },
      { id: "NossaTelecom", label: "Nossa Telecom", time: "Livre", icon: "fa-solid fa-phone" }
    ]
  },
  {
    title: "🏢 Eventos / Externos",
    color: "#7c3aed",
    items: [
      { id: "Meeting_2h", label: "Reunião / Meeting", time: "2h", icon: "fa-solid fa-users" },
      { id: "DemoRemota_3h", label: "Demo Remota", time: "3h", icon: "fa-solid fa-desktop" },
      { id: "Instal.Remota", label: "Instalação Remota", time: "Livre", icon: "fa-solid fa-download" },
      { id: "Trein.Interno", label: "Treinamento Interno", time: "Livre", icon: "fa-solid fa-chalkboard-user" },
      { id: "Trein.Remoto", label: "Treinamento Remoto", time: "Livre", icon: "fa-solid fa-laptop-file" },
      { id: "Serv.Externo", label: "Serviço Externo", time: "Livre", icon: "fa-solid fa-car" },
      { id: "Representantes", label: "Representantes", time: "Livre", icon: "fa-solid fa-handshake" }
    ]
  }
];

function getPauseCategoryVisual(pauseName) {
  const raw = String(pauseName || '').trim();
  const norm = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  let matchedColor = null;
  let matchedIcon = 'fa-solid fa-circle-pause';
  if (Array.isArray(pauseVisualCategories)) {
    for (const group of pauseVisualCategories) {
      for (const item of (group.items || [])) {
        const itemNormId = String(item.id || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
        const itemNormLbl = String(item.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
        if (
          raw === item.id ||
          raw === item.label ||
          (norm && (
            norm === itemNormId ||
            norm === itemNormLbl ||
            (norm.length >= 3 && (itemNormId.includes(norm) || norm.includes(itemNormId) || itemNormLbl.includes(norm) || norm.includes(itemNormLbl)))
          ))
        ) {
          matchedColor = group.color;
          if (item.icon) matchedIcon = item.icon;
          break;
        }
      }
      if (matchedColor) break;
    }
  }
  if (!matchedColor) {
    if (/(agua|banheiro|lanche|almoco|pessoal|cafe)/.test(norm)) {
      matchedColor = '#ea580c';
    } else if (/(atend|whatsapp|proc|teste|telecom|operac)/.test(norm)) {
      matchedColor = '#2563eb';
    } else if (/(meeting|reuniao|demo|instal|trein|externo|representante)/.test(norm)) {
      matchedColor = '#7c3aed';
    }
  }
  if (matchedColor === '#ea580c') {
    return { category: 'personal', color: '#ea580c', bg: '#fff7ed', border: '#fdba74', text: '#9a3412', icon: matchedIcon };
  }
  if (matchedColor === '#2563eb') {
    return { category: 'operational', color: '#2563eb', bg: '#eff6ff', border: '#93c5fd', text: '#1e3a8a', icon: matchedIcon };
  }
  if (matchedColor === '#7c3aed') {
    return { category: 'external', color: '#7c3aed', bg: '#f5f3ff', border: '#c4b5fd', text: '#4c1d95', icon: matchedIcon };
  }
  return { category: 'default', color: '#0284c7', bg: '#f0f9ff', border: '#7dd3fc', text: '#0c4a6e', icon: matchedIcon };
}

function buildPausePillHtml(statusLabel, timeStr, isOverLimit) {
  const visual = getPauseCategoryVisual(statusLabel);
  const styleAttr = isOverLimit
    ? ''
    : ` style="--pause-pill-bg:${visual.bg};--pause-pill-border:${visual.border};--pause-pill-text:${visual.text};--pause-pill-accent:${visual.color};"`;
  const titleText = isOverLimit ? 'Em Pausa (TEMPO LIMITE EXCEDIDO!)' : 'Em Pausa';
  const icon = `<i class="${escapePanelHtml(visual.icon)} pause-pill-icon" aria-hidden="true"></i>`;
  return `<span class="status-text-badge status-5 pause-status-pill pause-cat-${visual.category} ${isOverLimit ? 'alert' : ''}" data-pause-category="${visual.category}"${styleAttr} title="${titleText}" aria-label="Pausa observada: ${escapePanelHtml(statusLabel)}">${renderVoiceBadgeContent(icon, statusLabel, timeStr || '00:00')}</span>`;
}

function resolveAgentRealPauseState(agent, baseConnection) {
  const stateApi = window.InfoBoardAgentState;
  const connection = baseConnection || (stateApi && typeof stateApi.getAgentConnectionState === 'function'
    ? stateApi.getAgentConnectionState(agent || {})
    : { pauseName: 'Em Pausa', isRealNpxCall: false, isCallActive: false, isPaused: false, isPbxRegistered: false });
  let npxFallback = null;
  if (connection.isPbxRegistered && stateApi && typeof stateApi.getAgentConnectionState === 'function') {
    npxFallback = stateApi.getAgentConnectionState({ ...(agent || {}), pbxStatus: undefined });
  }
  const opStatus = Number(agent?.npxOperational?.status);
  const rawStatus = Number(agent?.status);
  const isExplicitlyDisconnected = rawStatus === 0 || opStatus === 0;
  const isExplicitlyUnpaused = !isExplicitlyDisconnected &&
    (opStatus === 1 || (rawStatus === 1 && opStatus !== -1)) &&
    Number(agent?.paused) === 0 &&
    agent?.paused !== true;
  const hasExplicitNpxPause = !isExplicitlyDisconnected && !isExplicitlyUnpaused && (
    Number(agent?.paused) === 1 ||
    agent?.paused === true ||
    (rawStatus === -1 && opStatus !== 1) ||
    opStatus === -1
  );
  let isPaused = !isExplicitlyUnpaused && Boolean(connection.isPaused || npxFallback?.isPaused || hasExplicitNpxPause);
  let pauseName = (
    (connection.isPaused && connection.pauseName) ||
    (npxFallback?.isPaused && npxFallback.pauseName) ||
    String(agent?.pause_type || agent?.npxOperational?.pauseReason || '').trim() ||
    connection.pauseName ||
    'Em Pausa'
  );

  return {
    connection,
    pauseName,
    isRealNpxCall: Boolean(connection.isRealNpxCall),
    isCallActive: Boolean(connection.isCallActive),
    isPaused
  };
}

// --- LÓGICA DE EVENTOS ANIMADOS ---
let lastEventShowTime = 0;
let eventHideTimer = 0;
let eventNoticesPaused = false;
let currentScheduleEvent = null;
const EVENT_INTERVAL_MS = 60 * 60 * 1000; // 60 MINUTOS
const EVENT_DURATION_MS = 60 * 1000; // duração do aviso em tela cheia
const EVENT_AVATAR_FALLBACK = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"%3E%3Crect width="96" height="96" rx="48" fill="%23e2e8f0"/%3E%3Ccircle cx="48" cy="36" r="18" fill="%2394a3b8"/%3E%3Cpath d="M16 88c4-20 17-30 32-30s28 10 32 30" fill="%2394a3b8"/%3E%3C/svg%3E';
const TRUSTED_EVENT_IMAGE_HOSTS = new Set([
  '192.168.243.2:8888',
  'srv-ads002:8888'
]);

function safeEventImageSrc(src) {
  if (!src) return EVENT_AVATAR_FALLBACK;
  try {
    const url = new URL(String(src), 'http://192.168.243.2:8888/');
    const trustedProtocol = url.protocol === 'http:' || url.protocol === 'https:';
    const trustedHost = TRUSTED_EVENT_IMAGE_HOSTS.has(url.host.toLowerCase());
    if (!trustedProtocol || !trustedHost || url.username || url.password) return EVENT_AVATAR_FALLBACK;
    return url.href;
  } catch {
    return EVENT_AVATAR_FALLBACK;
  }
}

function createEventParticipantNode(participant, index, partyMode) {
  const person = participant && typeof participant === 'object' ? participant : {};
  const hasInfo = Boolean(person.info);
  const wrapper = document.createElement('div');
  wrapper.className = partyMode
    ? `party-bubble${hasInfo ? ' convidado' : ''}`
    : `event-participant-badge${hasInfo ? ' convidado' : ''}`;
  wrapper.style.animationDelay = `${(index % (partyMode ? 4 : 3)) * 0.4}s`;

  const image = document.createElement('img');
  image.src = safeEventImageSrc(person.imgSrc);
  image.alt = String(person.nome || 'Participante');
  image.addEventListener('error', () => {
    if (image.src !== EVENT_AVATAR_FALLBACK) image.src = EVENT_AVATAR_FALLBACK;
  }, { once: true });
  wrapper.appendChild(image);

  const name = document.createElement('span');
  if (partyMode) name.className = 'name-tag';
  name.textContent = String(person.nome || 'Participante');
  wrapper.appendChild(name);

  if (hasInfo) {
    const info = document.createElement(partyMode ? 'span' : 'small');
    if (partyMode) info.className = 'info-tag';
    info.textContent = String(person.info);
    wrapper.appendChild(info);
  }

  return wrapper;
}

function checkEventOverlay(dashData) {
  const events = dashData?.horarios?.eventos;
  const today = new Date();
  const availableEvents = Array.isArray(events) ? events : [];
  let undated = null;
  const dated = availableEvents.find(event => {
    if (typeof event?.data_titulo !== 'string' || !event.data_titulo.trim()) return false;
    const date = event.data_titulo.match(/^(\d{2})\/(\d{2})(?:\/(\d{4}))?/);
    if (!date) {
      undated ??= event;
      return false;
    }
    const [, day, month, year] = date;
    return Number(day) === today.getDate() && Number(month) === today.getMonth() + 1 &&
      (!year || Number(year) === today.getFullYear());
  });
  currentScheduleEvent = dated || undated;
  const show = document.getElementById('show-current-event');
  const status = document.getElementById('ticker-event-status');
  show.disabled = !currentScheduleEvent;
  const message = currentScheduleEvent?.data_titulo ||
    (Array.isArray(events) ? 'Nenhum evento para hoje.' : 'Agenda indisponível.');
  if (status.textContent !== message) status.textContent = message;

  const overlay = document.getElementById('event-overlay');
  const eventsMenu = document.getElementById('ticker-events');
  if (eventNoticesPaused || !currentScheduleEvent || overlay.open || eventsMenu.matches(':popover-open')) return;

  const now = Date.now();
  if (now - lastEventShowTime > EVENT_INTERVAL_MS) {
    lastEventShowTime = now;
    showEventOverlay(currentScheduleEvent);
  }
}

function showEventOverlay(evento) {
  let title = evento.data_titulo || 'Evento';
  let dateText = '';

  if (title.includes('—')) {
    const parts = title.split('—'); dateText = parts[0].trim(); title = parts[1].trim();
  } else if (title.includes('-')) {
    const parts = title.split('-'); dateText = parts[0].trim(); title = parts[1].trim();
  }

  // Lógica para transformar a data em "HOJE!" se for a data atual
  if (dateText) {
    const today = new Date();
    const dd = String(today.getDate()).padStart(2, '0');
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const yyyy = today.getFullYear();
    const todayString = `${dd}/${mm}/${yyyy}`;

    // Testa se a string da data contém a data de hoje (ex: '02/10/2026')
    if (dateText.includes(todayString) || dateText.includes(`${dd}/${mm}`)) {
      dateText = 'HOJE!';
    }
  }

  const grid = document.getElementById('event-overlay-participants');
  const overlay = document.getElementById('event-overlay');
  const content = document.querySelector('.event-overlay-content');

  const isParty = title.toLowerCase().includes('happy hour') || title.toLowerCase().includes('churrasco') || (evento.obs && evento.obs.toLowerCase().includes('churrasco'));

  if (isParty) {
    overlay.style.background = 'linear-gradient(135deg, #f6d365 0%, #fda085 100%)';
    overlay.style.justifyContent = 'center';
    overlay.style.paddingTop = '0';

    content.style.background = 'transparent';
    content.style.boxShadow = 'none';
    content.style.border = 'none';
    content.style.backdropFilter = 'none';

    // Remove o ícone grande do topo
    const iconDiv = document.querySelector('.event-icon');
    if (iconDiv) {
      iconDiv.innerHTML = '';
      iconDiv.style.marginBottom = '0';
    }

    const dateDiv = document.getElementById('event-overlay-date');
    dateDiv.className = '';
    const isHoje = dateText === 'HOJE!';
    dateDiv.style.cssText = isHoje
      ? 'background: #ea580c; color: #fff; padding: 6px 25px; border-radius: 30px; font-weight: 900; letter-spacing: 2px; font-size: 1.3rem; display: inline-block; margin-bottom: 25px; box-shadow: 0 4px 15px rgba(234, 88, 12, 0.4); border: 2px solid rgba(255,255,255,0.3); animation: pulseDate 2s infinite;'
      : 'background: rgba(0,0,0,0.15); color: #fff; padding: 6px 20px; border-radius: 30px; font-weight: 700; letter-spacing: 1px; font-size: 1.1rem; display: inline-block; margin-bottom: 25px; box-shadow: 0 4px 10px rgba(0,0,0,0.1); border: 2px solid rgba(255,255,255,0.15);';

    dateDiv.textContent = isHoje ? dateText : ('🗓️ ' + dateText);

    // Coloca os emojis nas laterais e faz o título principal ser MUITO mais chamativo
    const titleElement = document.getElementById('event-overlay-title');
    titleElement.textContent = '';
    const titleRow = document.createElement('div');
    titleRow.style.cssText = 'display:flex;justify-content:center;align-items:center;gap:30px;margin-bottom:30px;';
    const leftEmoji = document.createElement('span');
    leftEmoji.style.cssText = 'font-size:7rem;filter:drop-shadow(0 5px 15px rgba(194,65,12,0.4));animation:partyBounce 2s infinite alternate;';
    leftEmoji.textContent = '🍻';
    const partyTitle = document.createElement('span');
    partyTitle.className = 'party-flashy-title';
    partyTitle.textContent = title;
    const rightEmoji = document.createElement('span');
    rightEmoji.style.cssText = 'font-size:7rem;filter:drop-shadow(0 5px 15px rgba(194,65,12,0.4));animation:partyBounce 2s infinite alternate;animation-delay:0.5s;';
    rightEmoji.textContent = '🍖';
    titleRow.append(leftEmoji, partyTitle, rightEmoji);
    titleElement.appendChild(titleRow);

    titleElement.classList.remove('event-title-glow');
    document.getElementById('event-overlay-details').textContent = '';

    const obsDiv = document.getElementById('event-overlay-obs');
    obsDiv.className = '';
    obsDiv.style.cssText = 'font-size: 1.6rem; color: #fff; background: rgba(0,0,0,0.15); padding: 10px 30px; border-radius: 30px; font-weight: bold; margin-bottom: 35px; display: inline-block; box-shadow: 0 5px 15px rgba(0,0,0,0.1); border: 2px solid rgba(255,255,255,0.15);';
    obsDiv.textContent = evento.obs || 'Bora comemorar! 🎉';

    grid.style.display = 'block';

    grid.innerHTML = `
      <style>
        .party-flashy-title {
          font-size: 8rem;
          font-weight: 900;
          text-transform: uppercase;
          background: linear-gradient(90deg, #fffbeb 0%, #fef08a 50%, #fde047 100%);
          -webkit-background-clip: text;
          -webkit-text-fill-color: transparent;
          filter: drop-shadow(0px 8px 15px rgba(194, 65, 12, 0.6)) drop-shadow(0px 0px 30px rgba(250, 204, 21, 0.5));
          letter-spacing: -2px;
          line-height: 1.1;
          animation: textPulse 2.5s infinite alternate;
        }

        .party-bubble-grid { display: flex; flex-wrap: wrap; justify-content: center; gap: 30px; margin-top: 20px; max-width: 1100px; margin-left: auto; margin-right: auto; }
        .party-bubble { display: flex; flex-direction: column; align-items: center; animation: floatBubble 3s ease-in-out infinite alternate; position: relative; }
        .party-bubble img { width: 95px; height: 95px; border-radius: 50%; border: 5px solid #fff; box-shadow: 0 12px 25px rgba(194, 65, 12, 0.4); object-fit: cover; background: #fff; }
        .party-bubble .name-tag { background: #fff; color: #c2410c; padding: 5px 18px; border-radius: 20px; font-size: 1.05rem; font-weight: 800; margin-top: -15px; z-index: 2; box-shadow: 0 5px 15px rgba(194, 65, 12, 0.2); white-space: nowrap; }
        .party-bubble.convidado img { border-color: #fef08a; }
        .party-bubble.convidado .name-tag { background: #fef08a; color: #854d0e; }
        .party-bubble.convidado .info-tag { position: absolute; top: -10px; right: -15px; background: #ef4444; color: white; font-size: 0.75rem; padding: 4px 10px; border-radius: 12px; font-weight: 900; transform: rotate(15deg); box-shadow: 0 4px 10px rgba(0,0,0,0.2); }
        .festive-bg { position: absolute; top: 0; left: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: -1; background-image: radial-gradient(circle at 10% 20%, rgba(255,255,255,0.4) 4px, transparent 5px), radial-gradient(circle at 80% 40%, rgba(255,255,255,0.3) 6px, transparent 7px), radial-gradient(circle at 30% 70%, rgba(255,255,255,0.4) 3px, transparent 4px), radial-gradient(circle at 90% 80%, rgba(255,255,255,0.3) 5px, transparent 6px), radial-gradient(circle at 50% 10%, rgba(255,255,255,0.2) 8px, transparent 9px); background-size: 150px 150px; animation: driftBg 15s linear infinite; }

        @keyframes floatBubble { 0% { transform: translateY(0px); } 100% { transform: translateY(-20px); } }
        @keyframes driftBg { 0% { background-position: 0 0; } 100% { background-position: 150px -150px; } }
        @keyframes partyBounce { 0% { transform: scale(1) translateY(0); } 100% { transform: scale(1.1) translateY(-10px); } }
        @keyframes pulseDate { 0% { transform: scale(1); box-shadow: 0 4px 15px rgba(234, 88, 12, 0.4); } 50% { transform: scale(1.05); box-shadow: 0 4px 25px rgba(234, 88, 12, 0.8); } 100% { transform: scale(1); box-shadow: 0 4px 15px rgba(234, 88, 12, 0.4); } }
        @keyframes textPulse { 0% { transform: scale(1); filter: drop-shadow(0px 8px 15px rgba(194, 65, 12, 0.6)) drop-shadow(0px 0px 20px rgba(250, 204, 21, 0.5)); } 100% { transform: scale(1.05); filter: drop-shadow(0px 15px 25px rgba(194, 65, 12, 0.8)) drop-shadow(0px 0px 40px rgba(250, 204, 21, 0.9)); } }
      </style>
      <div class="festive-bg"></div>
      <div class="party-bubble-grid"></div>
    `;

    const bubbleGrid = grid.querySelector('.party-bubble-grid');
    if (evento.participantes && evento.participantes.length > 0) {
      evento.participantes.forEach((p, index) => {
        bubbleGrid.appendChild(createEventParticipantNode(p, index, true));
      });
    }
  } else {
    const dateDiv = document.getElementById('event-overlay-date');
    dateDiv.className = 'event-date-tag';
    dateDiv.style.cssText = '';
    dateDiv.innerText = dateText || 'Em breve';

    document.getElementById('event-overlay-title').textContent = title;

    const detailsElement = document.getElementById('event-overlay-details');
    detailsElement.textContent = '';
    if (evento.status) {
      const status = document.createElement('span');
      status.style.color = '#34d399';
      const statusIcon = document.createElement('i');
      statusIcon.className = 'fa-solid fa-clock';
      statusIcon.setAttribute('aria-hidden', 'true');
      status.append(statusIcon, document.createTextNode(` ${evento.status}`));
      detailsElement.append(status, document.createTextNode(' - '));
    }
    String(evento.detalhes || '').split('|').map(detail => detail.trim()).filter(Boolean).forEach(detail => {
      const detailSpan = document.createElement('span');
      detailSpan.textContent = detail;
      detailsElement.appendChild(detailSpan);
    });

    const obsDiv = document.getElementById('event-overlay-obs');
    obsDiv.className = 'event-overlay-obs';
    obsDiv.style.cssText = '';
    obsDiv.textContent = evento.obs || '';

    const iconDiv = document.querySelector('.event-icon');
    if (iconDiv) { iconDiv.innerHTML = '<i class="fa-solid fa-champagne-glasses"></i>'; iconDiv.style.marginBottom=''; }
    document.getElementById('event-overlay-title').classList.add('event-title-glow');

    overlay.style.background = ''; overlay.style.justifyContent = ''; content.style.background = ''; content.style.boxShadow = ''; content.style.border = '';
    grid.style.display = 'flex';
    grid.innerHTML = '';

    if (evento.participantes && evento.participantes.length > 0) {
      evento.participantes.forEach((p, index) => {
        grid.appendChild(createEventParticipantNode(p, index, false));
      });
    }
  }

  if (!overlay.open) overlay.showModal();
  overlay.classList.add('active');
  clearTimeout(eventHideTimer);
  eventHideTimer = setTimeout(() => overlay.close(), EVENT_DURATION_MS);
}


// --- CONTROLES DE EVENTOS ---
function initEventControls() {
  const menu = document.getElementById('ticker-events');
  const trigger = document.getElementById('pause-events-btn');
  const toggle = document.getElementById('toggle-event-notices');
  const overlay = document.getElementById('event-overlay');
  const pauseCurrent = document.getElementById('pause-current-event');

  function updateNoticeControls() {
    trigger.classList.toggle('notices-paused', eventNoticesPaused);
    trigger.title = eventNoticesPaused ? 'Eventos · avisos pausados' : 'Eventos';
    trigger.setAttribute('aria-label', trigger.title);
    toggle.textContent = eventNoticesPaused ? 'Retomar avisos' : 'Pausar avisos';
    pauseCurrent.hidden = eventNoticesPaused;
  }

  function toggleNotices() {
    eventNoticesPaused = !eventNoticesPaused;
    updateNoticeControls();
    if (eventNoticesPaused && overlay.open) overlay.close();
  }

  toggle.addEventListener('click', toggleNotices);
  pauseCurrent.addEventListener('click', toggleNotices);
  document.getElementById('show-current-event').addEventListener('click', () => {
    if (!currentScheduleEvent) return;
    menu.hidePopover();
    lastEventShowTime = Date.now();
    showEventOverlay(currentScheduleEvent);
  });
  overlay.addEventListener('close', () => {
    if (overlay.open) return;
    clearTimeout(eventHideTimer);
    overlay.classList.remove('active');
  });
  updateNoticeControls();
}
