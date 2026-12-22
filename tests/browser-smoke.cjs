// Diagnóstico de integração do painel usando Chrome em modo headless.
// Uso: node tests/browser-smoke.cjs http://127.0.0.1:3001/ [largura] [altura]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const chromePath = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const target = process.argv[2] || 'http://127.0.0.1:3001/';
const width = Number(process.argv[3]) || 1920;
const height = Number(process.argv[4]) || 1080;
const outputDirectory = path.resolve(process.env.INFOBOARD_SMOKE_OUTPUT_DIR || path.join(__dirname, '..', 'artifacts', 'browser-smoke'));
fs.mkdirSync(outputDirectory, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'infoboard-chrome-'));
const browser = spawn(chromePath, [
  '--headless=new', '--no-first-run', '--disable-extensions', '--disable-gpu',
  '--no-default-browser-check', `--user-data-dir=${profile}`,
  '--remote-debugging-port=0', `--window-size=${width},${height}`, 'about:blank'
], { stdio: 'ignore' });

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  let tab;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const portFile = path.join(profile, 'DevToolsActivePort');
      if (!fs.existsSync(portFile)) { await wait(300); continue; }
      const port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
      if (!Number.isInteger(port) || port <= 0) throw new Error('Porta CDP inválida');
      const response = await fetch(`http://127.0.0.1:${port}/json`);
      const pages = await response.json();
      tab = pages.find(page => page.type === 'page');
      if (tab) break;
    } catch {}
    await wait(300);
  }
  if (!tab) throw new Error('Chrome DevTools não iniciou');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  const errors = [];
  let serial = 0;
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { method, resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const e = msg.params.exceptionDetails;
      errors.push(`${e.text}: ${e.exception?.description || ''}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map(arg => arg.value || arg.description || '').join(' '));
    }
  });
  await ready;
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { method, resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Page.navigate', { url: target });
  await wait(10000);
  const result = await call('Runtime.evaluate', {
    expression: `(() => ({
      status: ['npx','prix','pbx'].map(s => document.getElementById('status-text-' + s)?.textContent),
      voice: document.getElementById('voice-summary-count')?.textContent,
      chat: document.getElementById('chat-summary-count')?.textContent,
      kanban: document.getElementById('chat-kanban-board')?.innerText.slice(0,75),
      ticker: document.getElementById('ticker-text')?.textContent.slice(0,180),
      tutorial: !!document.querySelector('.introjs-overlay'),
      eventActive: !!document.querySelector('#event-overlay.active'),
      scrollWidth: document.documentElement.scrollWidth,
      width: window.innerWidth,
      height: window.innerHeight
    }))()`, returnByValue: true
  });
  // Renderiza estados NPX em memoria, sem chamadas de escrita para o provedor.
  const operationalCardCheck = await call('Runtime.evaluate', {
    expression: `(async () => {
      const data = await (await fetch('/api/data')).json();
      const sample = JSON.parse(JSON.stringify(data));
      sample.status.npx = { authenticated: true, error: null };
      sample.status.pbx = { authenticated: true, error: null };
      // O cenário verifica alertas NPX/PBX sem falhas independentes do chat.
      sample.status.prix = { authenticated: true, error: null };
      const [queue, dept] = Object.entries(sample.departments || {})[0] || [];
      if (!dept || !window.InfoBoardAgentState) return { ok: false, reason: 'Falta setor/classificador' };
      const agent = { name: 'QA MONITOR 2002', code: '4422002', ramal: '2002', status: 1, paused: 0,
        npxQueue: queue, pbxStatus: 'Offline', npxQueuePresent: true, npxSipRegistered: null,
        npxRequireSipConfirmation: true, pbxMonitorConfirmed: true,
        npxOperational: { source: 'npx-queue-monitor',
          agentCode: '4422002', queue, status: 0, observedAt: new Date().toISOString() } };
      dept.agents = [agent];
      const show = () => {
        const category = InfoBoardAgentState.getAgentCategory(agent);
        dept.agents_online = category === 'offline' ? 0 : 1;
        dept.agents_free = category === 'free' ? 1 : 0;
        dept.agents_busy = category === 'busy' ? 1 : 0;
        dept.agents_paused = category === 'paused' ? 1 : 0;
        updateUI(sample);
        const card = [...document.querySelectorAll('.analyst-card')].find(c => c.textContent.includes('QA MONITOR 2002'));
        const name = card?.querySelector('.analyst-name');
        return { css: card?.className || '', badge: card?.querySelector('.status-text-badge')?.textContent || '',
          cursor: card ? getComputedStyle(card).cursor : null,
          background: card ? getComputedStyle(card).backgroundColor : '',
          title: card?.title || '',
          badgeTitle: card?.querySelector('.status-text-badge')?.title || '',
          pbxSeal: card?.querySelector('.analyst-ramal-source-pbx')?.textContent || '',
          nameWeight: name ? getComputedStyle(name).fontWeight : '',
          nameColor: name ? getComputedStyle(name).color : '', category };
      };
      try {
        const offline = show();
        agent.pbxStatus = 'Free';
        agent.pbxExtension = '852002';
        const pbxFreeColor = show();
        const pbxRamal = document.querySelector('[data-agent-ramal="852002"] .analyst-ramal-center');
        if (pbxRamal?.textContent.trim() !== 'PBX 852002' || pbxRamal.title !== 'Ramal PBX 852002' ||
            pbxFreeColor.background !== 'rgb(23, 76, 44)' || pbxFreeColor.nameColor !== 'rgb(255, 255, 255)' ||
            pbxFreeColor.pbxSeal !== 'PBX') {
          return { ok: false, reason: 'PBX disponível deve exibir verde-floresta, texto branco e selo do ramal', pbxFreeColor };
        }
        agent.pbxStatus = 'Busy';
        const pbxBusyColor = show();
        if (pbxBusyColor.background !== 'rgb(141, 27, 36)' || pbxBusyColor.nameColor !== 'rgb(255, 255, 255)' ||
            pbxBusyColor.pbxSeal !== 'PBX') {
          return { ok: false, reason: 'Ligação PBX deve exibir vermelho-rubi, texto branco e selo do ramal', pbxBusyColor };
        }
        agent.pbxNumber = '5585900000000';
        agent.pbxDurationStr = '18:26';
        agent.pbxDirection = 1;
        show();
        const callCard = document.querySelector('[data-agent-ramal="852002"]');
        const callBadge = () => callCard.querySelector('.status-text-badge');
        const callArrow = () => callBadge().querySelector('.dir-badge');
        const directionIn = getComputedStyle(callBadge()).backgroundColor === 'rgb(214, 248, 230)' &&
          getComputedStyle(callArrow()).backgroundColor === 'rgb(7, 94, 70)' &&
          getComputedStyle(callArrow(), '::before').transform === 'matrix(-1, 0, 0, -1, 0, 0)';
        agent.pbxDirection = 0;
        show();
        const directionOut = getComputedStyle(callBadge()).backgroundColor === 'rgb(219, 234, 255)' &&
          getComputedStyle(callArrow()).backgroundColor === 'rgb(25, 70, 142)' &&
          getComputedStyle(callArrow()).placeItems === 'center' &&
          getComputedStyle(callArrow(), '::before').transform === 'none';
        const track = callBadge().querySelector('.badge-scroll-track');
        const timer = callBadge().querySelector('.badge-time');
        const makeNarrow = (card, text) => {
          for (const width of [295, 270, 320, 245, 345, 370, 390]) {
            card.style.inlineSize = width + 'px';
            const visible = text.parentElement.clientWidth;
            if (visible >= 16 && visible < text.offsetWidth - 1) return;
          }
        };
        makeNarrow(callCard, track);
        const narrowWidths = [track.parentElement.clientWidth, track.offsetWidth];
        updateVoiceLabelMotion(track.parentElement);
        const animation = track.getAnimations()[0];
        if (animation) animation.currentTime = 0;
        const timerStart = timer.getBoundingClientRect().left;
        if (animation) animation.currentTime = animation.effect.getTiming().duration * 0.15;
        const timerMoves = timer.getBoundingClientRect().left < timerStart - 1;
        const frames = animation?.effect.getKeyframes();
        const scrollsLeftOnly = frames?.length === 2 &&
          parseFloat(frames[0].transform.slice(11)) > 0 &&
          parseFloat(frames[1].transform.slice(11)) < 0 &&
          animation.effect.getTiming().easing === 'linear';
        agent.pbxDurationStr = '18:31';
        show();
        const movesWholePill = !!animation && timerMoves && track.contains(callArrow()) &&
          track.contains(timer) && callBadge().querySelector('.badge-scroll-track') === track &&
          track.getAnimations()[0] === animation && timer.textContent === '18:31' &&
          timer.getAnimations().length === 0;
        callCard.style.inlineSize = '700px';
        updateVoiceLabelMotion(track.parentElement);
        const stopsWhenItFits = track.getAnimations().length === 0;
        callCard.style.removeProperty('inline-size');
        agent.pbxDurationStr = '01:02:00';
        show();
        const keepsLongCallAlert = callBadge().classList.contains('alert') &&
          getComputedStyle(callBadge()).backgroundColor === 'rgb(239, 68, 68)';
        if (!(directionIn && directionOut && movesWholePill && scrollsLeftOnly && stopsWhenItFits && keepsLongCallAlert)) {
          return { ok: false, reason: 'Direção ou rolagem da pílula de ligação', directionIn, directionOut,
            movesWholePill, scrollsLeftOnly, stopsWhenItFits, keepsLongCallAlert, narrowWidths, animationStarted: !!animation,
            sameTrack: animation?.effect.target === track, timer: timer.textContent };
        }
        delete agent.pbxDurationStr;
        delete agent.pbxNumber;
        delete agent.pbxDirection;
        agent.pbxStatus = 'Free';
        agent.npxOperational.status = 2;
        agent.dst = '85900000000';
        agent.time = '00:03:20';
        const npxWithPbxFree = show();
        const activeNpxRamal = document.querySelector('[data-agent-ramal="2002"] .analyst-ramal-center');
        if (!npxWithPbxFree.css.includes('status-2') || npxWithPbxFree.category !== 'busy' ||
            !npxWithPbxFree.badge.includes('85900000000') || !npxWithPbxFree.badge.includes('00:03:20') ||
            activeNpxRamal?.textContent.trim() !== 'NPX 2002') {
          return { ok: false, reason: 'PBX livre deve mostrar ligação NPX confirmada e ramal NPX', npxWithPbxFree };
        }
        delete agent.dst;
        const busyWithoutNumber = show();
        if (!busyWithoutNumber.css.includes('status-2') || !busyWithoutNumber.badge.includes('Ocupado na NPX')) {
          return { ok: false, reason: 'PBX livre deve mostrar monitor NPX ocupado sem inventar numero', busyWithoutNumber };
        }
        agent.npxOperational.status = 1;
        const afterNpxCall = show();
        if (!afterNpxCall.css.includes('status-pbx-free') || afterNpxCall.pbxSeal !== 'PBX') {
          return { ok: false, reason: 'PBX deve voltar ao verde ao encerrar ligação NPX', afterNpxCall };
        }
        delete agent.time;
        agent.pbxStatus = 'Offline';
        agent.npxOperational.status = 1; const free = show();
        const npxRamal = document.querySelector('[data-agent-ramal="2002"] .analyst-ramal-center');
        if (npxRamal?.textContent.trim() !== 'NPX 2002' || npxRamal.title !== 'Ramal NPX 2002') {
          return { ok: false, reason: 'O card deve voltar ao ramal NPX quando o PBX desconecta' };
        }
        agent.npxOperational.status = 2; const busy = show();
        const peer = { ...agent, name: 'Analista interno', code: '4422018', ramal: '2018',
          src: '2002', npxOperational: { ...agent.npxOperational, agentCode: '4422018' } };
        agent.dst = peer.code;
        dept.agents.push(peer);
        show();
        const outbound = document.querySelector('[data-agent-ramal="2002"] .internal-call-arrow.outbound');
        const inbound = document.querySelector('[data-agent-ramal="2018"] .internal-call-arrow.inbound');
        if (outbound?.textContent !== '→' || inbound?.textContent !== '←' ||
            !outbound.parentElement.textContent.includes(peer.name) ||
            !inbound.parentElement.textContent.includes(agent.name)) {
          return { ok: false, reason: 'Ligação interna sem os nomes e setas de direção' };
        }
        peer.src = '';
        agent.dst = '2018';
        const reference = show();
        if (!/^Ramal\\s+→\\s+2018$/.test(reference.badge)) {
          return { ok: false, reason: 'Destino NPX unilateral deve mostrar a seta e o ramal', reference };
        }
        dept.agents.pop();
        delete agent.dst;
        agent.npxOperational.status = 5; const ringing = show();
        agent.pause_name = 'Procedimento de testes da equipe';
        agent.npxOperational.status = -1; const paused = show();
        const pauseCard = document.querySelector('[data-agent-ramal="2002"]');
        const pauseTrack = pauseCard.querySelector('.pause-status-pill .badge-scroll-track');
        makeNarrow(pauseCard, pauseTrack);
        updateVoiceLabelMotion(pauseTrack.parentElement);
        const pauseScrolls = pauseTrack.getAnimations().length === 1 &&
          pauseTrack.contains(pauseCard.querySelector('.badge-time')) &&
          pauseTrack.contains(pauseCard.querySelector('.pause-pill-icon'));
        pauseCard.style.removeProperty('inline-size');
        if (!pauseScrolls) return { ok: false, reason: 'Ícone, nome e tempo da pausa devem rolar juntos quando cortados' };
        agent.pbxStatus = 'Free';
        const pausedOnPbx = show();
        agent.pbxStatus = 'Busy';
        const callDuringPause = show();
        agent.pbxStatus = 'Free';
        const pausedAfterCall = show();
        agent.pbxStatus = 'Offline';
        const pausedAfterPbx = show();
        if (paused.css.includes('paused-with-pbx') || !pausedOnPbx.css.includes('paused-with-pbx') ||
            pausedOnPbx.background !== 'rgb(23, 62, 115)' || pausedOnPbx.nameColor !== 'rgb(255, 255, 255)' ||
            pausedOnPbx.badge !== paused.badge ||
            pausedOnPbx.background === paused.background || pausedAfterPbx.background !== paused.background ||
            pausedAfterPbx.css.includes('paused-with-pbx') || pausedOnPbx.pbxSeal !== 'PBX' ||
            callDuringPause.background !== pbxBusyColor.background || callDuringPause.pbxSeal !== 'PBX' ||
            !callDuringPause.badgeTitle.includes('no PBX durante a Pausa') ||
            pausedAfterCall.background !== pausedOnPbx.background) {
          return { ok: false, reason: 'A cor do PBX deve acompanhar a ligação e o retorno à pausa', paused, pausedOnPbx, callDuringPause, pausedAfterCall, pausedAfterPbx };
        }
        const wasTvMode = document.body.classList.contains('fullscreen-mode');
        document.body.classList.add('fullscreen-mode');
        agent.pbxStatus = 'Free';
        const tvPaused = show();
        agent.pbxStatus = 'Busy';
        const tvBusy = show();
        agent.pbxStatus = 'Free';
        agent.npxOperational.status = 1;
        const tvFree = show();
        document.body.classList.toggle('fullscreen-mode', wasTvMode);
        agent.pbxStatus = 'Offline';
        if (tvFree.background !== pbxFreeColor.background ||
            tvBusy.background !== pbxBusyColor.background ||
            tvPaused.background !== pausedOnPbx.background) {
          return { ok: false, reason: 'A paleta PBX deve ser a mesma nos modos Usuário e TV', tvFree, tvBusy, tvPaused };
        }
        agent.npxOperational.status = 0; const offlineAgain = show();
        sample.status.pbx.authenticated = false; const pbxUnknown = show();
        const pbxAlertText = document.getElementById('npx-alert-message')?.textContent || '';
        const pbxAlertCorrect = pbxAlertText.includes('NOSSATEL PBX') &&
          pbxAlertText.includes('API do PBX') && !pbxAlertText.includes('API do NPX');
        sample.status.pbx.error = 'Falha de integração (ERR_TLS_CERT_ALTNAME_INVALID)';
        show();
        const pbxTlsAlertText = document.getElementById('npx-alert-message')?.textContent || '';
        const pbxTlsAlertCorrect = pbxTlsAlertText.includes('NOSSATEL PBX') &&
          pbxTlsAlertText.includes('CERTIFICADO TLS INCOMPATÍVEL') &&
          pbxTlsAlertText.includes('API do PBX') &&
          !pbxTlsAlertText.includes('CONEXÃO OSCILOU');
        sample.status.pbx.error = null;
        sample.status.pbx.authenticated = true;
        sample.status.npx = { authenticated: false, error: 'Falha de integração (ECONNABORTED)' };
        agent.npxQueuePresent = false;
        const npxUnknown = show();
        const alertBanner = document.getElementById('npx-alert-banner');
        const npxErrorBannerVisible = !!alertBanner &&
          !alertBanner.classList.contains('hidden') && getComputedStyle(alertBanner).display !== 'none';
        // Falha global aparece no banner, e coleta parcial não desliga o estado operacional.
        sample.status.npx = { authenticated: true, error: null, warning: 'Coleta parcial NPX: 6 consultas auxiliares indisponiveis' };
        agent.npxQueuePresent = true;
        agent.npxOperational.status = 1;
        agent.npxOperational.observedAt = new Date().toISOString();
        const previousQueue = dept.queue;
        const previousWait = dept.wait_time_sec;
        dept.queue = null;
        dept.wait_time_sec = null;
        const partial = show();
        const partialWarningText = document.getElementById('npx-alert-message')?.textContent || '';
        const partialWarningVisible = partialWarningText.includes('COLETA PARCIAL') &&
          partialWarningText.includes('INFOBRASIL NPX') &&
          document.getElementById('status-text-npx')?.textContent === 'NPX PARCIAL';
        const prefix = ({ InfoBrasil_Comercial: 'comercial', Infobrasil_finan: 'finan',
          InfoBrasil_SPED_Fiscal: 'sped', InfoBrasil_Suporte: 'suporte', InfoBrasil_Ponto: 'ponto' })[queue];
        const partialMetricsUnknown = document.getElementById(prefix + '-queue')?.textContent === '—' &&
          document.getElementById(prefix + '-wait')?.textContent === '—';
        dept.queue = previousQueue;
        dept.wait_time_sec = previousWait;
        sample.status.npx = { authenticated: true, error: null };
        agent.npxQueuePresent = true;
        agent.npxOperational.status = 1;
        agent.npxOperational.observedAt = new Date(Date.now() - 31000).toISOString();
        const stale = show();
        const recoveredBannerHidden = !!alertBanner &&
          alertBanner.classList.contains('hidden') && getComputedStyle(alertBanner).display === 'none';
        agent.pbxStatus = 'Free'; const pbx = show();
        // Mesmo estado monitorado deve produzir o mesmo card nos cinco setores.
        // As alterações são somente em memória no Chromium descartável de QA.
        const departments = Object.entries(sample.departments || {});
        const snapshots = [];
        sample.status.pbx = { authenticated: true, error: null };
        const expectedClasses = [
          'status-offline', 'status-1', 'status-2', 'status-npx-unverified', 'status-5'
        ];
        for (const statusCode of [0, 1, 2, 5, -1]) {
          const names = [];
          for (const [departmentKey, department] of departments) {
            const name = 'QA UNIFORME ' + departmentKey;
            names.push({ departmentKey, name });
            department.agents = [{ ...agent, name, pbxStatus: 'Offline',
              pbxMonitorConfirmed: true, npxQueue: departmentKey, status: statusCode,
              paused: 0, npxOperational: { source: 'npx-queue-monitor',
                agentCode: '4422002', queue: departmentKey, status: statusCode,
                observedAt: new Date().toISOString() } }];
          }
          updateUI(sample);
          snapshots.push(names.map(({ departmentKey, name }) => {
            const card = [...document.querySelectorAll('.analyst-card')]
              .find(element => element.dataset.agentQueue === departmentKey && element.textContent.includes(name));
            return { departmentKey, css: card?.className || '',
              badge: card?.querySelector('.status-text-badge')?.textContent || '',
              cursor: card ? getComputedStyle(card).cursor : null };
          }));
        }
        const uniformCards = departments.length === 5 && snapshots.every((group, idx) =>
          group.length === 5 && group.every(row => row.css &&
            row.css === group[0].css && row.badge === group[0].badge &&
            row.cursor === 'default' &&
            row.css.includes(expectedClasses[idx]) &&
            (idx !== 0 || row.badge === 'Sem conexão NPX/PBX')));
        const sampleCard = [...document.querySelectorAll('.analyst-card')]
          .find(card => card.textContent.includes('QA UNIFORME'));
        sampleCard?.click();
        const cardClickIgnored = !!sampleCard && !sampleCard.classList.contains('active');
        const metricButton = sampleCard?.querySelector('.details-btn');
        const drawer = document.getElementById(metricButton?.getAttribute('aria-controls'));
        metricButton?.focus();
        metricButton?.click();
        const metricsIconOpens = metricButton?.tagName === 'BUTTON' && !!sampleCard?.classList.contains('active') &&
          metricButton.getAttribute('aria-expanded') === 'true' && !drawer?.hidden;
        updateUI(sample);
        const stableCard = document.activeElement === metricButton &&
          sampleCard?.querySelector('.details-btn') === metricButton;
        metricButton?.click();
        const metricsIconCloses = !!sampleCard && !sampleCard.classList.contains('active') &&
          metricButton.getAttribute('aria-expanded') === 'false' && drawer?.hidden && stableCard;
        const support = sample.departments.InfoBrasil_Suporte;
        const queueBar = document.getElementById('suporte-queue-bar');
        const checkQueueStyle = (count, waiting, warning, critical) => {
          support.queue = count;
          updateUI(sample);
          return document.getElementById('suporte-queue').textContent === String(count) &&
            queueBar.classList.contains('queue-has-waiting') === waiting &&
            queueBar.classList.contains('queue-alert-warning') === warning &&
            queueBar.classList.contains('queue-alert-critical') === critical;
        };
        const queueStyles = checkQueueStyle(1, true, false, false) &&
          checkQueueStyle(2, true, true, false) && checkQueueStyle(4, true, false, true) &&
          checkQueueStyle(0, false, false, false);
        return { ok: offline.css.includes('status-offline') && offline.badge === 'Sem conexão NPX/PBX' &&
          free.css.includes('status-1') && free.category === 'free' &&
          busy.css.includes('status-2') && busy.badge === 'Ocupado na NPX' &&
          free.background === 'rgb(46, 125, 50)' && busy.background === 'rgb(211, 47, 47)' &&
          paused.background === 'rgb(3, 105, 161)' &&
          ringing.badge === 'Chamando' && ringing.category === 'busy' &&
          paused.css.includes('status-5') && paused.category === 'paused' &&
          offlineAgain.css.includes('status-offline') &&
          pbxUnknown.css.includes('status-npx-unverified') && pbxUnknown.badge === '' &&
          pbxUnknown.background === 'rgb(226, 232, 240)' &&
          pbxUnknown.background !== ringing.background &&
          pbxUnknown.title.includes('NPX: desconectado. PBX: consulta indisponível') &&
          pbxUnknown.nameWeight === offline.nameWeight && pbxUnknown.nameColor === offline.nameColor &&
          npxUnknown.css.includes('status-npx-unverified') && npxUnknown.badge === '' &&
          partial.css.includes('status-1') && partial.category === 'free' &&
          partialWarningVisible && partialMetricsUnknown &&
          pbxAlertCorrect && pbxTlsAlertCorrect && npxErrorBannerVisible && recoveredBannerHidden &&
          stale.badge === 'Status NPX não confirmado' && stale.category === 'offline' &&
          pbx.css.includes('status-pbx-free') && pbx.category === 'free' && uniformCards &&
          [offline, free, busy, ringing, paused, offlineAgain, pbxUnknown, npxUnknown, stale, pbx]
            .every(state => state.cursor === 'default') &&
          cardClickIgnored && metricsIconOpens && metricsIconCloses && queueStyles,
          offline, free, busy, ringing, paused, offlineAgain, pbxUnknown, npxUnknown, partial, stale, pbx,
          pbxAlertCorrect, pbxAlertText, pbxTlsAlertCorrect, pbxTlsAlertText,
          npxErrorBannerVisible, partialWarningVisible, partialMetricsUnknown, recoveredBannerHidden,
          uniformCards, cardClickIgnored, metricsIconOpens, metricsIconCloses, queueStyles,
          uniformSnapshots: snapshots };
      } finally { updateUI(data); }
    })()`, awaitPromise: true, returnByValue: true
  });
  if (operationalCardCheck.exceptionDetails || !operationalCardCheck.result?.value?.ok) {
    errors.push('Monitor NPX: ' + (operationalCardCheck.exceptionDetails?.text || JSON.stringify(operationalCardCheck.result?.value)));
  }
  // A API pode retornar horarios: null no primeiro ciclo do servidor.
  const eventGuard = await call('Runtime.evaluate', {
    expression: `(() => {
      checkEventOverlay({ horarios: null });
      checkEventOverlay({ horarios: { eventos: null } });
      checkEventOverlay({ horarios: { eventos: [null] } });
      return true;
    })()`, returnByValue: true
  });
  if (eventGuard.exceptionDetails || eventGuard.result?.value !== true) {
    errors.push(`Event overlay sem dados: ${eventGuard.exceptionDetails?.text || 'falha'}`);
  }
  await call('Runtime.evaluate', { expression: `localStorage.setItem('onboardingCompleted','true'); document.querySelector('.introjs-skipbutton')?.click()`, returnByValue: true });
  await wait(1200);
  let overlayScreenshot = null;
  if (result.result.value.eventActive) {
    const eventPic = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    overlayScreenshot = path.join(outputDirectory, `qa-event-overlay-${width}x${height}.png`);
    fs.writeFileSync(overlayScreenshot, Buffer.from(eventPic.data, 'base64'));
    // Fecha somente na sessão descartável do Chrome de QA.
    await call('Runtime.evaluate', { expression: `document.getElementById('event-overlay')?.close()` });
    await wait(550);
  }
  const pic = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const output = path.join(outputDirectory, `qa-browser-${width}x${height}.png`);
  fs.writeFileSync(output, Buffer.from(pic.data, 'base64'));

  await call('Runtime.evaluate', { expression: "document.body.classList.add('fullscreen-mode')" });
  const tvPic = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const tvScreenshot = path.join(outputDirectory, `qa-tv-${width}x${height}.png`);
  fs.writeFileSync(tvScreenshot, Buffer.from(tvPic.data, 'base64'));
  await call('Runtime.evaluate', { expression: 'checkFullscreen()' });

  // Confere o painel passivo: nenhum controle operacional e widgets preservados.
  const uiRefinementCheck = await call('Runtime.evaluate', {
    expression: `(() => {
      const removedFunctions = [
        'sendNpxAction', 'openPauseModal', 'closePauseModal', 'quickLoginQueue',
        'saveNpxAuth', 'updateLoginButton', 'closeAuthModal'
      ].filter(name => typeof window[name] === 'function');
      const removedElements = [
        '#npx-pause-modal', '#npx-auth-modal', '#npx-login-btn',
        '#pause-buttons-container', '.pause-option-btn', '[data-npx-action]'
      ].filter(selector => document.querySelector(selector));
      const passwordFields = document.querySelectorAll('input[type=password]').length;
      const beatrixLink = document.getElementById('beatrix-login-btn');
      const beatrixLinkOk = beatrixLink?.href === 'https://agente.npx.app.br/agent_users/sign_in' &&
        beatrixLink?.target === '_blank' &&
        beatrixLink?.getBoundingClientRect().width > 0;
      const sefazCards = [...document.querySelectorAll('#sefaz-radar-list .sefaz-radar-row')];
      const tickerText = document.getElementById('ticker-text')?.textContent || '';
      const bodyText = document.body.innerText;
      const metrics = {
        removedFunctions, removedElements, passwordFields, beatrixLinkOk,
        sefazCount: sefazCards.length,
        hasPulse: !!document.querySelector('.sefaz-pulse'),
        hasTmr: !!document.getElementById('chat-kpi-tmr') || /TMR:\\s*S\\/D/i.test(bodyText),
        hasCountdown: !!document.getElementById('countdown-label') || /Próxima atualização/i.test(bodyText),
        hasSefazMetadata: !!document.getElementById('sefaz-radar-time') ||
          !!document.querySelector('.radar-source-time, .sefaz-radar-footer'),
        tickerLoaded: !!tickerText && !tickerText.includes('Carregando dados da escala')
      };
      return {
        ok: removedFunctions.length === 0 && removedElements.length === 0 &&
          passwordFields === 0 && beatrixLinkOk && sefazCards.length === 4 &&
          !metrics.hasPulse && !metrics.hasTmr && !metrics.hasCountdown &&
          !metrics.hasSefazMetadata && metrics.tickerLoaded,
        metrics
      };
    })()`, returnByValue: true
  });
  if (uiRefinementCheck.exceptionDetails || !uiRefinementCheck.result?.value?.ok) {
    errors.push(`Painel passivo e widgets: ${uiRefinementCheck.exceptionDetails?.text || JSON.stringify(uiRefinementCheck.result?.value)}`);
  }
  const prixCheck = await call('Runtime.evaluate', {
    expression: `(() => {
      const chat = {
        pending: [{ id: 42, uuid: 'mock-ticket-42', client: 'Cliente na fila', time: '12:00', timeSec: 60, msg: 'Mensagem de teste', lastInteractionAt: '2026-11-02T12:00:00Z' }],
        agents: [
          { id: 1, name: 'Analista ativo', tickets: [
            { client: 'Cliente antigo', lastInteractionAt: '2026-10-30T13:00:00Z' },
            { client: 'Cliente recente', uuid: 'mock-active-ticket', lastInteractionAt: '2026-11-02T12:00:00Z' }
          ] },
          { id: 2, name: 'Analista sem tickets', tickets: [] }
        ]
      };
      lastChatData = chat;
      renderPrixChat(chat);
      const board = document.getElementById('chat-kanban-board');
      const analyst = board.querySelector('.chat-header-name');
      const summaryOnly = board.querySelectorAll('.chat-header-name').length === 1 &&
        analyst.textContent.includes('Analista ativo') && analyst.textContent.includes('2 atendimentos') &&
        !board.textContent.includes('Cliente recente') && !board.querySelector('.chat-view-mode-btn');
      analyst.focus();
      const originalTickets = chat.agents[0].tickets;
      chat.agents[0].tickets = [...originalTickets, { client: 'Atendimento novo' }];
      renderPrixChat(chat);
      const restoresAnalystFocus = document.activeElement === board.querySelector('.chat-header-name') &&
        document.activeElement !== analyst && document.activeElement.textContent.includes('3 atendimentos');
      document.activeElement.blur();
      chat.agents[0].tickets = originalTickets;
      renderPrixChat(chat);
      const queueList = () => board.querySelector('.chat-pending .chat-cards-container');
      const firstPendingVisible = () => {
        const list = queueList();
        const first = list.firstElementChild.getBoundingClientRect();
        const area = list.getBoundingClientRect();
        return first.height > 0 && first.top >= area.top && first.bottom <= area.bottom;
      };
      const showsPending = queueList().textContent.includes('Cliente na fila') && firstPendingVisible();
      const styles = selector => getComputedStyle(document.querySelector(selector));
      const queueVisualHierarchy =
        styles('.chat-pending .chat-column-header').backgroundColor === 'rgb(159, 18, 57)' &&
        styles('.chat-analyst .chat-column-header').backgroundColor === 'rgb(255, 255, 255)' &&
        styles('.chat-analyst .prix-pill-count').backgroundColor === 'rgb(232, 242, 234)' &&
        parseFloat(styles('.prix-settings-btn').width) >= 36;
      const singleVolume = board.querySelector('.prix-volume');
      const volumeStyle = singleVolume.value === 2 && singleVolume.max === 2 &&
        styles('.chat-analyst').borderInlineStartWidth === '3px' &&
        styles('.prix-volume').height === '3px' && !board.querySelector('.chat-pending .prix-volume');
      const originalPending = chat.pending;
      chat.pending = Array.from({ length: 15 }, (_, index) => ({ client: 'Fila ' + index }));
      renderPrixChat(chat);
      const pendingScrollable = () => {
        const list = queueList();
        list.scrollTop = list.scrollHeight;
        const canScroll = list.scrollTop > 0;
        list.scrollTop = 0;
        return canScroll && firstPendingVisible();
      };
      const pendingNormal = pendingScrollable();
      const wasFullScreen = document.body.classList.contains('fullscreen-mode');
      document.body.classList.add('fullscreen-mode');
      const pendingFullscreen = pendingScrollable();
      document.body.classList.toggle('fullscreen-mode', wasFullScreen);
      chat.pending = originalPending;
      renderPrixChat(chat);
      document.body.classList.remove('fullscreen-mode');
      const desktopPreview = queueList().innerText.includes('Mensagem de teste');
      const pendingDialog = document.getElementById('prix-pending-details');
      const pendingLink = document.getElementById('prix-pending-link');
      const opensPendingDetails = () => {
        queueList().querySelector('.chat-pending-open').click();
        const opened = pendingDialog.open && pendingDialog.querySelector('h2').textContent === 'Cliente na fila' &&
          pendingDialog.querySelector('#prix-pending-preview').textContent === 'Mensagem de teste' &&
          pendingLink.href === 'https://app.prixchat.com.br/tickets/mock-ticket-42';
        pendingDialog.close();
        return opened;
      };
      const pendingDetailsDesktop = opensPendingDetails();
      document.body.classList.add('fullscreen-mode');
      const pendingInTv = queueList().innerText;
      const visibleTvPreview = pendingInTv.includes('Mensagem de teste') &&
        pendingInTv.includes('Cliente na fila') && pendingInTv.includes('12:00');
      const pendingDetailsTv = opensPendingDetails();
      const footerConnectionColors = ['npx', 'prix', 'pbx'].every(service => {
        const badge = document.getElementById('connection-status-' + service + '-ticker');
        const original = badge.className;
        badge.style.transition = 'none';
        badge.className = 'status-indicator connected ticker-status-pill';
        const onlineColor = getComputedStyle(badge).backgroundColor;
        badge.className = 'status-indicator offline ticker-status-pill';
        const offlineColor = getComputedStyle(badge).backgroundColor;
        badge.className = original;
        badge.style.transition = '';
        return onlineColor === 'rgb(21, 128, 61)' && offlineColor !== onlineColor;
      });
      document.body.classList.toggle('fullscreen-mode', wasFullScreen);
      const writtenLink = document.querySelector('.prix-open-link');
      const prixLink = writtenLink?.href === 'https://app.prixchat.com.br/' && writtenLink.target === '_blank';
      board.querySelector('.chat-header-name').click();
      const dialog = document.getElementById('prix-details');
      const clients = [...dialog.querySelectorAll('.chat-kanban-client')].map(el => el.textContent);
      const detailsOrdered = dialog.open && clients.join('|') === 'Cliente recente|Cliente antigo';
      const activeLinks = dialog.querySelectorAll('.prix-conversation-link');
      const analystConversationLink = activeLinks.length === 1 &&
        activeLinks[0].closest('li').querySelector('.chat-kanban-client').textContent === 'Cliente recente' &&
        activeLinks[0].href === 'https://app.prixchat.com.br/tickets/mock-active-ticket' &&
        activeLinks[0].target === '_blank' && activeLinks[0].getBoundingClientRect().height > 0;
      document.body.classList.add('fullscreen-mode');
      const analystConversationLinkTv = activeLinks[0]?.getBoundingClientRect().height > 0;
      document.body.classList.toggle('fullscreen-mode', wasFullScreen);
      const dialogBounds = dialog.getBoundingClientRect();
      const detailsCentered = Math.abs(dialogBounds.left * 2 + dialogBounds.width - innerWidth) <= 2 &&
        Math.abs(dialogBounds.top * 2 + dialogBounds.height - innerHeight) <= 2;
      const detailsHeaderStyled = getComputedStyle(dialog.querySelector('.prix-details-header')).backgroundColor === 'rgb(232, 242, 234)';
      dialog.close();
      chat.pending = [];
      renderPrixChat(chat);
      const hidesEmptyQueue = !board.querySelector('.chat-pending');
      const carousel = document.getElementById('carousel-toggle-btn');
      const buildAgents = count => Array.from({ length: count }, (_, id) => ({
        id, name: 'Analista ' + id, tickets: [{ client: 'Cliente' }]
      }));
      const previousGroups = chatSlotGroups;
      chatSlotGroups = { 0: [], 1: [], 2: ['Analista 4'] };
      freeChatPlacements.clear();
      chat.agents = buildAgents(5);
      chat.pending = originalPending;
      renderPrixChat(chat);
      const leftSlot = () => board.querySelector('.chat-slot-zone[data-slot-index="0"]');
      const displaysPendingOnLeft = leftSlot().querySelector('.chat-pending') && !leftSlot().querySelector('.chat-analyst');
      chat.pending = [];
      renderPrixChat(chat);
      const fillsReleasedColumn = !!(displaysPendingOnLeft && leftSlot().querySelector('.chat-analyst') &&
        board.querySelector('.chat-slot-zone[data-slot-index="2"] [data-chat-card="Analista 4"]') &&
        !board.querySelector('.chat-pending'));
      chatSlotGroups = previousGroups;
      freeChatPlacements.clear();
      chat.agents = buildAgents(5);
      renderPrixChat(chat);
      const allFit = board.querySelectorAll('.chat-analyst').length === 5 && carousel.hidden &&
        [...board.querySelectorAll('.chat-slot-zone')].some(slot => slot.children.length > 1);
      chat.agents = buildAgents(60);
      chat.agents[0].tickets = Array.from({ length: 4 }, () => ({ client: 'Cliente' }));
      renderPrixChat(chat);
      const pageOne = [...board.querySelectorAll('.chat-header-name')].map(button => button.dataset.analyst);
      chatCarouselIndex = 1;
      renderPrixChat(chat);
      const pageTwo = [...board.querySelectorAll('.chat-header-name')].map(button => button.dataset.analyst);
      const rotatesOverflow = !carousel.hidden && pageOne.length > 0 && pageTwo.length > 0 &&
        pageOne.every(id => !pageTwo.includes(id));
      const visibleVolumes = [...board.querySelectorAll('.prix-volume')];
      const volumeUsesAllAnalysts = visibleVolumes.length > 0 &&
        visibleVolumes.every(bar => bar.value === 1 && bar.max === 4);
      chat.agents = buildAgents(3);
      renderPrixChat(chat);
      const analystCard = id => board.querySelector('[data-analyst="' + id + '"]').closest('.chat-analyst');
      const slotOf = id => analystCard(id).closest('.chat-slot-zone').dataset.slotIndex;
      const zoneOf = target => target.closest('.chat-slot-zone');
      const dragTo = (card, target, fraction = 0.75) => {
        const dataTransfer = new DataTransfer();
        const bounds = target.getBoundingClientRect();
        const clientY = Math.floor(bounds.top + bounds.height * fraction);
        for (const [element, type] of [[card, 'dragstart'], [target, 'dragover'], [target, 'drop'], [card, 'dragend']]) {
          element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientY }));
        }
      };
      dragTo(analystCard(0), board.querySelector('.chat-slot-zone[data-slot-index="2"]'));
      const movedByDragging = slotOf(0) === '2' && !dialog.open;
      const groupSlot = slotOf(1);
      dragTo(analystCard(0), analystCard(1));
      const groupedByDragging = slotOf(0) === groupSlot && slotOf(1) === groupSlot &&
        analystCard(1).classList.contains('pinned-active') && !dialog.open;
      dragTo(analystCard(0), analystCard(1), 0.25);
      const reorderedInColumn = analystCard(0).nextElementSibling === analystCard(1);
      chat.pending = [{ client: 'Cliente na fila', timeSec: 60 }];
      renderPrixChat(chat);
      const pendingCard = () => board.querySelector('.chat-pending');
      dragTo(pendingCard().querySelector('h3'), analystCard(1));
      const pendingMoved = zoneOf(pendingCard()) === zoneOf(analystCard(1)) &&
        pendingCard().previousElementSibling === analystCard(1);
      chat.pending = [];
      renderPrixChat(chat);
      chat.pending = [{ client: 'Cliente seguinte', timeSec: 25 }];
      renderPrixChat(chat);
      const pendingPositionSaved = zoneOf(pendingCard()).dataset.slotIndex === groupSlot &&
        pendingCard().previousElementSibling === analystCard(1);
      const dragOnly = !document.querySelector('#prix-move-controls, .prix-move-trigger') && analystCard(0).draggable;

      const originalGroups = chatSlotGroups;
      const originalAgents = chat.agents;
      const measureLayout = () => [
        document.documentElement.scrollWidth, document.documentElement.scrollHeight,
        board.clientWidth, board.clientHeight, analystCard(0).offsetWidth,
        document.querySelector('.prix-secondary').getBoundingClientRect().top
      ];
      const verifyGroupedScroll = () => {
        chatSlotGroups = { 0: [], 1: ['Analista 0'], 2: [] };
        chat.agents = buildAgents(3);
        renderPrixChat(chat);
        const before = measureLayout();
        chat.agents = buildAgents(18);
        chatSlotGroups[1] = chat.agents.map(agent => agent.name);
        renderPrixChat(chat);
        const zone = zoneOf(analystCard(0));
        const after = measureLayout();
        zone.scrollTop = zone.scrollHeight;
        const scroll = [zone.scrollTop, board.scrollTop, document.scrollingElement.scrollTop];
        const scrollsInside = scroll[0] > 0 && scroll[1] === 0 && scroll[2] === 0 &&
          getComputedStyle(zone).overscrollBehaviorY === 'contain';
        return { ok: scrollsInside && before.every((value, index) => Math.abs(value - after[index]) < 1), before, after, scroll };
      };
      const groupedScrollNormal = verifyGroupedScroll();
      const fullScreenAtStart = document.body.classList.contains('fullscreen-mode');
      document.body.classList.add('fullscreen-mode');
      const groupedScrollFullscreen = verifyGroupedScroll();
      document.body.classList.toggle('fullscreen-mode', fullScreenAtStart);
      chatSlotGroups = originalGroups;
      chat.agents = originalAgents;
      renderPrixChat(chat);

      const settingsButton = document.querySelector('.prix-settings-btn');
      const settings = document.getElementById('prix-settings');
      settingsButton.click();
      const gearOpens = settings.matches(':popover-open');
      const selectOrder = value => settings.querySelector('input[value="' + value + '"]').click();
      const scanRows = () => {
        const zones = [...board.querySelectorAll('.chat-slot-zone')]
          .map(zone => [...zone.querySelectorAll('.chat-analyst')]);
        const order = [];
        for (let index = 0; index < Math.max(...zones.map(zone => zone.length)); index++) {
          for (const zone of zones) if (zone[index]) order.push(zone[index].dataset.chatCard);
        }
        return order;
      };
      const manualBefore = scanRows().join('|');
      selectOrder('alfabetica');
      const alphabeticalOrder = scanRows().join('|') === 'Analista 0|Analista 1|Analista 2' &&
        [...board.querySelectorAll('.chat-analyst')].every(card => !card.draggable);
      chat.agents[2].tickets.push({ client: 'Outro cliente' });
      selectOrder('atendimentos');
      const ticketOrder = scanRows().join('|') === 'Analista 2|Analista 0|Analista 1' &&
        JSON.parse(localStorage.getItem(CHAT_ORDER_STORAGE)).mode === 'atendimentos';
      selectOrder('livre');
      const manualRestored = scanRows().join('|') === manualBefore;
      const reorderForm = document.getElementById('prix-reorder');
      settings.dispatchEvent(new Event('change', { bubbles: true }));
      settings.dispatchEvent(new ToggleEvent('toggle', { newState: 'open' }));
      const reorderCard = reorderForm.elements.card;
      const reorderColumn = reorderForm.elements.column;
      const reorderName = 'Analista 0';
      const homeSlot = Number(board.querySelector('[data-chat-card="' + reorderName + '"]').parentElement.dataset.slotIndex);
      const targetSlot = (homeSlot + 1) % 3;
      const savedGroups = chatSlotGroups;
      reorderCard.value = reorderName;
      reorderColumn.value = targetSlot;
      reorderColumn.dispatchEvent(new Event('change', { bubbles: true }));
      reorderForm.requestSubmit();
      const reorderWithControls = !reorderForm.hidden &&
        Number(board.querySelector('[data-chat-card="' + reorderName + '"]').parentElement.dataset.slotIndex) === targetSlot &&
        document.getElementById('prix-reorder-result').textContent.includes('movido');
      chatSlotGroups = savedGroups;
      saveChatPreference(CHAT_LAYOUT_STORAGE, savedGroups);
      renderPrixChat(chat);
      settings.hidePopover();

      const fiscal = document.getElementById('sefaz-radar-list');
      const fiscalBadge = document.getElementById('sefaz-global-badge');
      const data = { lastUpdate: new Date().toISOString(),
        nfe: { status: 'OK' }, nfce: { status: 'OK' }, cte: { status: 'OK' }, mdfe: { status: 'OK' } };
      renderSefazWidget(data);
      const rows = [...fiscal.children];
      const observer = new MutationObserver(() => {});
      observer.observe(fiscal, { childList: true, subtree: true, attributes: true, characterData: true });
      observer.observe(fiscalBadge, { childList: true, subtree: true, attributes: true });
      renderSefazWidget({ ...data, lastUpdate: new Date(Date.now() + 100).toISOString() });
      const unchanged = observer.takeRecords().length === 0;
      renderSefazWidget({ ...data, nfe: { status: 'DANGER', detail: 'Indisponível' } });
      const changes = observer.takeRecords();
      observer.disconnect();
      const updatesFiscalInPlace = unchanged && changes.length > 0 &&
        rows.every((row, i) => fiscal.children[i] === row) &&
        changes.every(change => rows[0].contains(change.target) || fiscalBadge.contains(change.target)) &&
        rows[0].classList.contains('status-danger') && fiscalBadge.textContent.includes('SERVIÇO OFFLINE');
      renderSefazWidget(data);

      const footerClock = document.querySelector('.ticker-clock-widget');
      const footerButtons = ['ticker-motion-btn', 'pause-events-btn'].map(id => document.getElementById(id));
      const wasFullscreen = document.body.classList.contains('fullscreen-mode');
      document.body.classList.remove('fullscreen-mode');
      const clockHidden = getComputedStyle(footerClock).display === 'none';
      const footerButtonsVisible = footerButtons.every(button => button.getBoundingClientRect().height > 0);
      document.body.classList.add('fullscreen-mode');
      const clockVisible = getComputedStyle(footerClock).display !== 'none';
      const footerButtonsHidden = footerButtons.every(button => button.getBoundingClientRect().height === 0);
      const voicePanel = document.getElementById('voice-half');
      const voiceModes = voicePanel.querySelector('.voice-view-switch');
      const voiceControlsFullscreen = voiceModes.getBoundingClientRect().height > 0;
      const headerIds = ['voice-summary-count', 'chat-summary-count', 'installations-heading'];
      const visible = el => el.getBoundingClientRect().height > 0;
      const pendingBadge = document.getElementById('chat-summary-pending');
      const unavailableBadge = document.querySelector('.prix-unavailable');
      const prixStatusBefore = document.getElementById('connection-status-prix');
      const savedPrixState = prixStatusBefore.classList[1];
      const savedPrixLabel = document.getElementById('status-text-prix').textContent;
      setConnectionStatus('prix', 'connected', 'PRIX');
      renderPrixChat({ pending: [], agents: [] });
      const stableTvHeaders = headerIds.every(id => visible(document.getElementById(id))) &&
        !visible(document.getElementById('carousel-toggle-btn')) &&
        visible(pendingBadge) && pendingBadge.textContent === '0 aguardando';
      renderPrixChat(chat);
      const tvPending = visible(pendingBadge) && pendingBadge.textContent === '1 aguardando';
      setConnectionStatus('prix', 'offline', 'PRIX OFF');
      const offlineChatSummary = visible(unavailableBadge) &&
        !visible(pendingBadge) && !visible(document.getElementById('chat-summary-count'));
      setConnectionStatus('prix', savedPrixState, savedPrixLabel);
      document.body.classList.remove('fullscreen-mode');
      const pendingSummaryOnlyInTv = !visible(pendingBadge);
      document.body.classList.toggle('fullscreen-mode', wasFullscreen);
      const supportPane = document.getElementById('InfoBrasil_Suporte');
      const otherPane = document.getElementById('InfoBrasil_Outros_Setores');
      const voiceMode = mode => voiceModes.querySelector('[data-voice-mode="' + mode + '"]').click();
      voiceMode('support');
      const supportFocused = supportPane.offsetWidth > otherPane.offsetWidth &&
        otherPane.classList.contains('voice-compact') && !supportPane.classList.contains('voice-compact') &&
        getComputedStyle(otherPane.querySelector('.sub-sector-kpis')).display === 'none';
      voiceMode('others');
      const otherQueuesFocused = otherPane.offsetWidth > supportPane.offsetWidth &&
        supportPane.classList.contains('voice-compact') && !otherPane.classList.contains('voice-compact') &&
        getComputedStyle(document.getElementById('suporte-queue-bar')).display === 'none' &&
        JSON.parse(localStorage.getItem('voice_view')).mode === 'others';
      voiceMode('balanced');
      const voiceBalanceRestored = Math.abs(supportPane.offsetWidth - otherPane.offsetWidth) <= 1 &&
        getComputedStyle(document.getElementById('suporte-queue-bar')).display !== 'none';
      const top = document.querySelector('.prix-overview').getBoundingClientRect();
      const bottom = document.querySelector('.prix-secondary').getBoundingClientRect();
      const stackedPanels = Math.abs(top.height - bottom.height) <= 1 &&
        top.height > 0 && top.bottom < bottom.top && Math.abs(top.width - bottom.width) <= 1;
      const panels = document.getElementById('prix-panels');
      const splitter = document.getElementById('prix-splitter');
      const overview = document.getElementById('prix-overview');
      const reserved = document.getElementById('prix-reserved');
      const installationsStatus = document.getElementById('installations-status');
      const originalInstallations = lastInstallationSnapshot;
      const sampleInstallations = { status: 'ready', timestamp: new Date().toISOString(), queue: [
        { client: 'Cliente <Teste>', platform: 'TEF', status: 'Em andamento', reference: '',
          owner: 'Equipe TEF', acquirer: '', waiting: '', minutes: 64, terminals: null, urgent: true, requestedAt: '2026-11-28' },
        { client: 'Loja QA', platform: 'SmartPOS', status: '', reference: 'QA-42',
          owner: '', acquirer: '', waiting: '2 h 25 min', minutes: 145, terminals: 2, urgent: false, waitStatus: 'warning', requestedAt: '' }
      ] };
      renderInstallations(sampleInstallations);
      const installationRows = [...reserved.querySelectorAll('.installation-row')];
      const urgentBadge = document.getElementById('installations-urgent');
      const urgentSummaryVisible = visible(urgentBadge) && urgentBadge.textContent === '1 urgente';
      const urgencyLabelsVisible = installationRows[0].querySelector('.installation-wait-label').innerText === 'Urgente' &&
        installationRows[1].querySelector('.installation-wait-label').innerText === 'Atenção';
      const installationsListed = installationRows.length === 2 &&
        installationsStatus.textContent.includes('TEF 1 · SmartPOS 1') &&
        installationRows[0].textContent.includes('Cliente <Teste>') &&
        installationRows[0].textContent.includes('1 h 4 min') &&
        installationRows[0].querySelector('.installation-owner').textContent === 'Equipe TEF' &&
        installationRows[0].dataset.waitStatus === 'critical' &&
        installationRows[1].dataset.waitStatus === 'warning' &&
        getComputedStyle(installationRows[0].querySelector('.installation-platform')).backgroundColor !==
        getComputedStyle(installationRows[1].querySelector('.installation-platform')).backgroundColor;
      installationRows[0].click();
      const installationDialog = document.getElementById('installation-details');
      const installationDetails = installationDialog.open && installationDialog.textContent.includes('Equipe TEF') &&
        installationDialog.textContent.includes('Quantidade não informada');
      renderInstallations({ ...sampleInstallations, status: 'stale' });
      const staleInstallations = installationsStatus.textContent.includes('Dados desatualizados') &&
        reserved.querySelectorAll('.installation-row').length === 2 && !visible(urgentBadge);
      renderInstallations({ status: 'restricted' });
      const restrictedInstallations = !installationDialog.open && !reserved.querySelector('.installation-row');
      const installationList = document.getElementById('installations-queue');
      const motionButton = document.getElementById('installations-scroll-toggle');
      const noMotionWhenEmpty = motionButton.hidden;
      const longQueue = Array.from({ length: 31 }, (_, index) => ({
        ...sampleInstallations.queue[index % 2], client: 'Instalação ' + index
      }));
      renderInstallations({ ...sampleInstallations, queue: longQueue });
      const motionLabel = motionButton.getAttribute('aria-label');
      motionButton.click();
      const changesMotion = motionButton.getAttribute('aria-label') !== motionLabel;
      motionButton.click();
      const scrollableInstallations = noMotionWhenEmpty && !motionButton.hidden && changesMotion &&
        motionButton.getAttribute('aria-label') === motionLabel;
      document.body.classList.add('fullscreen-mode');
      const fullscreenMotionControl = motionButton.getBoundingClientRect().height > 0;
      document.body.classList.toggle('fullscreen-mode', wasFullscreen);
      const exposed = new Set();
      const boardHeight = panels.offsetHeight;
      for (let frame = 0; frame < longQueue.length; frame++) {
        const viewport = installationList.getBoundingClientRect();
        for (const row of installationList.children) {
          const box = row.getBoundingClientRect();
          if (box.top >= viewport.top - 1 && box.bottom <= viewport.top + installationList.clientHeight + 1) exposed.add(row);
        }
        if (installationList.scrollTop >= installationList.scrollHeight - installationList.clientHeight - 1) break;
        advanceInstallationQueue(installationList, 'instant');
      }
      advanceInstallationQueue(installationList, 'instant');
      const loopsInstallations = exposed.size === longQueue.length &&
        installationList.scrollTop === 0 && panels.offsetHeight === boardHeight;
      renderInstallations(originalInstallations);
      const resizeByKey = key => splitter.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
      resizeByKey('ArrowUp');
      const resized = splitter.getAttribute('aria-valuenow') === '45' && overview.offsetHeight < top.height &&
        reserved.offsetHeight > bottom.height && JSON.parse(localStorage.getItem(PRIX_PANELS_STORAGE)).topPercent === 45;
      const handle = overview.querySelector('.prix-pane-move');
      const transfer = new DataTransfer();
      handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: transfer }));
      reserved.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
      reserved.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
      const swapped = panels.firstElementChild === reserved && panels.lastElementChild === overview &&
        splitter.getAttribute('aria-controls') === reserved.id &&
        JSON.parse(localStorage.getItem(PRIX_PANELS_STORAGE)).prixBelow === true;
      handle.click();
      resizeByKey('ArrowDown');
      const restored = panels.firstElementChild === overview && splitter.getAttribute('aria-valuenow') === '50';
      const metrics = { summaryOnly, showsPending, queueVisualHierarchy, volumeStyle, volumeUsesAllAnalysts, detailsHeaderStyled,
        pendingNormal, pendingFullscreen, hidesEmptyQueue, fillsReleasedColumn, prixLink, detailsOrdered, detailsCentered,
        analystConversationLink, analystConversationLinkTv,
        clockHidden, clockVisible, footerButtonsVisible, footerButtonsHidden, stackedPanels, resized, swapped, restored,
        allFit, rotatesOverflow, movedByDragging, groupedByDragging,
        reorderedInColumn, pendingMoved, pendingPositionSaved, dragOnly,
        groupedScrollNormal: groupedScrollNormal.ok, groupedScrollFullscreen: groupedScrollFullscreen.ok,
        gearOpens, alphabeticalOrder, ticketOrder, manualRestored, updatesFiscalInPlace,
        installationsListed, installationDetails, staleInstallations, restrictedInstallations,
        scrollableInstallations, loopsInstallations, fullscreenMotionControl, reorderWithControls,
        voiceControlsFullscreen, supportFocused, otherQueuesFocused, voiceBalanceRestored,
        stableTvHeaders, tvPending, offlineChatSummary, pendingSummaryOnlyInTv, urgentSummaryVisible,
        restoresAnalystFocus, desktopPreview, visibleTvPreview, pendingDetailsDesktop, pendingDetailsTv,
        footerConnectionColors, urgencyLabelsVisible };
      return { ok: Object.values(metrics).every(Boolean), metrics, groupedScrollNormal, groupedScrollFullscreen };
    })()`, returnByValue: true
  });
  if (prixCheck.exceptionDetails || !prixCheck.result?.value?.ok) {
    errors.push('PrixChat e relógio: ' + (prixCheck.exceptionDetails?.text || JSON.stringify(prixCheck.result?.value)));
  } else {
    const nativeDrag = await call('Runtime.evaluate', {
      expression: `(async () => {
        const originalFetch = window.fetch;
        const sample = await (await originalFetch('/api/data')).json();
        sample.status.prix = { authenticated: true };
        sample.prixchat = {
          pending: [{ client: 'Fila para teste de arraste' }],
          agents: [{ id: 987, name: 'Analista para teste de arraste', tickets: [{ client: 'Cliente' }] }]
        };
        window.restorePrixDragFetch = () => { window.fetch = originalFetch; };
        window.fetch = (url, ...args) => String(url).startsWith('/api/data')
          ? Promise.resolve(new Response(JSON.stringify(sample)))
          : originalFetch(url, ...args);
        chatSlotGroups = InfoBoardChatSlots.normalizeGroups({});
        lastChatData = sample.prixchat;
        updateUI(sample);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const header = document.querySelector('.chat-pending h3');
        const current = header.closest('.chat-slot-zone');
        const target = [...document.querySelectorAll('.chat-slot-zone')].find(zone => zone !== current);
        const start = header.getBoundingClientRect();
        const end = target.getBoundingClientRect();
        const from = { x: Math.round(start.left + start.width / 2), y: Math.round(start.top + start.height / 2) };
        const to = { x: Math.round(end.left + end.width / 2), y: Math.round(end.top + 12) };
        return { from, to, slot: target.dataset.slotIndex };
      })()`, awaitPromise: true, returnByValue: true
    });
    const { from, to, slot } = nativeDrag.result.value;
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...from });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1 });
    for (const fraction of [0.2, 0.5, 0.8, 1]) {
      await call('Input.dispatchMouseEvent', {
        type: 'mouseMoved', button: 'left', buttons: 1,
        x: Math.round(from.x + (to.x - from.x) * fraction),
        y: Math.round(from.y + (to.y - from.y) * fraction)
      });
      await wait(45);
    }
    // Aguarda o dragover confirmar a coluna antes de soltar o mouse.
    let dropPoint = to;
    let targetReady = false;
    for (let attempt = 0; attempt < 8 && !targetReady; attempt++) {
      dropPoint = { x: to.x + (attempt % 2 ? -4 : 4), y: to.y + 2 + attempt };
      await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...dropPoint, button: 'left', buttons: 1 });
      await wait(75);
      const hover = await call('Runtime.evaluate', {
        expression: "document.querySelector('.chat-slot-zone.chat-drag-over')?.dataset.slotIndex",
        returnByValue: true
      });
      targetReady = hover.result?.value === slot;
    }
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...dropPoint, button: 'left', clickCount: 1 });
    const dropped = await call('Runtime.evaluate', {
      expression: `(() => {
        window.restorePrixDragFetch();
        delete window.restorePrixDragFetch;
        const pending = document.querySelector('.chat-pending');
        const slot = pending?.closest('.chat-slot-zone')?.dataset.slotIndex;
        const saved = JSON.parse(localStorage.getItem(CHAT_LAYOUT_STORAGE));
        return { slot, saved: saved?.[slot]?.includes(PENDING_CARD) };
      })()`, returnByValue: true
    });
    if (dropped.result?.value?.slot !== slot || !dropped.result?.value?.saved) {
      errors.push('Arraste com mouse: ' + JSON.stringify({ from, to, slot, targetReady, actual: dropped.result?.value }));
    }
    const divider = (await call('Runtime.evaluate', {
      expression: `(() => {
        const bounds = document.getElementById('prix-splitter').getBoundingClientRect();
        return { x: Math.round(bounds.left + bounds.width / 2), y: Math.round(bounds.top + bounds.height / 2) };
      })()`, returnByValue: true
    })).result.value;
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...divider });
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...divider, button: 'left', buttons: 1, clickCount: 1 });
    const higher = { x: divider.x, y: divider.y - 45 };
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...higher, button: 'left', buttons: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...higher, button: 'left', clickCount: 1 });
    const draggedSplitter = (await call('Runtime.evaluate', {
      expression: `(() => {
        const height = Number(document.getElementById('prix-splitter').getAttribute('aria-valuenow'));
        const saved = JSON.parse(localStorage.getItem(PRIX_PANELS_STORAGE));
        return height < 50 && height === saved?.topPercent;
      })()`, returnByValue: true
    })).result.value;
    if (!draggedSplitter) errors.push('O divisor deve redimensionar os painéis pelo mouse e salvar a posição.');
  }
  const tickerMotionCheck = await call('Runtime.evaluate', {
    expression: `(() => {
      const button = document.getElementById('ticker-motion-btn');
      const viewport = document.getElementById('ticker-viewport');
      const bar = document.getElementById('ticker-bar');
      const track = document.getElementById('ticker-text');
      const originalContent = track.innerHTML;
      track.textContent = 'Escala de teste para verificar a rolagem. '.repeat(20);
      if (bar.dataset.scrollMode === 'moving') button.click();
      const manual = viewport.tabIndex === 0 && getComputedStyle(viewport).overflowX === 'auto' &&
        getComputedStyle(track).animationName === 'none' && button.textContent === 'Animar';
      viewport.scrollLeft = viewport.scrollWidth;
      const canReadEnd = viewport.scrollLeft > 0;
      button.click();
      const moving = bar.dataset.scrollMode === 'moving' && viewport.tabIndex === -1 &&
        getComputedStyle(track).animationName === 'marqueeTicker' && button.textContent === 'Pausar';
      track.innerHTML = originalContent;
      const eventButton = document.getElementById('pause-events-btn');
      const eventMenu = document.getElementById('ticker-events');
      const eventOverlay = document.getElementById('event-overlay');
      const toggleNotices = document.getElementById('toggle-event-notices');
      const showEvent = document.getElementById('show-current-event');
      const aligned = eventButton.closest('#ticker-bar') === bar &&
        Math.abs(eventButton.getBoundingClientRect().top - button.getBoundingClientRect().top) < 1;
      eventButton.click();
      const menuOpened = eventMenu.matches(':popover-open');
      toggleNotices.click();
      const today = new Date();
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const event = date => ({ data_titulo: date.toLocaleDateString('pt-BR') + ' — Evento de teste' });
      checkEventOverlay({ horarios: { eventos: [event(tomorrow), event(today)] } });
      const pauseWorks = !eventOverlay.open && toggleNotices.textContent === 'Retomar avisos';
      showEvent.click();
      const manualWhilePaused = eventOverlay.open && !eventMenu.matches(':popover-open') &&
        document.getElementById('event-overlay-title').textContent === 'Evento de teste';
      if (eventOverlay.open) eventOverlay.close();
      toggleNotices.click();
      lastEventShowTime = 0;
      checkEventOverlay({ horarios: { eventos: [event(today)] } });
      const resumed = eventOverlay.open;
      const actionBounds = eventOverlay.querySelector('.event-overlay-actions').getBoundingClientRect();
      const eventControlsBottomLeft = Math.abs(actionBounds.left - 12) < 1 &&
        Math.abs(innerHeight - actionBounds.bottom - 12) < 1;
      document.getElementById('pause-current-event').click();
      const pauseFromOverlay = !eventOverlay.open && toggleNotices.textContent === 'Retomar avisos';
      toggleNotices.click();
      checkEventOverlay({ horarios: { eventos: [event(tomorrow)] } });
      const noCurrentEvent = showEvent.disabled && !eventOverlay.open;
      const metrics = { manual, canReadEnd, moving, aligned, menuOpened, pauseWorks, manualWhilePaused, resumed,
        eventControlsBottomLeft, pauseFromOverlay, noCurrentEvent };
      return { ok: Object.values(metrics).every(Boolean), metrics };
    })()`, returnByValue: true
  });
  if (tickerMotionCheck.exceptionDetails || !tickerMotionCheck.result?.value?.ok) {
    errors.push('Controle da faixa de escala: ' + JSON.stringify(tickerMotionCheck.result?.value));
  }
  await call('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: false });
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await call('Page.reload', { ignoreCache: true });
  await wait(650);
  const mobileCheck = await call('Runtime.evaluate', {
    expression: `(async () => {
      const ready = () => document.querySelector('#ticker-motion-btn') && document.readyState === 'complete';
      for (let i = 0; i < 50 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 50));
      const bar = document.getElementById('ticker-bar');
      const rightEdges = ['.header-title', '.header-clock', '#suporte-queue-bar', '#chat-half']
        .map(selector => document.querySelector(selector).getBoundingClientRect().right);
      const balanced = document.documentElement.scrollWidth <= innerWidth && rightEdges.every(edge => edge <= innerWidth);
      const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches &&
        bar.dataset.scrollMode === 'manual' && getComputedStyle(document.getElementById('ticker-text')).animationName === 'none';
      const board = document.getElementById('chat-kanban-board');
      const sample = { pending: [], agents: [{ name: 'Analista 0', tickets: [{}] }] };
      chatSlotGroups = { 0: ['Analista 0'], 1: [], 2: [] };
      renderPrixChat(sample);
      const height = board.clientHeight;
      const pageHeight = document.documentElement.scrollHeight;
      sample.agents = Array.from({ length: 18 }, (_, index) => ({ name: 'Analista ' + index, tickets: [{}] }));
      chatSlotGroups[0] = sample.agents.map(agent => agent.name);
      renderPrixChat(sample);
      board.scrollTop = board.scrollHeight;
      const groupedScroll = board.clientHeight === height && document.documentElement.scrollHeight === pageHeight &&
        board.scrollTop > 0 && getComputedStyle(board).overscrollBehaviorY === 'contain';
      document.querySelector('[data-voice-mode="others"]').click();
      const compactSupport = document.getElementById('InfoBrasil_Suporte');
      const expandedOthers = document.getElementById('InfoBrasil_Outros_Setores');
      const mobileVoiceFocus = expandedOthers.getBoundingClientRect().top < compactSupport.getBoundingClientRect().top &&
        document.documentElement.scrollWidth <= innerWidth;
      return { ok: balanced && reducedMotion && groupedScroll && mobileVoiceFocus, width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        rightEdges, balanced, reducedMotion, groupedScroll, mobileVoiceFocus };
    })()`, awaitPromise: true, returnByValue: true
  });
  if (mobileCheck.exceptionDetails || !mobileCheck.result?.value?.ok) {
    errors.push('Mobile e movimento reduzido: ' + JSON.stringify(mobileCheck.result?.value));
  }
  console.log(JSON.stringify({ ...result.result.value, operationalCardCheck: operationalCardCheck.result?.value,
    uiRefinementCheck: uiRefinementCheck.result?.value, prixCheck: prixCheck.result?.value, tickerMotionCheck: tickerMotionCheck.result?.value, mobileCheck: mobileCheck.result?.value,
    errors, screenshot: output, overlayScreenshot }, null, 2));  ws.close();
  if (result.result.value.ticker?.includes('Carregando dados da escala')) {
    console.error('O ticker permaneceu em estado inicial de carregamento.');
    process.exitCode = 1;
  }
  if (result.result.value.scrollWidth > result.result.value.width || errors.length > 0) process.exitCode = 1;
}

main().catch(e => { console.error('BROWSER_SMOKE_ERROR:', e.message); process.exitCode = 1; })
  .finally(async () => {
    const exited = new Promise(resolve => browser.once('exit', resolve));
    browser.kill();
    await Promise.race([exited, wait(2000)]);
    const temporaryRoot = path.resolve(os.tmpdir());
    const resolvedProfile = path.resolve(profile);
    if (path.dirname(resolvedProfile) !== temporaryRoot || !path.basename(resolvedProfile).startsWith('infoboard-chrome-')) {
      throw new Error('Perfil temporario fora da pasta verificada');
    }
    try { fs.rmSync(resolvedProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch { console.error('Perfil temporario do smoke permaneceu ocupado pelo Chrome.'); }
  });
