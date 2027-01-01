/* ─── Servers Module ───
   Мониторинг инфраструктуры через Polaris Agent. Hub не подключается к
   серверам по SSH — Agent сам шлёт heartbeat/metrics/events. Работает с
   /api/v1/servers (admin) и получает данные, которые уже собрал Agent. */
window.ServersModule = (() => {
  'use strict';

  const ICONS = {
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>',
    alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2L3 14h7.5l.5 5 7-11.5L13 2z"></path></svg>',
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>',
    refresh: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"></path><path d="M21 3v6h-6"></path></svg>',
  };

  const STATUS_LABELS = {
    pending: 'Ждёт агента',
    online: 'В сети',
    offline: 'Не в сети',
    error: 'Ошибка',
  };

  // какой цветной точкой показывать статус сервера (см. .dot в app.css)
  const STATUS_DOTS = {
    pending: 'warn',
    online: 'ok',
    offline: 'error',
    error: 'error',
  };
  const statusDot = (kind) => `<span class="dot dot-${kind || 'off'}" aria-hidden="true"></span>`;

  const SERVICE_LABELS = { running: 'работает', stopped: 'остановлен', failed: 'сбой', unknown: 'неизвестно' };

  /* ─── State ─── */
  let view = 'list'; // "list" | "add" | "detail"
  let servers = [];
  let summary = null;        // /api/v1/servers/summary: аптайм за 7 дней, проблемы сервисов
  let problemsOpen = false;  // раскрыт ли список проблем
  let loading = false;
  let error = '';

  let addForm = { name: '', address: '' };
  let addSaving = false;
  let addError = '';
  let tokenInfo = null; // {server_id, token, expires_at, expires_in_seconds, install_command}

  let selectedServerId = null;
  let selectedServer = null;
  let selectedEvents = [];
  let selectedMetricsHistory = [];

  let agentMsg = '';           // итог действия над агентом (обновить / настройки) на карточке сервера
  let modalEl = null;
  let listPollTimer = null;
  let countdownTimer = null;

  /* ─── Helpers ─── */
  function escapeHTML(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function hydrateIcons(root) {
    root.querySelectorAll('[data-icon]').forEach((node) => {
      node.innerHTML = ICONS[node.dataset.icon] || '';
    });
  }

  /* ─── Цвета метрик: [граница зелёного, граница жёлтого], всё выше — красное ─── */
  const METRIC_LIMITS = { cpu: [50, 75], ram: [60, 80], disk: [70, 87] };
  const LEVEL_RANK = { good: 0, warn: 1, bad: 2 };

  function metricLevel(kind, value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return 'none';
    const v = Math.round(Number(value));
    const [green, yellow] = METRIC_LIMITS[kind];
    if (v <= green) return 'good';
    if (v <= yellow) return 'warn';
    return 'bad';
  }

  function metricChips(s) {
    const items = [
      ['CPU', 'cpu', s.cpu_usage],
      ['RAM', 'ram', s.mem_percent],
      ['Диск', 'disk', s.disk_percent],
    ];
    return items
      .map(([label, kind, value]) => `<span class="servers-metric is-${metricLevel(kind, value)}"><span class="servers-metric-label">${label}</span><span class="servers-metric-value">${pct(value)}</span></span>`)
      .join('');
  }

  // Общее состояние сервера по самой плохой метрике
  function healthOf(s) {
    if (s.status !== 'online') return null;
    const levels = [metricLevel('cpu', s.cpu_usage), metricLevel('ram', s.mem_percent), metricLevel('disk', s.disk_percent)]
      .filter((l) => l !== 'none');
    if (!levels.length) return null;
    const worst = levels.reduce((a, b) => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a), 'good');
    return { good: ['Хорошее', 'good'], warn: ['Удовлетворительно', 'warn'], bad: ['Критичное', 'bad'] }[worst];
  }

  // Системная кнопка «Назад» Telegram вместо стрелки в интерфейсе.
  // Работает через общий стек window.PolarisBack (его же используют меню и модалки),
  // иначе разные части приложения скрывали бы кнопку друг у друга.
  const tgBack = Boolean(window.Telegram?.WebApp?.initData);
  function syncBackButton() {
    if (!tgBack || !window.PolarisBack) return;
    if (view === 'list') window.PolarisBack.pop('servers-sub');
    else window.PolarisBack.push('servers-sub', () => { if (view !== 'list') goToList(); });
  }

  function pct(value) {
    return value === null || value === undefined ? '—' : `${Math.round(value)}%`;
  }

  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = bytes, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(1)} ${units[i]}`;
  }

  function formatUptime(seconds) {
    if (!seconds) return '—';
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    if (days > 0) return `${days} дн. ${hours} ч.`;
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours > 0) return `${hours} ч. ${minutes} мин.`;
    return `${minutes} мин.`;
  }

  function formatAgo(seconds) {
    if (seconds === null || seconds === undefined) return '—';
    if (seconds < 60) return `${seconds} сек. назад`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} мин. назад`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} ч. назад`;
    return `${Math.floor(seconds / 86400)} дн. назад`;
  }

  function formatCountdown(seconds) {
    if (seconds <= 0) return 'истёк';
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatEventType(type) {
    const map = {
      agent_offline: 'Агент не в сети',
      disk_threshold: 'Диск почти заполнен',
      service_down: 'Сервис не работает',
    };
    return map[type] || type;
  }

  /* ─── API ─── */
  function requestHeaders() {
    const h = { 'Content-Type': 'application/json' };
    const initData = window.Telegram?.WebApp?.initData || '';
    if (initData) h['X-Telegram-Init-Data'] = initData;
    const embedToken = sessionStorage.getItem('polaris_embed_token') || '';
    const token = embedToken || (new URLSearchParams(window.location.search).get('forge_embed') === '1' ? '' : localStorage.getItem('polaris_update_token') || '');
    const deviceId = sessionStorage.getItem('polaris_embed_device_id') || '';
    if (embedToken) {
      if (deviceId) {
        h.Authorization = `Bearer ${embedToken}`;
        h['X-Polaris-Device-Id'] = deviceId;
      }
    } else if (token) h['X-Polaris-Token'] = token;
    return h;
  }

  async function apiRequest(path, method = 'GET', body = undefined) {
    const opts = { method, headers: requestHeaders() };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const response = await fetch(path, opts);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.detail || data.message || `HTTP ${response.status}`);
    }
    return data;
  }

  /* ─── Data loading ─── */
  async function loadServers({ silent } = {}) {
    if (!silent) { loading = true; error = ''; render(); }
    try {
      const [resp, sumResp] = await Promise.all([
        apiRequest('/api/v1/servers'),
        apiRequest('/api/v1/servers/summary').catch(() => null), // сводка не критична для списка
      ]);
      servers = resp.data?.servers || [];
      summary = sumResp?.data || null;
    } catch (e) {
      error = e.message;
    }
    loading = false;
    render();
  }

  async function loadServerDetail(serverId, { silent } = {}) {
    if (!silent) { loading = true; error = ''; render(); }
    try {
      const [serverResp, eventsResp, metricsResp] = await Promise.all([
        apiRequest(`/api/v1/servers/${serverId}`),
        apiRequest(`/api/v1/servers/${serverId}/events`),
        apiRequest(`/api/v1/servers/${serverId}/metrics-history?limit=20`),
      ]);
      selectedServer = serverResp.data;
      selectedEvents = eventsResp.data?.events || [];
      selectedMetricsHistory = metricsResp.data?.points || [];
    } catch (e) {
      error = e.message;
    }
    loading = false;
    render();
  }

  /* ─── Polling ─── */
  function startListPolling() {
    stopPolling();
    listPollTimer = setInterval(() => loadServers({ silent: true }), 10000);
  }

  function startDetailPolling() {
    stopPolling();
    listPollTimer = setInterval(() => {
      if (selectedServerId) loadServerDetail(selectedServerId, { silent: true });
    }, 8000);
  }

  function stopPolling() {
    if (listPollTimer) { clearInterval(listPollTimer); listPollTimer = null; }
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }

  /* ─── Rendering ─── */
  function render() {
    const container = document.getElementById('servers-container');
    if (!container) return;
    container.innerHTML = '';
    const fragment = document.createRange().createContextualFragment(renderPage());
    container.appendChild(fragment);
    hydrateIcons(container);
    syncBackButton();
  }

  function renderPage() {
    if (view === 'add') return renderAddView();
    if (view === 'detail') return renderDetailView();
    return renderListView();
  }

  /* ─── Сводка по всем серверам ─── */
  function averageOf(key) {
    const values = servers
      .filter((s) => s.status === 'online')
      .map((s) => s[key])
      .filter((v) => v !== null && v !== undefined && !Number.isNaN(Number(v)))
      .map(Number);
    if (!values.length) return null;
    return values.reduce((a, b) => a + b, 0) / values.length;
  }

  function statCard(title, value, sub, level = 'none') {
    return `
      <div class="card servers-stat">
        <span class="servers-stat-title">${escapeHTML(title)}</span>
        <span class="servers-stat-value is-${level}">${escapeHTML(value)}</span>
        <span class="servers-stat-sub">${escapeHTML(sub)}</span>
      </div>`;
  }

  function renderStats() {
    const total = servers.length;
    const online = servers.filter((s) => s.status === 'online').length;
    const onlineLevel = online === total ? 'good' : (online === 0 ? 'bad' : 'warn');

    const uptime = summary && summary.uptime_7d !== null && summary.uptime_7d !== undefined
      ? `${String(summary.uptime_7d).replace('.', ',')}%`
      : '—';

    const cpu = averageOf('cpu_usage');
    const ram = averageOf('mem_percent');

    return `
      <div class="servers-stats">
        ${statCard('Серверов онлайн', `${online} / ${total}`, 'сейчас в сети', onlineLevel)}
        ${statCard('Аптайм', uptime, 'за последние 7 дней')}
        ${statCard('Нагрузка CPU', cpu === null ? '—' : pct(cpu), 'в среднем по серверам', metricLevel('cpu', cpu))}
        ${statCard('Нагрузка RAM', ram === null ? '—' : pct(ram), 'в среднем по серверам', metricLevel('ram', ram))}
      </div>`;
  }

  // Проблема = сервер не в сети, критическая нагрузка (красная зона) или остановленный сервис
  function collectProblems() {
    const out = [];
    servers.forEach((s) => {
      if (s.status === 'offline') {
        out.push({ id: s.id, name: s.name, text: 'Не в сети', level: 'bad' });
      } else if (s.status === 'online') {
        [['CPU', 'cpu', s.cpu_usage], ['RAM', 'ram', s.mem_percent], ['Диск', 'disk', s.disk_percent]].forEach(([label, kind, value]) => {
          if (metricLevel(kind, value) === 'bad') {
            out.push({ id: s.id, name: s.name, text: `${label} ${pct(value)} — критическая нагрузка`, level: 'bad' });
          }
        });
      }
    });
    (summary?.service_issues || []).forEach((i) => {
      out.push({ id: i.server_id, name: i.server_name, text: `Сервис ${i.service || '—'} не работает`, level: i.severity === 'critical' ? 'bad' : 'warn' });
    });
    return out;
  }

  function renderProblems() {
    const problems = collectProblems();
    if (!problems.length) {
      return '<div class="card servers-problems is-ok"><span class="servers-problems-ok">Проблем не обнаружено</span></div>';
    }
    const rows = problems.map((p) => `
      <div class="servers-problem-row is-${p.level}" data-action="open-server" data-server-id="${escapeHTML(p.id)}">
        <span class="servers-problem-name">${escapeHTML(p.name)}</span>
        <span class="servers-problem-text">${escapeHTML(p.text)}</span>
      </div>`).join('');
    return `
      <section class="card servers-problems is-bad">
        <button type="button" class="servers-problems-head" data-action="toggle-problems" aria-expanded="${problemsOpen}">
          <span>Проблем обнаружено: ${problems.length}</span>
          <span class="servers-chevron${problemsOpen ? ' is-open' : ''}" aria-hidden="true"></span>
        </button>
        <div class="servers-problems-list" id="servers-problems-list"${problemsOpen ? '' : ' hidden'}>${rows}</div>
      </section>`;
  }

  function renderListView() {
    if (loading && !servers.length) {
      return `<div class="servers-wrapper">${renderHeader(false)}<div class="card servers-card span-12"><p class="metric-subtext">Загружаю серверы…</p></div></div>`;
    }
    if (error) {
      return `<div class="servers-wrapper">${renderHeader(false)}<div class="card servers-card span-12"><div class="calendar-error"><span class="icon" data-icon="alert"></span><p>${escapeHTML(error)}</p></div></div></div>`;
    }
    if (!servers.length) {
      return `
        <div class="servers-wrapper">
          ${renderHeader(false)}
          <div class="card servers-card span-12">
            <p class="metric-subtext">Серверов пока нет. Добавьте первый — Hub сгенерирует одноразовый registration token и готовую команду установки Agent.</p>
          </div>
        </div>
      `;
    }

    const cards = servers.map((s) => renderServerCard(s)).join('');
    return `
      <div class="servers-wrapper">
        ${renderHeader(false)}
        ${renderStats()}
        ${renderUpdateBanner()}
        ${renderProblems()}
        <div class="servers-grid">${cards}</div>
      </div>
    `;
  }

  function renderHeader(showBack) {
    if (showBack) {
      // В Telegram работает системная кнопка «Назад»; стрелка нужна только в браузере
      return tgBack ? '' : `
      <div class="servers-top-row">
        <button class="servers-back-button" type="button" data-action="back-to-list"><span class="icon" data-icon="back"></span></button>
      </div>`;
    }
    return `
      <button class="servers-add-button" type="button" data-action="open-add-server">
        <span class="icon" data-icon="plus" aria-hidden="true"></span>
        <span>Добавить сервер</span>
      </button>
    `;
  }

  function renderServerCard(s) {
    const dot = statusDot(STATUS_DOTS[s.status]);
    const label = STATUS_LABELS[s.status] || s.status;
    const live = s.status === 'online' || s.status === 'offline';
    return `
      <article class="card servers-server-card" data-action="open-server" data-server-id="${escapeHTML(s.id)}">
        <div class="servers-card-top">
          <span class="servers-card-name">${escapeHTML(s.name)}</span>
          <span class="servers-card-status" title="${escapeHTML(label)}">${dot}</span>
        </div>
        ${live ? `<div class="servers-metrics-row is-compact">${metricChips(s)}</div>` : `<div class="servers-card-status-label">${escapeHTML(label)}${s.status === 'error' && s.status_reason === 'token_expired' ? ' · токен истёк' : ''}</div>`}
        ${s.status === 'offline' ? `<div class="servers-card-footer">${formatAgo(s.seconds_since_seen)}</div>` : ''}
      </article>
    `;
  }

  function renderAddView() {
    if (tokenInfo) {
      return renderWaitingForAgent();
    }

    return `
      <div class="servers-wrapper">
        ${renderHeader(true)}
        <div class="card servers-card span-12">
          <h3 class="finance-section-title">Новый сервер</h3>
          <div class="detail-field">
            <label>Название</label>
            <input type="text" id="servers-add-name" class="create-modal-input" style="min-height:40px" placeholder="Например, DE-1" value="${escapeHTML(addForm.name)}" ${addSaving ? 'disabled' : ''} autofocus />
          </div>
          <div class="detail-field" style="margin-top:10px">
            <label>Адрес (необязательно)</label>
            <input type="text" id="servers-add-address" class="create-modal-input" style="min-height:40px" placeholder="IP или домен — просто метаданные" value="${escapeHTML(addForm.address)}" ${addSaving ? 'disabled' : ''} />
          </div>
          ${addError ? `<p class="create-modal-hint" style="color:var(--error)">${escapeHTML(addError)}</p>` : ''}
          <div class="create-modal-actions" style="justify-content:flex-end;margin-top:14px">
            <button class="small-button ghost" type="button" data-action="back-to-list" ${addSaving ? 'disabled' : ''}>Отмена</button>
            <button class="small-button primary" type="button" data-action="submit-add-server" ${addSaving ? 'disabled' : ''}>${addSaving ? 'Создаю…' : 'Создать'}</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderWaitingForAgent() {
    const remaining = Math.max(0, Math.floor((new Date(tokenInfo.expires_at).getTime() - Date.now()) / 1000));
    const expired = remaining <= 0;

    return `
      <div class="servers-wrapper">
        ${renderHeader(true)}
        <div class="card servers-card span-12">
          <h3 class="finance-section-title">${escapeHTML(tokenInfo.name || 'Новый сервер')}</h3>
          <p class="servers-waiting-status">${statusDot('warn')}Ждём агента</p>
          <p class="metric-subtext">Установите Polaris Agent на сервере, чтобы он появился здесь в сети</p>

          <div class="servers-install-box">
            <button class="servers-copy-button" type="button" data-action="copy-install-command" aria-label="Скопировать команду" title="Скопировать">
              <span class="icon" data-icon="copy"></span>
            </button>
            <code id="servers-install-command">${escapeHTML(tokenInfo.install_command)}</code>
          </div>

          <p class="servers-token-timer ${expired ? 'expired' : ''}">
            ${expired ? `${statusDot('error')}Токен регистрации истёк` : `Токен действует ещё ${formatCountdown(remaining)}`}
          </p>

          ${expired ? `<button class="small-button primary" type="button" data-action="regenerate-token">Сгенерировать новый токен</button>` : ''}

          <div class="create-modal-actions" style="justify-content:flex-end;margin-top:14px">
            <button class="small-button ghost" type="button" data-action="back-to-list">Готово</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderDetailView() {
    if (loading && !selectedServer) {
      return `<div class="servers-wrapper">${renderHeader(true)}<div class="card servers-card span-12"><p class="metric-subtext">Загружаю…</p></div></div>`;
    }
    if (!selectedServer) {
      return `<div class="servers-wrapper">${renderHeader(true)}<div class="card servers-card span-12"><p class="metric-subtext">Сервер не найден</p></div></div>`;
    }

    const s = selectedServer;
    const dot = statusDot(STATUS_DOTS[s.status]);
    const label = STATUS_LABELS[s.status] || s.status;

    if (s.status === 'pending' || (s.status === 'error' && s.status_reason === 'token_expired')) {
      return renderPendingDetail(s);
    }

    return `
      <div class="servers-wrapper">
        ${renderHeader(true)}
        <div class="card servers-card span-12">
          <div class="servers-detail-title-row">
            <div class="servers-detail-name">
              <h2>${escapeHTML(s.name)}</h2>
              ${s.hostname || s.address ? `<p class="metric-subtext">${escapeHTML(s.hostname || s.address)}</p>` : ''}
            </div>
            <div class="servers-detail-state">
              <span>${dot} ${escapeHTML(label)}</span>
              ${healthOf(s) ? `<span class="servers-health is-${healthOf(s)[1]}">${healthOf(s)[0]}</span>` : ''}
            </div>
          </div>
          <div class="servers-metrics-row">${metricChips(s)}</div>
        </div>

        <div class="card servers-card span-12">
          <h3 class="finance-section-title">Обзор</h3>
          <div class="servers-overview-grid">
            <div><span class="servers-overview-label">Время работы</span><span>${formatUptime(s.uptime_seconds)}</span></div>
            <div><span class="servers-overview-label">Последний сигнал</span><span>${formatAgo(s.seconds_since_seen)}</span></div>
            <div><span class="servers-overview-label">Версия агента</span><span>${escapeHTML(s.agent_version || '—')}</span></div>
          </div>
        </div>

        ${renderAgentCard(s)}

        ${renderServicesCard(s)}

        <div class="card servers-card span-12">
          <h3 class="finance-section-title">Система</h3>
          <div class="servers-overview-grid">
            <div><span class="servers-overview-label">OS</span><span>${escapeHTML(s.os || '—')}</span></div>
            <div><span class="servers-overview-label">Ядро</span><span>${escapeHTML(s.kernel || '—')}</span></div>
            <div><span class="servers-overview-label">Архитектура</span><span>${escapeHTML(s.architecture || '—')}</span></div>
            <div><span class="servers-overview-label">Имя хоста</span><span>${escapeHTML(s.hostname || '—')}</span></div>
          </div>
        </div>

        ${renderMetricsHistoryCard()}
        ${renderEventsCard()}

        <div class="card servers-card span-12">
          <button class="small-button ghost" type="button" data-action="delete-server" style="color:var(--error);border-color:rgba(229, 72, 77,0.3)">Удалить сервер</button>
        </div>
      </div>
    `;
  }

  function renderPendingDetail(s) {
    // Переиспользуем экран ожидания агента — токен нужно перезапросить,
    // т.к. сырой токен не хранится после выдачи.
    return `
      <div class="servers-wrapper">
        ${renderHeader(true)}
        <div class="card servers-card span-12">
          <h3 class="finance-section-title">${escapeHTML(s.name)}</h3>
          <p class="servers-waiting-status">${s.status === 'error' ? `${statusDot('error')}Токен регистрации истёк` : `${statusDot('warn')}Ждём агента`}</p>
          <p class="metric-subtext">${s.status === 'error' ? 'Сгенерируйте новый registration token, чтобы установить Agent.' : 'Установите Polaris Agent, чтобы сервер стал online.'}</p>
          <button class="small-button primary" type="button" data-action="regenerate-token-for" data-server-id="${escapeHTML(s.id)}">
            ${s.status === 'error' ? 'Сгенерировать новый токен' : 'Показать install-команду'}
          </button>
        </div>
      </div>
    `;
  }

  /* ─── Agent: версия, обновление, настройки ─── */
  const UPDATE_RESULTS = {
    updated: ['Обновлён', '', 'ok'],
    current: ['Уже последняя версия', '', 'off'],
    failed: ['Не удалось обновить', 'is-error', 'error'],
    rollback: ['Откат на прошлую версию', 'is-error', 'warn'],
  };

  function renderAgentCard(s) {
    if (!s.agent_id) return '';
    const version = s.agent_version || '—';
    const state = s.update_available ? `доступна ${escapeHTML(s.latest_agent_version)}` : 'актуальна';
    const [resultLabel, resultClass, resultDot] = UPDATE_RESULTS[s.update_result] || ['', '', 'off'];
    const resultLine = resultLabel
      ? `<p class="servers-agent-line ${resultClass}">${statusDot(resultDot)}${resultLabel}${s.update_detail ? `: ${escapeHTML(s.update_detail)}` : ''}${s.update_result_at ? ` · ${escapeHTML(s.update_result_at.slice(0, 16).replace('T', ' '))}` : ''}</p>`
      : '';
    const pendingLine = s.update_pending
      ? '<p class="servers-agent-line">Команда отправлена: агент получит её при ближайшем heartbeat, скачает версию из репозитория и перезапустится</p>'
      : '';
    const updateLabel = s.update_pending ? 'Ждём агента…' : (s.update_available ? 'Обновить агент' : 'Проверить обновление');
    return `
      <div class="card servers-card span-12" data-agent-card>
        <h3 class="finance-section-title">Агент</h3>
        <p class="metric-subtext">Версия ${escapeHTML(version)} · ${state}</p>
        ${pendingLine}${resultLine}
        ${agentMsg ? `<p class="servers-agent-line is-error">${escapeHTML(agentMsg)}</p>` : ''}
        <div class="servers-agent-actions">
          <button class="small-button primary" type="button" data-action="update-agent" ${s.update_pending ? 'disabled' : ''}>${updateLabel}</button>
          <button class="small-button ghost" type="button" data-action="agent-settings">Настройки агента</button>
        </div>
      </div>`;
  }

  function renderUpdateBanner() {
    const outdated = servers.filter((s) => s.update_available && !s.update_pending);
    if (!outdated.length) return '';
    const word = outdated.length === 1 ? 'сервера' : 'серверов';
    return `
      <div class="card servers-card span-12 servers-update-banner" data-update-banner>
        <p class="metric-subtext">Доступна новая версия агента (${escapeHTML(outdated[0].latest_agent_version)}) для ${outdated.length} ${word}.</p>
        <button class="small-button primary" type="button" data-action="update-all-agents">Обновить все</button>
      </div>`;
  }

  async function requestAgentUpdate() {
    if (!selectedServerId) return;
    agentMsg = '';
    try {
      selectedServer = (await apiRequest(`/api/v1/servers/${selectedServerId}/agent-update`, 'POST')).data;
    } catch (e) {
      agentMsg = e.message;
    }
    render();
  }

  async function requestAllAgentUpdates() {
    try {
      await apiRequest('/api/v1/servers/agent-update-all', 'POST');
    } catch (e) {
      error = e.message;
    }
    loadServers({ silent: true });
  }

  /* модалка живёт в <body>, поэтому периодическое обновление страницы её не перерисовывает */
  function closeModal() {
    if (!modalEl) return;
    modalEl.remove();
    modalEl = null;
    window.PolarisBack?.pop('servers-modal');
  }

  function openModal(html, onAction) {
    closeModal();
    modalEl = document.createElement('div');
    modalEl.className = 'tk-overlay';
    modalEl.innerHTML = `<div class="tk-modal" role="dialog" aria-modal="true">${html}</div>`;
    const openedAt = Date.now();
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl && Date.now() - openedAt > 350) { closeModal(); return; }
      const btn = e.target.closest('[data-sv]');
      if (btn) { e.preventDefault(); onAction(btn.dataset.sv, btn); }
    });
    document.body.appendChild(modalEl);
    window.PolarisBack?.push('servers-modal', closeModal);
  }

  const UNIT_NAME_RE = /^[A-Za-z0-9@_.:\-]+$/;

  function openAgentSettings() {
    const s = selectedServer;
    if (!s) return;
    const cfg = s.agent_config_version > 0 ? s.agent_config : {};
    const catalog = Array.isArray(s.available_services) ? s.available_services : [];
    const known = new Set(catalog.map((c) => c.name));
    const selected = new Set(cfg.services ?? (s.services || []).map((x) => x.name));
    const extra = [...selected].filter((name) => !known.has(name));  // вписанные вручную или уже удалённые с сервера
    let filter = '';

    const noCatalog = '<p class="metric-subtext sv-empty">Список установленных сервисов ещё не пришёл. Его присылает агент 0.4.0 и новее раз в 10 минут — обновите агент и подождите минуту. Пока можно добавить сервис вручную.</p>';
    const listHtml = () => {
      const q = filter.trim().toLowerCase();
      const items = [...catalog, ...extra.map((name) => ({ name, manual: true }))]
        .filter((c) => !q || c.name.toLowerCase().includes(q));
      const hint = catalog.length ? '' : noCatalog;
      if (!items.length) return catalog.length ? '<p class="metric-subtext sv-empty">Ничего не найдено</p>' : hint;
      return hint + items.map((c) => {
        const meta = c.manual ? 'нет в списке сервера' : (c.running ? 'работает' : 'не запущен');
        return `<label class="sv-service-row"><input type="checkbox" data-sv-name="${escapeHTML(c.name)}" ${selected.has(c.name) ? 'checked' : ''} /><span class="sv-service-name">${escapeHTML(c.name)}</span><span class="sv-service-meta${c.running ? ' is-running' : ''}">${meta}</span></label>`;
      }).join('');
    };
    const refresh = () => {
      modalEl.querySelector('#sv-list').innerHTML = listHtml();
      modalEl.querySelector('#sv-count').textContent = selected.size ? `выбрано: ${selected.size}` : 'ничего не выбрано';
    };

    openModal(`
      <div class="tk-head"><h3>Настройки агента</h3></div>
      <div class="tk-field"><label for="sv-search">Следить за сервисами · <span id="sv-count"></span></label>
        <input id="sv-search" type="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Поиск среди установленных" /></div>
      <div id="sv-list" class="sv-list" role="group" aria-label="Установленные сервисы"></div>
      <div class="sv-manual">
        <div class="tk-field"><input id="sv-manual" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Другой сервис, например caddy" aria-label="Добавить сервис вручную" /></div>
        <button type="button" class="tk-btn" data-sv="add-manual">Добавить</button>
      </div>
      <p class="metric-subtext">Если выбранный сервис остановится или упадёт, в Telegram придёт уведомление, а затем — что он снова работает</p>
      <div class="tk-field"><label for="sv-hb">Heartbeat, секунд (15–3600)</label>
        <input id="sv-hb" type="number" inputmode="numeric" min="15" max="3600" value="${escapeHTML(cfg.heartbeat_interval ?? 30)}" /></div>
      <div class="tk-field"><label for="sv-mt">Метрики, секунд (30–3600)</label>
        <input id="sv-mt" type="number" inputmode="numeric" min="30" max="3600" value="${escapeHTML(cfg.metrics_interval ?? 60)}" /></div>
      <p class="metric-subtext">Агент применит настройки при ближайшем heartbeat, перезапуск не нужен</p>
      <p id="sv-error" class="st-modal-error" hidden></p>
      <div class="tk-actions"><div class="tk-actions-row">
        <button type="button" class="tk-btn primary" data-sv="save">Сохранить</button>
        <button type="button" class="tk-btn" data-sv="close">Отмена</button>
      </div></div>`, async (action, btn) => {
      const box = modalEl.querySelector('#sv-error');
      if (action === 'close') { closeModal(); return; }
      if (action === 'add-manual') { addManual(); return; }
      if (action !== 'save') return;
      const body = {
        services: [...selected],
        heartbeat_interval: Number(modalEl.querySelector('#sv-hb').value),
        metrics_interval: Number(modalEl.querySelector('#sv-mt').value),
      };
      btn.disabled = true;
      box.hidden = true;
      try {
        selectedServer = (await apiRequest(`/api/v1/servers/${selectedServerId}/agent-settings`, 'PUT', body)).data;
        closeModal();
        render();
      } catch (e) {
        box.textContent = e.message;
        box.hidden = false;
        btn.disabled = false;
      }
    });

    function addManual() {
      const input = modalEl.querySelector('#sv-manual');
      const box = modalEl.querySelector('#sv-error');
      const name = input.value.trim().replace(/\.service$/, '');
      box.hidden = true;
      if (!name) return;
      if (!UNIT_NAME_RE.test(name) || name.startsWith('-') || name.length > 100) {
        box.textContent = 'Имя сервиса: латиница, цифры и символы @ _ . : -';
        box.hidden = false;
        return;
      }
      selected.add(name);
      if (!known.has(name) && !extra.includes(name)) extra.push(name);
      input.value = '';
      filter = '';
      modalEl.querySelector('#sv-search').value = '';
      refresh();
    }

    modalEl.addEventListener('change', (e) => {
      const name = e.target.dataset?.svName;
      if (name === undefined) return;
      if (e.target.checked) selected.add(name); else selected.delete(name);
      modalEl.querySelector('#sv-count').textContent = selected.size ? `выбрано: ${selected.size}` : 'ничего не выбрано';
    });
    modalEl.addEventListener('input', (e) => {
      if (e.target.id !== 'sv-search') return;
      filter = e.target.value;
      refresh();
    });
    modalEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.id === 'sv-manual') { e.preventDefault(); addManual(); }
    });
    refresh();
  }

  function renderServicesCard(s) {
    const canEdit = Boolean(s.agent_id);
    if (!canEdit && !(s.services || []).length) return '';
    const head = `<div class="servers-services-head"><h3 class="finance-section-title">Сервисы</h3>${canEdit ? `<button class="small-button ghost" type="button" data-action="agent-settings">${(s.services || []).length ? 'Изменить' : 'Выбрать'}</button>` : ''}</div>`;
    if (!(s.services || []).length) {
      return `<div class="card servers-card span-12" data-services-card>${head}<p class="metric-subtext">Ни за одним сервисом не следим. Выберите из установленных — если сервис упадёт, в Telegram придёт уведомление.</p></div>`;
    }
    const rows = s.services.map((svc) => {
      const kind = svc.status === 'running' ? 'ok' : svc.status === 'failed' ? 'error' : svc.status === 'stopped' ? 'warn' : 'off';
      return `<div class="servers-service-row"><span>${escapeHTML(svc.name)}</span><span>${statusDot(kind)}${SERVICE_LABELS[svc.status] || svc.status}</span></div>`;
    }).join('');
    return `<div class="card servers-card span-12" data-services-card>${head}${rows}</div>`;
  }

  function renderMetricsHistoryCard() {
    if (!selectedMetricsHistory.length) return '';
    const rows = selectedMetricsHistory.slice(-10).reverse().map((p) => {
      const t = new Date(p.recorded_at);
      const time = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      return `<div class="servers-metric-row"><span>${time}</span><span>CPU ${pct(p.cpu_usage)}</span><span>RAM ${pct(p.mem_percent)}</span></div>`;
    }).join('');
    return `<div class="card servers-card span-12"><h3 class="finance-section-title">История метрик</h3>${rows}</div>`;
  }

  function renderEventsCard() {
    if (!selectedEvents.length) {
      return `<div class="card servers-card span-12"><h3 class="finance-section-title">События</h3><p class="metric-subtext">Событий пока нет</p></div>`;
    }
    const rows = selectedEvents.slice(0, 15).map((e) => `
      <div class="servers-event-row severity-${escapeHTML(e.severity)}">
        <span>${formatEventType(e.type)}</span>
        <span class="servers-event-meta">${e.resolved_at ? 'resolved' : 'active'} · ${escapeHTML(e.created_at?.slice(0, 16).replace('T', ' ') || '')}</span>
      </div>
    `).join('');
    return `<div class="card servers-card span-12"><h3 class="finance-section-title">События</h3>${rows}</div>`;
  }

  /* ─── Handlers ─── */
  function goToList() {
    stopPolling();
    closeModal();
    agentMsg = '';
    view = 'list';
    tokenInfo = null;
    addForm = { name: '', address: '' };
    addError = '';
    selectedServer = null;
    selectedServerId = null;
    render();
    loadServers();
    startListPolling();
  }

  function openAddServer() {
    stopPolling();
    view = 'add';
    tokenInfo = null;
    addForm = { name: '', address: '' };
    addError = '';
    render();
  }

  async function submitAddServer() {
    const name = document.getElementById('servers-add-name')?.value.trim() || '';
    const address = document.getElementById('servers-add-address')?.value.trim() || '';
    if (!name) { addError = 'Укажите название сервера'; render(); return; }

    addSaving = true;
    addError = '';
    render();

    try {
      const resp = await apiRequest('/api/v1/servers', 'POST', { name, address });
      const server = resp.data.server;
      const token = resp.data.registration_token;
      tokenInfo = { ...token, name: server.name };
      addSaving = false;
      render();
      startTokenCountdown();
    } catch (e) {
      addSaving = false;
      addError = e.message;
      render();
    }
  }

  function startTokenCountdown() {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      if (view === 'add' && tokenInfo) render();
      else clearInterval(countdownTimer);
    }, 1000);
  }

  async function regenerateTokenFor(serverId) {
    try {
      const resp = await apiRequest(`/api/v1/servers/${serverId}/registration-token`, 'POST');
      const server = servers.find((s) => s.id === serverId) || selectedServer;
      tokenInfo = { ...resp.data, name: server?.name || '' };
      view = 'add';
      stopPolling();
      render();
      startTokenCountdown();
    } catch (e) {
      error = e.message;
      render();
    }
  }

  function copyInstallCommand() {
    const text = document.getElementById('servers-install-command')?.textContent || '';
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  function openServer(serverId) {
    stopPolling();
    closeModal();
    agentMsg = '';
    view = 'detail';
    selectedServerId = serverId;
    selectedServer = null;
    render();
    loadServerDetail(serverId);
    startDetailPolling();
  }

  async function deleteServer() {
    if (!selectedServerId) return;
    if (!window.confirm('Удалить этот сервер? Действие необратимо.')) return;
    try {
      await apiRequest(`/api/v1/servers/${selectedServerId}`, 'DELETE');
      goToList();
    } catch (e) {
      error = e.message;
      render();
    }
  }

  /* ─── Init ─── */
  function init(containerId) {
    const container = document.getElementById(containerId);
    if (!container) {
      console.warn('[ServersModule] Container not found:', containerId);
      return;
    }

    container.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === 'toggle-problems') {
        event.preventDefault();
        problemsOpen = !problemsOpen;
        const list = container.querySelector('#servers-problems-list');
        if (list) list.hidden = !problemsOpen;
        btn.setAttribute('aria-expanded', String(problemsOpen));
        btn.querySelector('.servers-chevron')?.classList.toggle('is-open', problemsOpen);
        return;
      }
      if (action === 'open-add-server') { event.preventDefault(); openAddServer(); return; }
      if (action === 'back-to-list') { event.preventDefault(); goToList(); return; }
      if (action === 'submit-add-server') { event.preventDefault(); submitAddServer(); return; }
      if (action === 'copy-install-command') { event.preventDefault(); copyInstallCommand(); return; }
      if (action === 'regenerate-token') { event.preventDefault(); regenerateTokenFor(tokenInfo.server_id); return; }
      if (action === 'regenerate-token-for') { event.preventDefault(); regenerateTokenFor(btn.dataset.serverId); return; }
      if (action === 'delete-server') { event.preventDefault(); deleteServer(); return; }
      if (action === 'update-agent') { event.preventDefault(); requestAgentUpdate(); return; }
      if (action === 'update-all-agents') { event.preventDefault(); requestAllAgentUpdates(); return; }
      if (action === 'agent-settings') { event.preventDefault(); openAgentSettings(); return; }

      const card = event.target.closest('[data-action="open-server"]');
      if (card) { event.preventDefault(); openServer(card.dataset.serverId); return; }
    });

    view = 'list';
    loadServers();
    startListPolling();
  }

  return { init, reload: () => loadServers(), openServer };
})();
