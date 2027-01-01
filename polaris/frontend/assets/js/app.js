(() => {
  const tg = window.Telegram?.WebApp;
  tg?.ready?.();

  /* ─── Platform detection ─── */
  const platform = tg?.platform || 'unknown';
  // Мобильным считаем только по платформе Telegram (android/ios). Ширина окна не в счёт:
  // узкое окно Telegram Desktop не должно раскрываться на весь экран.
  const isMobile = /^(android|ios)/i.test(platform);
  const isDesktop = !isMobile && !/^web/i.test(platform);
  const isWeb = !isMobile && /^web/i.test(platform);
  const isFullscreen = tg?.isFullscreen || false;
  const isWailsAndroid = typeof window.wails?.invokeAsync === 'function';

  if (isWailsAndroid) {
    document.body.classList.add('wails-android');
  }

  if (isMobile) {
    document.body.classList.add('tg-mobile');
    // Не даём Telegram сворачивать/растягивать мини-приложение свайпом вниз
    tg?.disableVerticalSwipes?.();
    // На телефоне раскрываем на весь экран с небольшой задержкой
    setTimeout(() => {
      tg?.expand?.();
      // Пробуем полноэкранный режим если поддерживается
      try {
        const result = tg?.requestFullscreen?.();
        result?.catch?.(() => {});
      } catch (_) {
        // полноэкранный режим недоступен — остаёмся в раскрытом виде
      }
    }, 300);
  }
  if (isDesktop) {
    document.body.classList.add('tg-desktop');
  }
  // Клиент с мышью (компьютер): узкое окно не переключает интерфейс на «телефонный» вариант,
  // где меню открывается только свайпом
  if (!isMobile && window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
    document.body.classList.add('desktop-ui');
  }
  if (isWeb) {
    document.body.classList.add('tg-web');
  }
  if (isFullscreen) {
    document.body.classList.add('tg-fullscreen');
  }

  const params = new URLSearchParams(window.location.search);
  const tokenFromUrl = params.get('token') || '';
  const tokenStorageKey = 'polaris_update_token';
  const authRequestTimeoutMs = 15000;
  const forgeEmbed = params.get('forge_embed') === '1';
  const forgeEmbedNonce = params.get('forge_nonce') || '';
  let apiDeviceId = forgeEmbed ? sessionStorage.getItem('polaris_embed_device_id') || '' : '';
  if (forgeEmbed && !apiDeviceId) sessionStorage.removeItem('polaris_embed_token');
  if (forgeEmbed) {
    document.body.classList.add('forge-embedded');
  }
  if (tokenFromUrl && !forgeEmbed) {
    localStorage.setItem(tokenStorageKey, tokenFromUrl);
  }
  let apiToken = forgeEmbed
    ? (apiDeviceId ? sessionStorage.getItem('polaris_embed_token') || '' : '')
    : tokenFromUrl || localStorage.getItem(tokenStorageKey) || '';
  if (forgeEmbed && forgeEmbedNonce && window.parent !== window) {
    window.addEventListener('message', (event) => {
      if (event.source !== window.parent) return;
      const message = event.data;
      if (message?.type === 'polaris-forge-navigate' && message.nonce === forgeEmbedNonce && typeof message.route === 'string') {
        const allowedRoutes = new Set(['attention', 'tasks', 'calendar', 'servers', 'finance', 'email', 'athena', 'home', 'files', 'storage', 'story', 'meme', 'settings']);
        if (allowedRoutes.has(message.route) && state.authenticated && visibleNavItems().some((item) => item.id === message.route)) {
          setView(message.route);
        }
        return;
      }
      if (!message || message.type !== 'polaris-forge-device-auth' || message.nonce !== forgeEmbedNonce
        || typeof message.deviceId !== 'string' || !message.deviceId
        || typeof message.token !== 'string' || !message.token) return;
      apiDeviceId = message.deviceId;
      apiToken = message.token;
      sessionStorage.setItem('polaris_embed_device_id', message.deviceId);
      sessionStorage.setItem('polaris_embed_token', message.token);
      void bootstrap().then(() => {
        const response = state.authenticated
          ? { type: 'polaris-forge-device-auth-ready', nonce: forgeEmbedNonce }
          : {
              type: 'polaris-forge-device-auth-failed',
              nonce: forgeEmbedNonce,
              status: state.authErrorStatus,
              reason: state.authMessage,
            };
        event.source.postMessage(response, '*');
      });
    });
    window.addEventListener('pagehide', () => {
      sessionStorage.removeItem('polaris_embed_token');
      sessionStorage.removeItem('polaris_embed_device_id');
    });
  }

  const elements = {
    authStatus: document.getElementById('auth-status'),
    currentViewLabel: document.getElementById('current-view-label'),
    topbarTitle: document.getElementById('topbar-title'),
    topbarSubtitle: document.getElementById('topbar-subtitle'),
    mainContent: document.getElementById('main-content'),
    drawer: document.getElementById('drawer'),
    drawerNav: document.getElementById('drawer-nav'),
    drawerToggle: document.getElementById('drawer-toggle'),
    brandButton: document.getElementById('brand-button'),
    searchToggle: document.getElementById('search-toggle'),
    searchCapsule: document.getElementById('search-capsule'),
    searchOverlay: document.getElementById('search-overlay'),
    searchInput: document.getElementById('search-input'),
    searchHints: document.getElementById('search-hints'),
    searchResults: document.getElementById('search-results'),
    backdrop: document.getElementById('backdrop'),
  };

  const ICONS = {
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>',
    menu:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"></path></svg>',
    close:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>',
    upload: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"></path></svg>',
    filePlus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7M13 3v5h5M13 3l5 5M17 14v7M13.5 17.5h7"></path></svg>',
    folderPlus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2M3 7v10a2 2 0 0 0 2 2h6M17 14v7M13.5 17.5h7"></path></svg>',
    search:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>',
    star:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.6 5.4 6 .9-4.3 4.2 1 6-5.3-2.8-5.3 2.8 1-6-4.3-4.2 6-.9L12 3z"></path></svg>',
    tasks:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="3"></rect><path d="M8 9h8M8 13h5"></path></svg>',
    calendar:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="16" height="14" rx="2"></rect><path d="M8 4v3M16 4v3M4 10h16"></path></svg>',
    servers:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="6" rx="2"></rect><rect x="4" y="14" width="16" height="6" rx="2"></rect><path d="M8 7h.01M8 17h.01"></path></svg>',
    finance:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h10a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3Z"></path><path d="M12 8v8M9 11.5c0-1 .9-1.5 2.3-1.5h1.4c1.4 0 2.3.5 2.3 1.5S14.1 13 12.8 13h-1.6C9.9 13 9 13.5 9 14.5s.9 1.5 2.3 1.5h1.4c1.4 0 2.3-.5 2.3-1.5"></path></svg>',
    mail:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="m4 7 8 6 8-6"></path></svg>',
    athena:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 12 2-4 2 4 4 2-4 2-2 4-2-4-4-2z"></path><path d="m17 6 .8 1.8L20 9l-2.2.6L17 11l-.8-1.4L14 9l2.2-1.2z"></path></svg>',
    home:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.5 12 4l8 7.5V20a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"></path></svg>',
    image:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><circle cx="9" cy="10" r="1.6"></circle><path d="m4 18 5-5 4 4 3-3 4 4"></path></svg>',
    book:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z"></path><path d="M4 5.5v14A2.5 2.5 0 0 1 6.5 17H20M8 7h8M8 11h7"></path></svg>',
    folder:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"></path></svg>',
    database:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="6" rx="7" ry="3"></ellipse><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"></path><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"></path></svg>',
    settings:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4h4l.7 2.1 2.2 1 2.1-.5 2 3.5-1.5 1.6v2l1.5 1.6-2 3.5-2.1-.5-2.2 1L14 20h-4l-.7-2.1-2.2-1-2.1.5-2-3.5 1.5-1.6v-2L2 9.7l2-3.5 2.1.5 2.2-1L10 4z"></path><circle cx="12" cy="12" r="3"></circle></svg>',
    update:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 0 1-13.4 5.9"></path><path d="M4 12a8 8 0 0 1 13.4-5.9"></path><path d="m14 4.5 3.5 2-.5-4"></path><path d="m10 19.5-3.5-2 .5 4"></path></svg>',
    restart:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 7.5A7 7 0 1 1 6 12"></path><path d="M7 4v4h4"></path></svg>',
    monitor:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M8 20h8M12 16v4"></path></svg>',
    external:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5"></path><path d="M10 14 19 5"></path><path d="M19 14v5H5V5h5"></path></svg>',
    spark:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 1.8 5.2L19 9l-5.2 1.8L12 16l-1.8-5.2L5 9l5.2-1.8L12 2z"></path><path d="m18.5 14 1.1 3.2L23 18.3l-3.4 1.1L18.5 23l-1.1-3.6L14 18.3l3.4-1.1z"></path></svg>',
    chevron:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"></path></svg>',
  };

  const NAV_ITEMS = [
    { id: 'attention', label: 'Главная', subtitle: 'Сводка на сегодня', icon: 'star' },
    { id: 'tasks', label: 'Задачи', subtitle: 'Дела и быстрые действия', icon: 'tasks' },
    { id: 'calendar', label: 'Календарь', subtitle: 'Задачи, события и платежи', icon: 'calendar' },
    { id: 'servers', label: 'Серверы', subtitle: 'Инфраструктура', icon: 'servers' },
    { id: 'finance', label: 'Финансы', subtitle: 'То, что требует оплаты', icon: 'finance' },
    { id: 'email', label: 'Почта', subtitle: 'Почта из всех ящиков', icon: 'mail' },
    { id: 'athena', label: 'Athena', subtitle: 'Интеллектуальный помощник', icon: 'athena' },
    { id: 'home', label: 'Умный дом', subtitle: 'Home Assistant', icon: 'home' },
    { id: 'files', label: 'Файлы', subtitle: 'Папки и файлы Storage', icon: 'folder' },
    { id: 'story', label: 'Story', subtitle: 'Истории и комментарии', icon: 'book', group: 'Other' },
    { id: 'meme', label: 'Meme', subtitle: 'Картинки для inline-поиска в Telegram', icon: 'image', group: 'Other' },
    { id: 'storage', label: 'Хранилище', subtitle: 'Файлы, S3 и ключи доступа', icon: 'database', footer: true },
    { id: 'settings', label: 'Настройки', subtitle: 'Почта и обновление', icon: 'settings', footer: true },
  ];

  const SPACE_VIEWS = {
    time: ['tasks', 'calendar', 'finance', 'email'],
    infrastructure: ['servers'],
    home: ['home', 'athena'],
    files: ['files', 'storage'],
    other: ['story', 'meme'],
    overview: ['attention', 'athena'],
  };

  const state = {
    authenticated: false,
    authChecked: false, // проверка доступа завершена
    authDenied: false, // true — доступа нет (а не просто сбой связи)
    authErrorStatus: null,
    authMode: '',
    authMessage: 'Проверяю доступ…',
    isAdmin: null,
    user: null,
    currentView: 'polaris-home',
    contextBar: null,
    drawerOpen: false,
    searchOpen: false,
    searchQuery: '',
    busy: '',
    notice: null,
    update: {
      loading: false,
      loaded: false,
      data: null,
      message: '',
      error: '',
    },
  };
  let attentionFeedTimer = null;

  function attentionTarget(item) {
    const url = String(item.url || item.payload?.url || '');
    const route = url.match(/^\/(tasks|finance|servers|events|calendar)(?:[/?#]|$)/)?.[1];
    if (route === 'tasks') return 'tasks';
    if (route === 'finance') return 'finance';
    if (route === 'servers') return 'servers';
    if (route === 'events' || route === 'calendar') return 'calendar';
    if (item.source === 'servers') return 'servers';
    if (item.source === 'finance') return 'finance';
    if (item.type === 'task' || item.type === 'reminder') return 'tasks';
    if (item.type === 'payment' || item.type === 'subscription' || String(item.type || '').startsWith('payment_')) return 'finance';
    return 'calendar';
  }

  function renderAttentionFeed(feed) {
    const box = document.getElementById('attention-feed-items');
    if (!box) return;
    const items = (feed?.items || []).slice(0, 3);
    if (!items.length) {
      box.innerHTML = '<p class="attention-feed-empty">Сейчас всё спокойно</p>';
      return;
    }
    box.innerHTML = items.map((item) => {
      const urgency = ['critical', 'high'].includes(item.urgency) ? item.urgency : 'normal';
      const when = [item.due_date, item.due_time].filter(Boolean).join(' · ');
      return `<button type="button" class="attention-feed-item is-${urgency}" data-attention-view="${attentionTarget(item)}"><span class="attention-feed-mark" aria-hidden="true"></span><span class="attention-feed-copy"><strong>${escapeHTML(item.title)}</strong>${when ? `<small>${escapeHTML(when)}</small>` : item.description ? `<small>${escapeHTML(item.description)}</small>` : ''}</span><span class="attention-feed-chevron" aria-hidden="true">›</span></button>`;
    }).join('');
  }

  async function loadAttentionFeed() {
    const box = document.getElementById('attention-feed-items');
    if (!box || state.currentView !== 'polaris-home') return;
    try {
      const payload = await request('/api/attention/feed');
      if (state.currentView === 'polaris-home') renderAttentionFeed(payload.data || {});
    } catch (error) {
      if (state.currentView === 'polaris-home') {
        const current = document.getElementById('attention-feed-items');
        if (current) current.innerHTML = '<p class="attention-feed-empty">Лента внимания временно недоступна</p>';
      }
    }
  }

  function escapeHTML(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function hydrateIcons(root = document) {
    root.querySelectorAll('[data-icon]').forEach((node) => {
      const name = node.dataset.icon || 'chevron';
      node.innerHTML = ICONS[name] || ICONS.chevron;
    });
  }

  function shortSha(sha) {
    return sha ? sha.slice(0, 7) : '—';
  }

  function normalizeAuthMode(rawMode) {
    if (rawMode === 'token') return 'browser';
    if (rawMode === 'device') return 'device';
    return 'telegram';
  }

  function setAuthBanner(text, tone = '') {
    if (!elements.authStatus) return;
    elements.authStatus.textContent = text;
    elements.authStatus.classList.remove('ok', 'err', 'warn');
    if (tone) {
      elements.authStatus.classList.add(tone);
    }
  }

  // scope: 'settings' — сообщение показывается только на экране Settings
  function setNotice(text, tone = '', scope = '') {
    state.notice = text ? { text, tone, scope } : null;
    renderMain();
  }

  function getViewMeta(viewId) {
    if (viewId === 'polaris-home') return { id: viewId, label: 'Polaris', subtitle: 'Ваши пространства', icon: 'star' };
    if (viewId === 'other-space') return { id: viewId, label: 'Other', subtitle: 'Story и Meme', icon: 'image' };
    return NAV_ITEMS.find((item) => item.id === viewId) || NAV_ITEMS[0];
  }

  function visibleNavItems() {
    const home = { id: 'polaris-home', label: 'Polaris', subtitle: 'Пространства', icon: 'star' };
    if (!state.authChecked || state.isAdmin) return [home, ...NAV_ITEMS];
    if (!state.authenticated) return [];
    return [home, ...NAV_ITEMS.filter((item) => item.id === 'story')];
  }

  function updateTopbar() {
    const meta = getViewMeta(state.currentView);
    if (elements.currentViewLabel) {
      elements.currentViewLabel.textContent = meta.label;
    }
    if (elements.topbarTitle) {
      elements.topbarTitle.textContent = meta.label;
    }
    if (elements.topbarSubtitle) {
      elements.topbarSubtitle.textContent = meta.subtitle;
    }
    const capsuleText = document.getElementById('search-capsule-text');
    if (capsuleText) {
      capsuleText.textContent = meta.id === 'attention' ? 'Polaris' : meta.label;
    }
  }

  function syncOverlays() {
    if (elements.drawer) {
      elements.drawer.classList.toggle('is-open', state.drawerOpen);
      elements.drawer.setAttribute('aria-hidden', String(!state.drawerOpen));
    }
    if (elements.searchOverlay) {
      elements.searchOverlay.classList.toggle('is-open', state.searchOpen);
      elements.searchOverlay.setAttribute('aria-hidden', String(!state.searchOpen));
    }
    if (elements.searchCapsule) {
      elements.searchCapsule.classList.toggle('is-active', state.searchOpen);
      elements.searchCapsule.setAttribute('aria-expanded', String(state.searchOpen));
    }
    if (elements.backdrop) {
      elements.backdrop.hidden = !(state.drawerOpen || state.searchOpen);
    }
    document.body.classList.toggle('search-open', state.searchOpen);
    document.body.classList.toggle('drawer-open', state.drawerOpen);
    document.body.style.overflow = state.drawerOpen || state.searchOpen ? 'hidden' : '';

    /* ─── Telegram native back button ───
       Заменяет собой кастомные крестики: пока открыт поиск или drawer
       (или модалка/детали задачи из tasks.js), показываем системную
       стрелку ТГ вместо своих кнопок закрытия. Состояние ведётся через
       общий стек window.PolarisBack, чтобы не конфликтовать с tasks.js. */
    if (state.drawerOpen) {
      window.PolarisBack?.push('app-drawer', closeDrawer);
    } else {
      window.PolarisBack?.pop('app-drawer');
    }
    if (state.searchOpen) {
      window.PolarisBack?.push('app-search', closeSearch);
    } else {
      window.PolarisBack?.pop('app-search');
    }
  }

  function openDrawer() {
    return;
  }

  function closeDrawer() {
    state.drawerOpen = false;
    syncOverlays();
  }

  function toggleDrawer() {
    return;
  }

  function openSearch() {
    if (!state.authenticated) return;
    state.searchOpen = true;
    state.drawerOpen = false;
    syncOverlays();
    renderSearch();
    requestAnimationFrame(() => {
      elements.searchInput?.focus();
      elements.searchInput?.select?.();
    });
  }

  function toggleSearch() {
    if (!state.authenticated) return;
    if (state.searchOpen) {
      state.searchOpen = false;
      state.searchQuery = '';
      if (elements.searchInput) {
        elements.searchInput.value = '';
      }
      syncOverlays();
      renderSearch();
    } else {
      state.searchOpen = true;
      state.drawerOpen = false;
      syncOverlays();
      renderSearch();
      requestAnimationFrame(() => {
        elements.searchInput?.focus();
        elements.searchInput?.select?.();
      });
    }
  }

  function closeSearch() {
    state.searchOpen = false;
    state.searchQuery = '';
    if (elements.searchInput) {
      elements.searchInput.value = '';
    }
    syncOverlays();
    renderSearch();
  }

  function setView(viewId) {
    if (viewId !== 'other-space' && state.authChecked && !visibleNavItems().some((item) => item.id === viewId)) return;
    const previousView = state.currentView;
    if (previousView === 'polaris-home' && viewId !== 'polaris-home') {
      window.PolarisBack?.push('space-root', () => setView('polaris-home'));
    } else if (viewId === 'polaris-home') {
      window.PolarisBack?.pop('space-root');
    }
    state.currentView = viewId;
    renderMobileNav();
    closeDrawer();
    closeSearch();
    updateTopbar();
    renderMain();
    refreshContextBar(viewId);

    // Initialize tasks module when navigating to tasks view
    if (viewId === 'tasks' && window.TasksModule) {
      window.TasksModule.init('tasks-container');
    }

    // Initialize calendar module when navigating to calendar view
    if (viewId === 'calendar' && window.CalendarModule) {
      window.CalendarModule.init('calendar-container');
    }

    // Initialize finance module when navigating to finance view
    if (viewId === 'finance' && window.FinanceModule) {
      window.FinanceModule.init('finance-container');
    }

    // Initialize servers module when navigating to servers view
    if (viewId === 'servers' && window.ServersModule) {
      window.ServersModule.init('servers-container');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function refreshContextBar(viewId) {
    const timeViews = ['tasks', 'calendar', 'finance', 'email'];
    const infraViews = ['servers'];
    if (![...timeViews, ...infraViews].includes(viewId)) {
      state.contextBar = null;
      return;
    }
    const expectedView = viewId;
    let message = null;
    try {
      if (infraViews.includes(viewId)) {
        const payload = await request('/api/v1/servers');
        const servers = payload.servers || payload.data?.servers || [];
        const offline = servers.filter((server) => ['offline', 'error'].includes(server.status)).length;
        if (servers.length && offline) message = { text: `${servers.length - offline} из ${servers.length} серверов онлайн`, view: 'servers' };
      } else {
        const payload = await request('/api/tasks');
        const tasks = payload.tasks || payload.data?.tasks || [];
        const today = new Date();
        const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        const important = tasks.filter((task) => task.status !== 'done' && ['fire', 'important'].includes(task.priority) && task.date && task.date <= date);
        if (important.length) message = { text: `Сегодня ${important.length} ${important.length === 1 ? 'важное дело' : 'важных дел'}`, view: 'tasks' };
        if (!message && (viewId === 'calendar' || viewId === 'email')) {
          const eventsPayload = await request('/api/calendar/upcoming?days_ahead=1');
          const days = eventsPayload.upcoming || eventsPayload.data?.upcoming || [];
          const event = days.flatMap((day) => day.events || []).find((item) => item.type === 'event');
          if (event) message = { text: `Ближайшее событие: ${event.title}`, view: 'calendar' };
        }
        if (!message && viewId === 'finance') {
          const paymentPayload = await request('/api/finance/summary');
          const payment = paymentPayload.next_payment || paymentPayload.data?.next_payment;
          if (payment) message = { text: `Ближайший платёж: ${payment.name || payment.title}`, view: 'finance' };
        }
      }
    } catch (_) {
      message = null;
    }
    if (state.currentView !== expectedView) return;
    state.contextBar = message;
    renderMain();
    if (viewId === 'tasks' && window.TasksModule) window.TasksModule.init('tasks-container');
    if (viewId === 'calendar' && window.CalendarModule) window.CalendarModule.init('calendar-container');
    if (viewId === 'finance' && window.FinanceModule) window.FinanceModule.init('finance-container');
    if (viewId === 'servers' && window.ServersModule) window.ServersModule.init('servers-container');
  }

  function renderContextBar() {
    if (!state.contextBar) return '';
    return `<button type="button" class="context-bar" data-view="${escapeHTML(state.contextBar.view)}"><span class="context-bar-label">Сегодня</span><span>${escapeHTML(state.contextBar.text)}</span><span aria-hidden="true">›</span></button>`;
  }

  function toggleActionBusy(busy) {
    state.busy = busy || '';
    renderMain();
  }

  function getInitData() {
    return window.Telegram?.WebApp?.initData || '';
  }

  function headers(extra = {}) {
    const result = { 'Content-Type': 'application/json', ...extra };
    const initData = getInitData();
    if (initData) {
      result['X-Telegram-Init-Data'] = initData;
    }
    if (forgeEmbed) {
      if (apiToken && apiDeviceId) {
        result.Authorization = `Bearer ${apiToken}`;
        result['X-Polaris-Device-Id'] = apiDeviceId;
      }
    } else if (apiToken) {
      result['X-Polaris-Token'] = apiToken;
    }
    return result;
  }

  async function request(path, method = 'GET', body = undefined, timeoutMs = 0) {
    const options = { method, headers: headers(), credentials: 'same-origin' };
    const controller = timeoutMs > 0 ? new AbortController() : null;
    const timeout = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
    if (controller) options.signal = controller.signal;
    if (body !== undefined) {
      options.body = JSON.stringify(body);
    }
    try {
      const response = await fetch(path, options);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = data.detail || data.message || data.error || `HTTP ${response.status}`;
        const failure = new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
        failure.status = response.status;
        throw failure;
      }
      return data;
    } catch (error) {
      if (controller?.signal.aborted) {
        const failure = new Error(`Polaris Hub не ответил за ${Math.ceil(timeoutMs / 1000)} секунд.`);
        failure.code = 'REQUEST_TIMEOUT';
        throw failure;
      }
      throw error;
    } finally {
      if (timeout !== null) window.clearTimeout(timeout);
    }
  }

  async function validateUser() {
    const initData = getInitData();
    if (!initData && (!apiToken || (forgeEmbed && !apiDeviceId))) {
      const failure = new Error(
        'На компьютере откройте Polaris через команду /browser в Telegram-боте. Внутри Telegram Mini App запускается напрямую.'
      );
      failure.status = 401;
      throw failure;
    }

    if (initData) {
      state.authMode = 'telegram';
      return request('/api/tg/auth', 'POST', { initData }, authRequestTimeoutMs);
    }

    state.authMode = 'browser';
    return request('/api/me', 'GET', undefined, authRequestTimeoutMs);
  }

  function renderDrawer() {
    return;
    const items = visibleNavItems();
    const primary = items.filter((item) => !item.footer);
    const footer = items.filter((item) => item.footer);
    let group = '';
    const primaryMarkup = primary.map((item) => {
      const heading = item.group && item.group !== group
        ? `<div class="drawer-section-label">${escapeHTML(item.group)}</div>`
        : '';
      group = item.group || '';
      return `${heading}${drawerItemTemplate(item)}`;
    });

    elements.drawerNav.innerHTML = [
      ...primaryMarkup,
      footer.length ? '<div class="drawer-divider"></div>' : '',
      ...footer.map((item) => drawerItemTemplate(item)),
    ].join('');
    hydrateIcons(elements.drawerNav);
  }

  function drawerItemTemplate(item) {
    const active = item.id === state.currentView ? ' active' : '';
    return `
      <button class="drawer-item${active}" type="button" data-view="${escapeHTML(item.id)}">
        <span class="icon" data-icon="${escapeHTML(item.icon)}" aria-hidden="true"></span>
        <span class="drawer-item-copy">
          <span class="drawer-item-title">${escapeHTML(item.label)}</span>
          <span class="drawer-item-subtitle">${escapeHTML(item.subtitle)}</span>
        </span>
        <span class="icon" data-icon="chevron" aria-hidden="true"></span>
      </button>
    `;
  }

  function renderNotice() {
    if (!state.notice) {
      return '';
    }
    if (state.notice.scope === 'settings' && state.currentView !== 'settings') {
      return '';
    }

    const tone = state.notice.tone ? ` tone-${escapeHTML(state.notice.tone)}` : '';
    return `
      <section class="card notice-card${tone} span-12">
        <div class="notice-text">${escapeHTML(state.notice.text)}</div>
      </section>
    `;
  }

  function updateSummary() {
    if (state.update.loading) {
      return {
        title: 'Проверяю обновления',
        tone: 'primary',
        subtitle: 'Сверяю локальную и удаленную версию.',
      };
    }

    if (state.update.error) {
      return {
        title: 'Ошибка проверки',
        tone: 'error',
        subtitle: state.update.error,
      };
    }

    if (!state.update.loaded || !state.update.data) {
      return {
        title: 'Проверка еще не выполнена',
        tone: 'neutral',
        subtitle: 'Нажмите «Проверить», чтобы увидеть текущий статус.',
      };
    }

    const data = state.update.data;
    if (data.up_to_date && !data.dirty) {
      return {
        title: `Ветка ${data.branch} актуальна`,
        tone: 'success',
        subtitle: `Локальная версия совпадает с remote. SHA ${shortSha(data.local_sha)}`,
      };
    }

    if (data.up_to_date && data.dirty) {
      return {
        title: `Ветка ${data.branch} актуальна`,
        tone: 'warning',
        subtitle: `Есть локальные изменения. SHA ${shortSha(data.local_sha)}`,
      };
    }

    return {
      title: 'Доступно обновление',
      tone: 'warning',
      subtitle: `${shortSha(data.local_sha)} → ${shortSha(data.remote_sha)} · ветка ${data.branch}`,
    };
  }

  function renderHomeView() {
    return `
      ${renderNotice()}
      <div class="spaces-home">
        <section class="attention-feed" aria-labelledby="attention-feed-title"><div class="attention-feed-heading"><h2 id="attention-feed-title">Attention Feed</h2><span>Внимание</span></div><div id="attention-feed-items" class="attention-feed-items"><p class="attention-feed-empty">Загружаю важное…</p></div></section>
        <section class="space-group"><h2>Планирование</h2><div class="space-grid">
          ${spaceCard('time', 'Time Management', 'Дела, календарь, финансы и почта', 'calendar')}
          ${spaceCard('journey', 'Polaris Journey', 'Личный дневник и заметки', 'book', true)}
        </div></section>
        <section class="space-group"><h2>Система</h2><div class="space-grid">
          ${spaceCard('infrastructure', 'Infrastructure', 'Серверы и мониторинг', 'servers')}
          ${spaceCard('home', 'Умный дом и Athena', 'Home Assistant и интеллектуальный помощник', 'home')}
          ${spaceCard('files', 'Файлы и хранилище', 'Файлы, S3 и ключи доступа', 'folder')}
          ${spaceCard('settings', 'Настройки', 'Почта, агент, устройства и система', 'settings')}
        </div></section>
        <section class="space-group"><h2>Ещё</h2><div class="space-grid">
          ${spaceCard('other', 'Other', 'Story и Meme', 'image')}
        </div></section>
      </div>
    `;
  }

  function spaceCard(id, title, subtitle, icon, comingSoon = false) {
    return `<button type="button" class="space-card${comingSoon ? ' is-coming-soon' : ''}" ${comingSoon ? 'disabled' : `data-space="${id}"`}>
      <span class="space-card-icon icon" data-icon="${icon}" aria-hidden="true"></span><span class="space-card-copy"><strong>${title}</strong>${comingSoon ? '<span class="space-badge">В разработке</span>' : ''}</span>
    </button>`;
  }

  function currentSpaceViews() {
    if (state.currentView === 'other-space') return SPACE_VIEWS.other;
    const entry = Object.entries(SPACE_VIEWS).find(([, views]) => views.includes(state.currentView));
    return entry ? entry[1] : [];
  }

  function renderMobileNav() {
    const nav = document.getElementById('mobile-nav');
    if (!nav) return;
    const visible = currentSpaceViews().filter((id) => visibleNavItems().some((item) => item.id === id));
    const splitAt = Math.ceil(visible.length / 2);
    const leftViews = visible.slice(0, splitAt);
    const rightViews = visible.slice(splitAt);
    nav.hidden = !state.authenticated || state.currentView === 'polaris-home' || !visible.length;
    document.body.classList.toggle('has-mobile-nav', !nav.hidden);
    const renderItem = (viewId) => {
      const meta = getViewMeta(viewId);
      return `<button type="button" class="mobile-nav-item${viewId === state.currentView ? ' active' : ''}" data-view="${viewId}" aria-label="${escapeHTML(meta.label)}"><span class="icon" data-icon="${meta.icon}"></span><span>${escapeHTML(meta.label)}</span></button>`;
    };
    nav.innerHTML = `<div class="mobile-nav-main"><div class="mobile-nav-side">${leftViews.map(renderItem).join('')}</div><button class="mobile-nav-add" type="button" data-action="space-add" aria-label="Создать">${ICONS.plus}</button><div class="mobile-nav-side">${rightViews.map(renderItem).join('')}</div></div>`;
    hydrateIcons(nav);
  }

  function openSpace(id) {
    if (id === 'other') { setView('other-space'); return; }
    if (id === 'settings') { setView('settings'); return; }
    const first = SPACE_VIEWS[id]?.find((view) => visibleNavItems().some((item) => item.id === view));
    if (first) setView(first);
  }

  function renderOtherSpaceView() {
    const links = [
      { id: 'story', title: 'Story', icon: 'book' },
      { id: 'meme', title: 'Meme', icon: 'image' },
    ].filter((item) => visibleNavItems().some((navItem) => navItem.id === item.id));
    return `<section class="other-space">${links.map((item) => `<button type="button" class="other-space-link" data-view="${item.id}"><span class="icon" data-icon="${item.icon}"></span><span>${item.title}</span></button>`).join('')}</section>`;
  }

  function openSpaceAction() {
    if (document.querySelector('.space-action-overlay')) return;
    const actions = {
      tasks: { label: 'Новая задача', icon: 'tasks', view: 'tasks', action: 'tk-create' },
      calendar: { label: 'Новое событие', icon: 'calendar', view: 'calendar', action: 'open-add-event' },
      finance: { label: 'Новый платёж', icon: 'finance', view: 'finance', action: 'open-add-payment' },
      servers: { label: 'Добавить сервер', icon: 'servers', view: 'servers', action: 'open-add-server' },
    };
    let options;
    if (currentSpaceViews().some((id) => id === 'tasks')) {
      options = [actions.tasks, actions.calendar, actions.finance];
    } else if (currentSpaceViews().includes('servers')) {
      options = [actions.servers];
    } else if (currentSpaceViews().includes('files') && state.currentView === 'files') {
      const filesContainer = document.getElementById('files-container');
      if (filesContainer?.querySelector('#fm-fab')) {
        options = [
          { label: 'Загрузить файл', icon: 'upload', view: 'files', moduleAction: 'files:pick' },
          { label: 'Создать файл', icon: 'filePlus', view: 'files', moduleAction: 'files:new-file' },
          { label: 'Новая папка', icon: 'folderPlus', view: 'files', moduleAction: 'files:new-folder' },
          { label: 'Обновить', icon: 'update', view: 'files', moduleAction: 'files:reload' },
        ];
      } else {
        options = [{ label: 'Новый bucket', icon: 'folder', view: 'files', moduleAction: 'files:new-bucket' }];
      }
    } else if (currentSpaceViews().includes('files') && state.currentView === 'storage') {
      options = [
        { label: 'Создать bucket', icon: 'folder', view: 'storage', moduleAction: 'storage:bucket' },
        { label: 'Создать ключ', icon: 'database', view: 'storage', moduleAction: 'storage:key' },
      ];
    } else {
      options = currentSpaceViews().map((view) => ({ label: getViewMeta(view).label, icon: getViewMeta(view).icon, view }));
    }
    const overlay = document.createElement('div');
    overlay.className = 'space-action-overlay';
    const angleMap = { 1: [0], 2: [-42, 42], 3: [-58, 0, 58], 4: [-68, -23, 23, 68] };
    const angles = angleMap[Math.min(options.length, 4)] || [0];
    const choices = options.slice(0, 4).map((item, index) => {
      const angle = angles[index];
      const x = Math.sin(angle * Math.PI / 180) * 112;
      const y = -Math.cos(angle * Math.PI / 180) * 112;
      const route = item.action
        ? `data-run-action="${item.action}" data-run-view="${item.view}"`
        : item.moduleAction
          ? `data-run-module-action="${item.moduleAction}" data-run-view="${item.view}"`
          : `data-view="${item.view}"`;
      return `<button type="button" class="space-action-choice" style="--fan-x:${x}px;--fan-y:${y}px" ${route} aria-label="${escapeHTML(item.label)}"><span class="icon" data-icon="${item.icon}"></span><span class="space-action-label">${escapeHTML(item.label)}</span></button>`;
    }).join('');
    overlay.innerHTML = `<button type="button" class="space-action-backdrop" data-close-space-action aria-label="Закрыть"></button><div class="space-action-fan" role="menu" aria-label="Создать">${choices}</div>`;
    document.body.append(overlay);
    document.querySelector('.mobile-nav-add')?.classList.add('is-open');
    window.PolarisBack?.push('space-action', closeSpaceAction);
    hydrateIcons(overlay);
    requestAnimationFrame(() => overlay.classList.add('is-open'));
  }

  function closeSpaceAction() {
    document.querySelector('.space-action-overlay')?.remove();
    document.querySelector('.mobile-nav-add')?.classList.remove('is-open');
    window.PolarisBack?.pop('space-action');
  }

  function renderUpdateBlock() {
    const update = updateSummary();
    const currentTone = update.tone === 'error' ? 'error' : update.tone === 'warning' ? 'warning' : 'success';
    const actionBusy = Boolean(state.busy);

    return `
      <article class="card status-card">
        <div class="status-card-copy">
          <p class="kicker">Обновления</p>
          <h2>${escapeHTML(update.title)}</h2>
          <p>${escapeHTML(update.subtitle)}</p>
        </div>
        <div class="badge-row">
          <span class="badge ${currentTone}">${escapeHTML(state.update.loading ? 'ПРОВЕРКА' : update.tone.toUpperCase())}</span>
          <span class="badge">${escapeHTML(state.update.loaded ? 'Проверено' : 'Ожидает проверки')}</span>
        </div>
      </article>
      <div class="update-actions">
        <button class="small-button primary" type="button" data-action="check-update" ${actionBusy ? 'disabled' : ''}>
          ${state.busy === 'check' ? 'Проверяю…' : 'Проверить'}
        </button>
        <button class="small-button" type="button" data-action="run-update" ${actionBusy ? 'disabled' : ''}>
          ${state.busy === 'update' ? 'Обновляю…' : 'Обновить'}
        </button>
        <button class="small-button ghost" type="button" data-action="run-restart" ${actionBusy ? 'disabled' : ''}>
          ${state.busy === 'restart' ? 'Перезапускаю…' : 'Перезапуск'}
        </button>
      </div>
    `;
  }

  // Настройки показывают блок обновлений во вкладке «Система»
  window.PolarisUpdateUI = { render: renderUpdateBlock };

  function renderModuleView(view) {
    if (view.id === 'tasks') {
      return `
        ${renderNotice()}
        ${renderContextBar()}
        <div id="tasks-container" class="tasks-page"></div>
      `;
    }

    if (view.id === 'settings') {
      return `
        ${renderNotice()}
        <div id="settings-container" class="settings-page"></div>
      `;
    }

    if (view.id === 'storage') {
      return `
        ${renderNotice()}
        <div id="storage-container" class="storage-page"></div>
      `;
    }

    if (view.id === 'meme') {
      return `
        ${renderNotice()}
        <div id="meme-container" class="meme-page"></div>
      `;
    }

    if (view.id === 'story') {
      return `
        ${renderNotice()}
        <div id="story-container" class="story-page"></div>
      `;
    }

    if (view.id === 'files') {
      return `
        ${renderNotice()}
        <div id="files-container" class="storage-page files-page"></div>
      `;
    }

    if (view.id === 'email') {
      return `
        ${renderNotice()}
        ${renderContextBar()}
        <div id="email-container" class="email-page"></div>
      `;
    }

    if (view.id === 'calendar') {
      return `
        ${renderNotice()}
        ${renderContextBar()}
        <div id="calendar-container" class="calendar-page"></div>
      `;
    }

    if (view.id === 'finance') {
      return `
        ${renderNotice()}
        ${renderContextBar()}
        <div id="finance-container" class="finance-page"></div>
      `;
    }

    if (view.id === 'servers') {
      return `
        ${renderNotice()}
        ${renderContextBar()}
        <div id="servers-container" class="servers-page"></div>
      `;
    }

    return `
      ${renderNotice()}
      <section class="card module-card span-12">
        <p class="eyebrow">${escapeHTML(view.label)}</p>
        <h1 class="module-title">${escapeHTML(view.label)}</h1>
        <p class="module-text">${escapeHTML(view.subtitle)}. Сейчас это спокойный каркас для будущих данных и действий.</p>
        <div class="inline-actions">
          <button class="small-button primary" type="button" data-action="open-search">Открыть поиск</button>
          <button class="small-button" type="button" data-view="attention">Вернуться на главную</button>
        </div>
      </section>

      <div class="grid">
        <article class="card list-card span-8">
          <h3>Сейчас</h3>
          <div class="calm-steps">
            <div class="calm-step">
              <div>
                <strong>Контент подключается позже</strong>
                <span>Здесь появятся реальные данные для этого раздела.</span>
              </div>
              <span class="list-item-meta">scaffold</span>
            </div>
            <div class="calm-step">
              <div>
                <strong>Поиск ведет в разделы</strong>
                <span>Можно открыть этот экран через глобальный поиск.</span>
              </div>
              <span class="list-item-meta">spotlight</span>
            </div>
          </div>
        </article>

        <article class="card list-card span-4">
          <h3>Контекст</h3>
          <p class="metric-subtext">
            Минимализм, спокойствие и быстрые действия. Без лишнего шума и без перегруженных списков.
          </p>
        </article>
      </div>
    `;
  }

  function renderAccessGate() {
    if (!state.authChecked) {
      return '';
    }
    if (state.authDenied) {
      return `
        <section class="access-denied">
          <h1>Несанкционированный доступ</h1>
          <p>${escapeHTML(state.authMessage || 'У вас нет разрешения здесь находиться.')}</p>
        </section>
      `;
    }
    return `
      <section class="access-denied">
        <h1>Не удалось подключиться</h1>
        <p>${escapeHTML(state.authMessage || 'Обновите страницу через минуту.')}</p>
      </section>
    `;
  }

  function renderMain() {
    if (!elements.mainContent) {
      return;
    }

    const view = getViewMeta(state.currentView);
    elements.mainContent.innerHTML = state.authenticated
      ? state.currentView === 'polaris-home'
        ? renderHomeView()
        : state.currentView === 'other-space'
          ? renderOtherSpaceView()
        : state.currentView === 'attention'
          ? `<section class="home-important"><h2>Важное</h2><div id="home-context" class="home-context" aria-label="Важная информация"></div></section><div id="home-container" class="home-page"></div>`
          : renderModuleView(view)
      : renderAccessGate();
    if (state.currentView === 'polaris-home' && state.authenticated) {
      loadAttentionFeed();
      if (!attentionFeedTimer) attentionFeedTimer = setInterval(loadAttentionFeed, 60000);
    } else if (attentionFeedTimer) {
      clearInterval(attentionFeedTimer);
      attentionFeedTimer = null;
    }
    renderMobileNav();
    if (state.authenticated && state.currentView === 'attention') window.HomeModule?.initContext?.('home-context');

    document.body.classList.toggle('is-unauthorized', state.authChecked && !state.authenticated);

    hydrateIcons(elements.mainContent);

    // Уходим со страницы — снимаем её кнопку «Назад» и закрываем её модалки
    if (state.currentView !== 'servers') window.PolarisBack?.pop('servers-sub');
    if (state.currentView !== 'tasks') window.TasksModule?.leave?.();
    if (state.currentView !== 'email') window.EmailModule?.leave?.();
    if (state.currentView !== 'settings') window.SettingsModule?.leave?.();
    if (state.currentView !== 'storage') window.StorageModule?.leave?.();
    if (state.currentView !== 'files') window.FilesModule?.leave?.();
    if (state.currentView !== 'meme') window.MemeModule?.leave?.();
    if (state.currentView !== 'story') window.StoryModule?.leave?.();

    const mounts = {
      attention: ['HomeModule', 'home-container'],
      email: ['EmailModule', 'email-container'],
      settings: ['SettingsModule', 'settings-container'],
      storage: ['StorageModule', 'storage-container'],
      files: ['FilesModule', 'files-container'],
      meme: ['MemeModule', 'meme-container'],
      story: ['StoryModule', 'story-container'],
    };
    const mount = mounts[state.currentView];
    if (state.authenticated && mount && window[mount[0]]) {
      window[mount[0]].init(mount[1], state.isAdmin);
    }
  }

  function renderSearchHints() {
    if (!elements.searchHints) {
      return;
    }

    const hints = ['Главная', 'Tasks', 'Календарь', 'Servers', 'Finance', 'browser', 'restart'];
    elements.searchHints.innerHTML = hints
      .map(
        (hint) => `
          <button class="search-hint" type="button" data-search-query="${escapeHTML(hint)}">
            ${escapeHTML(hint)}
          </button>
        `
      )
      .join('');
  }

  function searchCatalog() {
    const browserHelpTitle = state.authMode === 'browser' ? 'Скопировать ссылку' : 'Как открыть на ПК';
    const browserHelpAction = state.authMode === 'browser' ? 'copy-current-url' : 'browser-help';

    const items = visibleNavItems().map((item) => ({
        id: `view:${item.id}`,
        kind: 'Раздел',
        title: item.label,
        subtitle: item.subtitle,
        icon: item.icon,
        keywords: [item.label, item.subtitle, item.id],
        run: () => setView(item.id),
        pinned: item.id === 'attention' || item.id === 'settings' || item.id === 'story',
      }));
    if (state.isAdmin) items.push(
      {
        id: 'action:check-update',
        kind: 'Действие',
        title: 'Проверить обновления',
        subtitle: '/status',
        icon: 'update',
        keywords: ['update', 'status', 'check', 'version'],
        run: () => checkUpdate(),
        pinned: true,
      },
      {
        id: 'action:run-update',
        kind: 'Действие',
        title: 'Обновить Polaris',
        subtitle: '/update',
        icon: 'update',
        keywords: ['update', 'apply', 'git', 'refresh'],
        run: () => runUpdate(),
        pinned: true,
      },
    );
    if (state.isAdmin) items.push({
      id: 'action:restart',
      kind: 'Действие',
      title: 'Перезапуск сервиса',
      subtitle: '/restart',
      icon: 'restart',
      keywords: ['restart', 'service', 'reboot', 'systemd'],
      run: () => runRestart(),
      pinned: true,
    });
    items.push(
      {
        id: 'action:open-search',
        kind: 'Действие',
        title: 'Глобальный поиск',
        subtitle: 'Разделы и действия',
        icon: 'search',
        keywords: ['search', 'command', 'palette', 'spotlight', 'raycast'],
        run: () => openSearch(),
        pinned: true,
      },
      {
        id: 'action:browser-help',
        kind: 'Действие',
        title: browserHelpTitle,
        subtitle: state.authMode === 'browser' ? 'Скопировать текущую ссылку.' : 'Подсказка для доступа с компьютера.',
        icon: state.authMode === 'browser' ? 'external' : 'monitor',
        keywords: ['browser', 'desktop', 'token', 'pc', 'computer', 'access'],
        run: () => handleAction(browserHelpAction),
        pinned: true,
      },
    );
    return items;
  }

  function renderSearch() {
    if (!state.searchOpen || !elements.searchResults) {
      return;
    }

    renderSearchHints();

    const query = state.searchQuery.trim().toLowerCase();
    const items = searchCatalog()
      .map((item) => ({
        ...item,
        haystack: [item.title, item.subtitle, ...(item.keywords || [])].join(' ').toLowerCase(),
      }))
      .filter((item) => {
        if (!query) {
          return item.pinned;
        }
        return item.haystack.includes(query);
      })
      .sort((left, right) => {
        if (!query) {
          return Number(right.pinned) - Number(left.pinned);
        }
        const leftStarts = left.title.toLowerCase().startsWith(query) ? 1 : 0;
        const rightStarts = right.title.toLowerCase().startsWith(query) ? 1 : 0;
        if (leftStarts !== rightStarts) {
          return rightStarts - leftStarts;
        }
        return left.title.localeCompare(right.title, 'ru');
      });

    if (!items.length) {
      elements.searchResults.innerHTML = `
        <div class="card list-card">
          <h3>Ничего не найдено</h3>
          <p class="metric-subtext">Попробуйте Главная, update, browser, restart или WEBAPP_URL</p>
        </div>
      `;
      hydrateIcons(elements.searchResults);
      return;
    }

    elements.searchResults.innerHTML = items
      .map(
        (item) => `
          <button class="search-item" type="button" data-result-id="${escapeHTML(item.id)}">
            <div class="search-item-top">
              <span class="icon" data-icon="${escapeHTML(item.icon)}" aria-hidden="true"></span>
              <span class="search-item-title">${escapeHTML(item.title)}</span>
              <span class="search-item-kind">${escapeHTML(item.kind)}</span>
            </div>
            <div class="search-item-subtitle">${escapeHTML(item.subtitle)}</div>
          </button>
        `
      )
      .join('');

    hydrateIcons(elements.searchResults);
  }

  function renderShell() {
    updateTopbar();
    renderDrawer();
    renderMain();
    renderSearch();
    syncOverlays();
  }

  async function loadUpdateStatus() {
    toggleActionBusy('check');
    try {
      const payload = await request('/api/update/status');
      state.update.loading = false;
      state.update.loaded = true;
      state.update.data = payload.data || null;
      state.update.message = payload.message || '';
      state.update.error = '';
      const tone =
        payload.data?.up_to_date && !payload.data?.dirty
          ? 'success'
          : payload.data?.dirty || payload.data?.up_to_date === false
            ? 'warning'
            : 'success';
      if (tone === 'success') {
        setNotice('');
      } else {
        setNotice(payload.message || 'Статус обновлений получен.', tone, 'settings');
      }
    } catch (error) {
      state.update.loading = false;
      state.update.loaded = true;
      state.update.error = error.message;
      state.update.message = '';
      setNotice(`Ошибка проверки: ${error.message}`, 'error', 'settings');
    } finally {
      state.busy = '';
      renderShell();
    }
  }

  async function checkUpdate() {
    state.update.loading = true;
    renderShell();
    if (state.isAdmin) await loadUpdateStatus();
  }

  async function runUpdate() {
    const ok = window.confirm(
      'Обновить Polaris из git-ветки? Локальные изменения на сервере будут сброшены.'
    );
    if (!ok) {
      return;
    }

    // Экран обновления закрывает интерфейс сразу и сам перезагружает страницу, когда сервис поднимется
    window.PolarisRestart.show('Обновляю Polaris…', {
      sub: 'Скачиваю изменения и перезапускаю сервис. Страница загрузится сама.',
      hold: true,
    });
    toggleActionBusy('update');
    try {
      const payload = await request('/api/update', 'POST');
      if (payload.data?.restarted) {
        // сервис перезапускается — экран остаётся и перезагрузит страницу, когда сервер ответит
        window.PolarisRestart.release('Обновлено, перезапускаю сервис…');
        tg?.HapticFeedback?.notificationOccurred?.('success');
        return;
      }
      // перезапуска не было (уже актуально или нужен ручной перезапуск) — показываем результат
      window.PolarisRestart.hide();
      setNotice(payload.message || 'Обновление выполнено.', 'success', 'settings');
      tg?.HapticFeedback?.notificationOccurred?.('success');
      await loadUpdateStatus();
    } catch (error) {
      if (isConnectionDrop(error)) {
        // Обновление перезапускает сервис — соединение обрывается само. Это не ошибка.
        window.PolarisRestart.release('Сервис перезапускается…');
      } else {
        window.PolarisRestart.hide();
        setNotice(`Ошибка обновления: ${error.message}`, 'error', 'settings');
        tg?.HapticFeedback?.notificationOccurred?.('error');
      }
    } finally {
      state.busy = '';
      renderShell();
    }
  }

  function isConnectionDrop(error) {
    return error instanceof TypeError || /Failed to fetch|Load failed|NetworkError|disconnected/i.test(String(error?.message || ''));
  }

  async function waitForService(timeoutMs = 45000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      try {
        await request('/api/update/status');
        return true;
      } catch (_) {
        // сервис ещё поднимается
      }
    }
    return false;
  }

  async function runRestart() {
    const ok = window.confirm('Клоун, ты уверен что это хочешь?');
    if (!ok) {
      return;
    }

    toggleActionBusy('restart');
    try {
      await request('/api/restart', 'POST');
      window.PolarisRestart.show('Идёт перезапуск Polaris…');
    } catch (error) {
      if (isConnectionDrop(error)) {
        // сервис успел упасть до ответа — это и есть перезапуск
        window.PolarisRestart.show('Идёт перезапуск Polaris…');
      } else {
        setNotice(`Ошибка перезапуска: ${error.message}`, 'error');
        tg?.HapticFeedback?.notificationOccurred?.('error');
      }
    } finally {
      state.busy = '';
      renderShell();
    }
  }

  async function copyCurrentUrl() {
    if (!apiToken) {
      setNotice('Сначала откройте этот экран через /browser в Telegram-боте.', 'warning');
      return;
    }

    try {
      await navigator.clipboard.writeText(window.location.href);
      setNotice('Ссылка скопирована в буфер обмена.', 'success');
    } catch (error) {
      setNotice(`Не удалось скопировать ссылку: ${error.message}`, 'warning');
    }
  }

  function browserHelp() {
    setNotice('Для компьютера используйте /browser в Telegram-боте. Так Polaris откроется через token без initData.', 'warning');
  }

  function handleAction(action) {
    switch (action) {
      case 'open-search':
        openSearch();
        break;
      case 'email-refresh':
        window.EmailModule?.reload();
        break;
      case 'check-update':
        checkUpdate();
        break;
      case 'run-update':
        runUpdate();
        break;
      case 'run-restart':
        runRestart();
        break;
      case 'copy-current-url':
        copyCurrentUrl();
        break;
      case 'browser-help':
        browserHelp();
        break;
      default:
        break;
    }
  }

  function executeSearchResult(resultId) {
    const item = searchCatalog().find((entry) => entry.id === resultId);
    if (!item) {
      return;
    }
    closeSearch();
    item.run();
  }

  // Ссылка из уведомления: t.me/<бот>/<приложение>?startapp=<путь> (или ?go=<путь> в браузере)
  function readDeepLink() {
    const raw = tg?.initDataUnsafe?.start_param || new URLSearchParams(window.location.search).get('go') || '';
    if (!raw) return '';
    if (raw.startsWith('/')) return raw;
    try {
      const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch (e) {
      return '';
    }
  }

  // Открывает нужный раздел и конкретную запись: /finance#payment-<id>, /servers/<id>, /tasks#<id>, /events#<id>
  function openDeepLink() {
    const path = readDeepLink();
    if (!path) return;
    const [route, fragment = ''] = path.split('#');
    const [section, ...rest] = route.split('/').filter(Boolean);
    const view = section === 'events' ? 'calendar' : section;
    if (!visibleNavItems().some((item) => item.id === view)) return;

    setView(view);
    // модуль раздела создаётся при отрисовке — открываем запись следующим тактом
    setTimeout(() => {
      if (view === 'tasks' && fragment) window.TasksModule?.openDetail?.(fragment);
      else if (view === 'finance' && fragment) window.FinanceModule?.openPayment?.(fragment.replace(/^(payment|subscription)-/, ''));
      else if (view === 'servers' && rest[0]) window.ServersModule?.openServer?.(rest[0]);
    }, 0);
  }

  async function bootstrap() {
    hydrateIcons(document);
    renderShell();

    try {
      const payload = await validateUser();
      state.authenticated = true;
      state.authChecked = true;
      state.authErrorStatus = null;
      state.isAdmin = payload.data?.is_admin === true;
      if (!state.isAdmin) state.currentView = 'polaris-home';
      state.authMode = normalizeAuthMode(payload.data?.auth || state.authMode);
      state.user = payload.user || payload.data || null;
      state.authMessage = payload.message || 'Доступ разрешен.';
      setAuthBanner(
        `Доступ: ${state.authMode === 'browser' ? 'browser token' : state.authMode === 'device' ? 'зарегистрированное устройство' : 'Telegram initData'} · ${
          state.user?.display_name || state.user?.first_name || state.user?.username || 'admin'
        }`,
        'ok'
      );
      renderShell();
      await loadUpdateStatus();
      openDeepLink();
    } catch (error) {
      state.authenticated = false;
      state.authChecked = true;
      state.isAdmin = false;
      state.authErrorStatus = Number.isInteger(error.status) ? error.status : null;
      state.authDenied = error.status === 401 || error.status === 403;
      state.authMessage = error.message || 'Неизвестная ошибка подключения к Polaris Hub.';
      setAuthBanner('', '');
      renderShell();
    }
  }

  // Search capsule works as a toggle: opens and closes the search overlay
  elements.searchCapsule?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleSearch();
  });

  document.addEventListener('click', (event) => {
    const attentionItem = event.target.closest('[data-attention-view]');
    if (attentionItem) { setView(attentionItem.dataset.attentionView); return; }
    const spaceButton = event.target.closest('[data-space]');
    if (spaceButton) { openSpace(spaceButton.dataset.space); return; }
    if (event.target.closest('[data-action="space-add"]')) { openSpaceAction(); return; }
    const runAction = event.target.closest('[data-run-action]');
    if (runAction) {
      const action = runAction.dataset.runAction;
      const view = runAction.dataset.runView;
      closeSpaceAction();
      if (state.currentView !== view) setView(view);
      setTimeout(() => document.querySelector(`#${view}-container [data-action="${action}"]`)?.click(), 0);
      return;
    }
    const runModuleAction = event.target.closest('[data-run-module-action]');
    if (runModuleAction) {
      const [moduleId, action] = runModuleAction.dataset.runModuleAction.split(':');
      const view = runModuleAction.dataset.runView;
      closeSpaceAction();
      if (state.currentView !== view) setView(view);
      if (moduleId === 'files') window.FilesModule?.runFabAction?.(action);
      else if (moduleId === 'storage' && action === 'bucket') window.StorageModule?.openCreateBucket?.();
      else if (moduleId === 'storage' && action === 'key') window.StorageModule?.openCreateKey?.();
      return;
    }
    if (event.target.closest('[data-close-space-action]')) {
      closeSpaceAction();
      return;
    }
    const viewButton = event.target.closest('[data-view]');
    if (viewButton) {
      if (viewButton.closest('.space-action-overlay')) {
        closeSpaceAction();
      }
      setView(viewButton.dataset.view);
      return;
    }

    const actionButton = event.target.closest('[data-action]');
    if (actionButton) {
      handleAction(actionButton.dataset.action);
      return;
    }

    const resultButton = event.target.closest('[data-result-id]');
    if (resultButton) {
      executeSearchResult(resultButton.dataset.resultId);
      return;
    }

    const queryButton = event.target.closest('[data-search-query]');
    if (queryButton) {
      state.searchQuery = queryButton.dataset.searchQuery || '';
      if (elements.searchInput) {
        elements.searchInput.value = state.searchQuery;
      }
      renderSearch();
    }
  });

    elements.drawerToggle?.addEventListener('click', toggleDrawer);
  elements.brandButton?.addEventListener('click', openSearch);
  elements.searchToggle?.addEventListener('click', openSearch);
  // Search capsule toggle handled in document click handler below

  elements.backdrop?.addEventListener('click', () => {
    closeDrawer();
    closeSearch();
  });

  elements.searchInput?.addEventListener('input', (event) => {
    state.searchQuery = event.target.value || '';
    renderSearch();
  });

  elements.searchInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeSearch();
      return;
    }
    if (event.key === 'Enter') {
      const firstResult = elements.searchResults?.querySelector('[data-result-id]');
      if (firstResult) {
        executeSearchResult(firstResult.dataset.resultId);
      }
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (state.searchOpen) {
        closeSearch();
        return;
      }
      if (state.drawerOpen) {
        closeDrawer();
        return;
      }
    }

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openSearch();
      return;
    }

    if (
      event.key === '/' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      document.activeElement !== elements.searchInput
    ) {
      event.preventDefault();
      openSearch();
    }
  });

  /* ─── Swipe-to-open drawer ─── */
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swiping = false;
  const SWIPE_EDGE = 28;
  const SWIPE_THRESHOLD = 60;

  function isNearLeftEdge(x) {
    return x <= SWIPE_EDGE;
  }

  function isHorizontalSwipe(dx, dy) {
    return Math.abs(dx) > Math.abs(dy) * 1.2;
  }

  document.addEventListener('touchstart', (event) => {
    if (state.drawerOpen || state.searchOpen) return;
    const touch = event.touches[0];
    if (!isNearLeftEdge(touch.clientX)) return;
    swipeStartX = touch.clientX;
    swipeStartY = touch.clientY;
    swiping = true;
  }, { passive: true });

  document.addEventListener('touchmove', (event) => {
    if (!swiping || state.drawerOpen) return;
    const touch = event.touches[0];
    const dx = touch.clientX - swipeStartX;
    const dy = touch.clientY - swipeStartY;
    if (!isHorizontalSwipe(dx, dy)) {
      swiping = false;
      return;
    }
    if (dx > SWIPE_THRESHOLD) {
      openDrawer();
      swiping = false;
    }
  }, { passive: true });

  document.addEventListener('touchend', () => {
    swiping = false;
  });

  const awaitingForgeDeviceAuth = forgeEmbed && forgeEmbedNonce && window.parent !== window;
  if (!awaitingForgeDeviceAuth) {
    bootstrap();
  }
})();
