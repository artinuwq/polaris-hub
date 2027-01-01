/* ─── Calendar Module ───
   Клиентский модуль календаря. Работает с единой моделью событий,
   полученной с /api/calendar. Не хранит собственных данных — только
   отображает. Поддерживает view: month (будущие: week, day, timeline). */
window.CalendarModule = (() => {
  'use strict';

  /* ─── Icons ─── */
  const ICONS = {
    today: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12h0.01M12 7v5a5 5 0 0 1 5 5M12 2a9.85 9.85 0 0 1 3.25.53M4 12a8 8 0 1 1 16 0 8 8 0 0 1-16 0Z"></path></svg>',
    chevronLeft: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"></path></svg>',
    chevronRight: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"></path></svg>',
    calendar: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="16" height="14" rx="2"></rect><path d="M8 4v3M16 4v3M4 10h16"></path></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 3"></path></svg>',
    tag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7l9 9-7 7-9-9V4z"></path><circle cx="8" cy="8" r="1.5" fill="currentColor"></circle></svg>',
    alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2L3 14h7.5l.5 5 7-11.5L13 2z"></path></svg>',
    list: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="3"></rect><path d="M8 9h8M8 13h5"></path></svg>',
    external: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v5"></path><path d="M10 14 19 5"></path><path d="M19 14v5H5V5h5"></path></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>',
  };

  const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const MONTH_NAMES = [
    'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
    'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
  ];

  /* ─── State ─── */
  let currentYear = new Date().getFullYear();
  let currentMonth = new Date().getMonth() + 1; // 1-based
  let selectedDate = null; // "YYYY-MM-DD" or null
  let events = []; // все события на текущий месяц / день
  let markers = {}; // {"YYYY-MM-DD": ["task", "reminder", ...]}
  let loading = false;
  let error = '';
  let currentView = 'month'; // "month" | "day" | "week"
  let initialized = false;
  let weekAnchor = null; // "YYYY-MM-DD" — любой день недели, которая сейчас показана
  let weekDays = []; // [{date, events}, ...] для недельного вида
  let modalOpen = false;
  let modalSaving = false;
  let modalError = '';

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
      const name = node.dataset.icon || 'chevronRight';
      node.innerHTML = ICONS[name] || ICONS.chevronRight;
    });
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function pad(num) {
    return String(num).padStart(2, '0');
  }

  function daysInMonth(year, month) {
    return new Date(year, month, 0).getDate();
  }

  function firstDayOfWeek(year, month) {
    // 0 = Sunday (Вс), 1 = Monday (Пн)
    return new Date(year, month - 1, 1).getDay();
  }

  function formatDateFull(dateStr) {
    if (!dateStr) return ' — ';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return ' — ';
    const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
    const weekdays = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
    return `${weekdays[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  }

  function formatTime(timeStr) {
    return timeStr ? timeStr.slice(0, 5) : '';
  }

  function getInitData() {
    return window.Telegram?.WebApp?.initData || '';
  }

  function requestHeaders() {
    const h = { 'Content-Type': 'application/json' };
    const initData = getInitData();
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

  /* ─── Data Loading ─── */
  async function loadMonth(year, month) {
    if (currentView !== 'month') return;
    loading = true;
    error = '';
    render();

    try {
      const [eventsResp, markersResp] = await Promise.all([
        apiRequest(`/api/calendar/month?year=${year}&month=${month}`),
        apiRequest(`/api/calendar/markers?year=${year}&month=${month}`),
      ]);

      events = eventsResp.data?.events || [];
      markers = markersResp.data?.markers || {};
    } catch (e) {
      error = e.message;
      events = [];
      markers = {};
    }

    loading = false;
    render();
  }

  let daySeq = 0;

  // Обновляет только карточку выбранного дня и подсветку в сетке, не трогая остальную страницу
  function patchDayDetail() {
    const card = document.querySelector('.calendar-day-detail-card');
    if (!card) return false;
    document.querySelectorAll('.calendar-month .calendar-day.selected').forEach((el) => el.classList.remove('selected'));
    if (selectedDate) {
      document.querySelector(`.calendar-month .calendar-day[data-date="${selectedDate}"]`)?.classList.add('selected');
    }
    const tpl = document.createElement('template');
    tpl.innerHTML = renderDayDetailCard().trim();
    const next = tpl.content.firstElementChild;
    if (!next) return false;
    card.replaceWith(next);
    hydrateIcons(next);
    return true;
  }

  async function loadDay(dateStr) {
    if (!dateStr) return;
    const seq = ++daySeq;
    // Карточка дня уже на экране — обновляем её на месте, без «мигания» всей страницы
    const silent = Boolean(document.querySelector('.calendar-day-detail-card')) && currentView !== 'week';
    if (silent) {
      document.querySelectorAll('.calendar-month .calendar-day.selected').forEach((el) => el.classList.remove('selected'));
      document.querySelector(`.calendar-month .calendar-day[data-date="${dateStr}"]`)?.classList.add('selected');
    } else {
      loading = true;
      error = '';
      render();
    }

    let nextEvents = [];
    let nextError = '';
    try {
      const resp = await apiRequest(`/api/calendar/day?date=${dateStr}`);
      nextEvents = resp.data?.events || [];
    } catch (e) {
      nextError = e.message;
    }
    if (seq !== daySeq) return; // пришёл более свежий запрос

    events = nextEvents;
    error = nextError;
    loading = false;
    if (!(silent && patchDayDetail())) render();
  }

  async function loadWeek(dateStr) {
    if (!dateStr) return;
    loading = true;
    error = '';
    render();

    try {
      const resp = await apiRequest(`/api/calendar/week?date=${dateStr}`);
      weekDays = resp.data?.days || [];
      weekAnchor = resp.data?.start || dateStr;
    } catch (e) {
      error = e.message;
      weekDays = [];
    }

    loading = false;
    render();
  }

  /* ─── Rendering ─── */

  function render() {
    const container = document.getElementById('calendar-container');
    if (!container) return;

    container.innerHTML = '';
    const fragment = document.createRange().createContextualFragment(
      renderPage()
    );
    container.appendChild(fragment);
    hydrateIcons(container);
    renderModal();
  }

  function renderPage() {
    return `
      <div class="calendar-wrapper">
        ${renderHeader()}
        ${renderBody()}
      </div>
    `;
  }

  function renderHeader() {
    const viewToggle = `
      <div class="calendar-view-toggle">
        <button class="calendar-view-button ${currentView === 'month' ? 'active' : ''}" type="button" data-action="set-view" data-cal-view="month">Месяц</button>
        <button class="calendar-view-button ${currentView === 'week' ? 'active' : ''}" type="button" data-action="set-view" data-cal-view="week">Неделя</button>
        <button class="calendar-view-button ${currentView === 'day' ? 'active' : ''}" type="button" data-action="set-view" data-cal-view="day">День</button>
      </div>
    `;

    return `
      <div class="calendar-header">
        <div class="calendar-header-actions">
          ${viewToggle}
          <button class="calendar-add-button" type="button" data-action="open-add-event">
            <span class="icon" data-icon="plus" aria-hidden="true"></span>
            <span>Добавить событие</span>
          </button>
        </div>
      </div>
      ${renderNav()}
    `;
  }

  function renderNav() {
    if (currentView === 'week') {
      const start = weekAnchor || todayStr();
      const startDate = new Date(start);
      const endDate = new Date(start);
      endDate.setDate(endDate.getDate() + 6);
      const months = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
      const label = `${startDate.getDate()} ${months[startDate.getMonth()]} — ${endDate.getDate()} ${months[endDate.getMonth()]}`;
      return `
        <div class="calendar-nav">
          <button class="nav-button" type="button" data-action="prev-week" aria-label="Предыдущая неделя">
            <span class="icon" data-icon="chevronLeft" aria-hidden="true"></span>
          </button>
          <div class="calendar-nav-title"><h2>${label}</h2><button class="calendar-today-chip" type="button" data-action="go-today" aria-label="Перейти к сегодняшнему дню">${todayChipLabel()}</button></div>
          <button class="nav-button" type="button" data-action="next-week" aria-label="Следующая неделя">
            <span class="icon" data-icon="chevronRight" aria-hidden="true"></span>
          </button>
        </div>
      `;
    }

    if (currentView === 'day') {
      return ''; // у дневного вида своя навигация внутри renderDayDetailCard
    }

    return `
      <div class="calendar-nav">
        <button class="nav-button" type="button" data-action="prev-month" aria-label="Предыдущий месяц">
          <span class="icon" data-icon="chevronLeft" aria-hidden="true"></span>
        </button>
        <div class="calendar-nav-title"><h2>${MONTH_NAMES[currentMonth - 1]} ${currentYear}</h2><button class="calendar-today-chip" type="button" data-action="go-today" aria-label="Перейти к сегодняшнему дню">${todayChipLabel()}</button></div>
        <button class="nav-button" type="button" data-action="next-month" aria-label="Следующий месяц">
          <span class="icon" data-icon="chevronRight" aria-hidden="true"></span>
        </button>
      </div>
    `;
  }

  function renderBody() {
    if (loading) {
      return `
        <div class="card calendar-card span-12">
          <div class="calendar-loading">
            <p>Загружаю события…</p>
          </div>
        </div>
      `;
    }

    if (error) {
      return `
        <div class="card calendar-card span-12">
          <div class="calendar-error">
            <span class="icon" data-icon="alert" aria-hidden="true"></span>
            <p>${escapeHTML(error)}</p>
          </div>
        </div>
      `;
    }

    if (currentView === 'month') {
      return renderMonth();
    }

    if (currentView === 'week') {
      return renderWeek();
    }

    if (currentView === 'day' && selectedDate) {
      return renderDayDetail();
    }

    return renderMonth();
  }

  function renderMonth() {
    const totalDays = daysInMonth(currentYear, currentMonth);
    const startDay = firstDayOfWeek(currentYear, currentMonth); // 0 = Sun

    // Сдвиг начала недели на понедельник
    let offset = (startDay === 0 ? 6 : startDay - 1);

    const today = todayStr();
    const cells = [];

    for (let i = 0; i < offset; i++) {
      cells.push('<div class="calendar-day empty"></div>');
    }

    for (let day = 1; day <= totalDays; day++) {
      const dateStr = `${currentYear}-${pad(currentMonth)}-${pad(day)}`;
      const isToday = dateStr === today;
      const isSelected = selectedDate === dateStr;
      const dayMarkers = markers[dateStr] || [];
      const hasEvents = dayMarkers.length > 0;

      let dayClass = '';
      if (isToday) dayClass += ' today';
      if (isSelected) dayClass += ' selected';
      if (hasEvents) dayClass += ' has-events';

      let markersHtml = '';
      if (hasEvents) {
        const markerColors = dayMarkers.map((type) => {
          const colorMap = {
            task: '#5ab8ff',
            reminder: '#a78bfa',
            payment: '#4cc38a',
            subscription: '#f5b942',
            event: '#e5484d',
          };
          return colorMap[type] || '#5ab8ff';
        });
        markersHtml = `<div class="calendar-day-markers">${markerColors.map((c) => `<span class="calendar-day-marker" style="background:${c}"></span>`).join('')}</div>`;
        if (dayMarkers.length > 4) {
          markersHtml += `<span class="calendar-day-marker-count has-events">+${dayMarkers.length - 4}</span>`;
        }
      }

      cells.push(`
        <div class="calendar-day${dayClass}" data-date="${dateStr}" data-action="select-day">
          <span class="calendar-day-number">${day}</span>
          ${markersHtml}
        </div>
      `);
    }

    const totalCells = Math.ceil((offset + totalDays) / 7) * 7;
    const remaining = totalCells - (offset + totalDays);
    for (let i = 0; i < remaining; i++) {
      cells.push('<div class="calendar-day empty"></div>');
    }

    return `
      <div class="card calendar-card span-12">
        <div class="calendar-month">
          ${WEEKDAYS.map((d) => `<div class="calendar-day-header">${d}</div>`).join('')}
          ${cells.join('')}
        </div>
      </div>
      ${selectedDate ? renderDayDetailCard() : ''}
    `;
  }

  function renderDayDetail() {
    return renderDayDetailCard();
  }

  function renderWeek() {
    const today = todayStr();
    const dayCells = weekDays.map((day) => {
      const isToday = day.date === today;
      const isSelected = selectedDate === day.date;
      const d = new Date(day.date);
      const dayEvents = [...day.events].sort((a, b) => {
        return (a.time || '99:99').localeCompare(b.time || '99:99');
      });

      return `
        <div class="calendar-week-day${isToday ? ' today' : ''}${isSelected ? ' selected' : ''}" data-action="select-day" data-date="${day.date}">
          <div class="calendar-week-day-header">
            <span class="calendar-week-day-name">${WEEKDAYS[(d.getDay() + 6) % 7]}</span>
            <span class="calendar-week-day-number">${d.getDate()}</span>
          </div>
          <div class="calendar-week-day-events">
            ${dayEvents.length === 0
              ? `<div class="calendar-week-day-empty">—</div>`
              : dayEvents.map((ev) => `
                <div class="calendar-week-event" style="border-left-color:${ev.color || '#5ab8ff'}" data-action="open-event" data-event-id="${escapeHTML(ev.id)}" data-event-source="${escapeHTML(ev.source)}">
                  ${ev.time ? `<span class="calendar-week-event-time">${formatTime(ev.time)}</span>` : ''}
                  <span class="calendar-week-event-title">${escapeHTML(ev.title)}</span>
                </div>
              `).join('')}
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="card calendar-card span-12">
        <div class="calendar-week">
          ${dayCells}
        </div>
      </div>
      ${selectedDate && weekDays.some((d) => d.date === selectedDate) ? renderDayDetailCard() : ''}
    `;
  }

  function renderDayDetailCard() {
    if (!selectedDate) return '';

    const dayEvents = events.filter((e) => e.date === selectedDate);
    const dateFull = formatDateFull(selectedDate);

    return `
      <div class="card calendar-day-detail-card span-12">
        <div class="calendar-nav" style="margin-bottom:12px">
          <button class="nav-button" type="button" data-action="prev-day" aria-label="Предыдущий день">
            <span class="icon" data-icon="chevronLeft" aria-hidden="true"></span>
          </button>
          <h2>${escapeHTML(dateFull)}</h2>
          <button class="nav-button" type="button" data-action="next-day" aria-label="Следующий день">
            <span class="icon" data-icon="chevronRight" aria-hidden="true"></span>
          </button>
        </div>

        ${dayEvents.length === 0
          ? `
            <div class="calendar-day-empty">
              <span class="icon" data-icon="calendar" aria-hidden="true"></span>
              <p>На этот день нет задач, событий или платежей.</p>
            </div>
          `
          : `
            <div class="calendar-day-detail">
              <div class="calendar-day-event-list">
                ${dayEvents.map((ev) => renderEventItem(ev)).join('')}
              </div>
            </div>
          `}
      </div>
    `;
  }

  const SHORT_MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const FINANCE_SOURCES = ['billing', 'subscriptions', 'finance'];
  const CURRENCY_SYMBOLS = { rub: '₽', rur: '₽', '₽': '₽', eur: '€', '€': '€', usd: '$', '$': '$', gbp: '£' };

  function todayChipLabel() {
    const d = new Date();
    return `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}`;
  }

  // Платежи приходят как «💰 Название — 449.0 Rub (провайдер)». Разбираем на части.
  function splitPayment(title) {
    const m = String(title).match(/^(?:\p{Extended_Pictographic}\uFE0F?\s*)?(.*?)\s+—\s+([\d\s.,]+?)\s*([^\s(\d]*)\s*(?:\((.*)\))?\s*$/u);
    if (!m) return { name: String(title).replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, ''), amount: '', note: '' };
    const value = parseFloat(m[2].replace(/\s/g, '').replace(',', '.'));
    const cur = CURRENCY_SYMBOLS[(m[3] || '').toLowerCase()] || m[3] || '';
    const number = Number.isFinite(value)
      ? new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value)
      : m[2].trim();
    return { name: m[1], amount: `${number} ${cur}`.trim(), note: m[4] || '' };
  }

  function renderEventItem(ev) {
    const typeLabel = ev.label || 'Событие';
    const color = ev.color || '#5ab8ff';
    const isMoney = ev.type === 'payment' || ev.type === 'subscription';
    const timeStr = formatTime(ev.time);
    const timeHtml = timeStr
      ? `<div class="calendar-event-time"><span class="icon" data-icon="clock" aria-hidden="true"></span>${timeStr}</div>`
      : '';
    const tagsHtml = (ev.tags || []).length > 0
      ? `<div class="calendar-event-meta">${ev.tags.map((t) => `<span class="calendar-event-tag">${escapeHTML(t)}</span>`).join('')}</div>`
      : '';

    let title = ev.title;
    let detailsHtml;
    if (isMoney) {
      // Финансы: название отдельной строкой, ниже сумма. Категорию (infra / subscriptions) не показываем.
      const pay = splitPayment(ev.title);
      title = pay.name;
      detailsHtml = `
        ${pay.amount ? `<div class="calendar-event-amount">${escapeHTML(pay.amount)}</div>` : ''}
        ${pay.note ? `<div class="calendar-event-meta">${escapeHTML(pay.note)}</div>` : ''}
        ${timeHtml}${tagsHtml}`;
    } else {
      const projectDot = ev.project_color
        ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${escapeHTML(ev.project_color)};margin-right:4px;vertical-align:middle"></span>`
        : '';
      const projectName = ev.project ? `${projectDot}${escapeHTML(ev.project)}` : '';
      detailsHtml = `
        ${timeHtml}
        ${projectName ? `<div class="calendar-event-meta">${projectName}</div>` : ''}
        ${tagsHtml}`;
    }

    return `
      <div class="calendar-day-event" style="border-left-color:${color}" data-action="open-event" data-event-id="${escapeHTML(ev.id)}" data-event-source="${escapeHTML(ev.source)}">
        <div class="calendar-event-body">
          <span class="calendar-event-type-badge calendar-event-type-${escapeHTML(ev.type)}">${escapeHTML(typeLabel)}</span>
          <div class="calendar-event-title">${escapeHTML(title)}</div>
          ${detailsHtml}
        </div>
        <span class="icon" data-icon="external" aria-hidden="true" style="width:14px;height:14px;color:var(--text-muted);margin-left:auto"></span>
      </div>
    `;
  }

  /* ─── Event Handlers ─── */
  function handlePrevMonth() {
    currentMonth--;
    if (currentMonth < 1) {
      currentMonth = 12;
      currentYear--;
    }
    selectedDate = null;
    loadMonth(currentYear, currentMonth);
  }

  function handleNextMonth() {
    currentMonth++;
    if (currentMonth > 12) {
      currentMonth = 1;
      currentYear++;
    }
    selectedDate = null;
    loadMonth(currentYear, currentMonth);
  }

  function handleToday() {
    const d = new Date();
    currentYear = d.getFullYear();
    currentMonth = d.getMonth() + 1;
    const today = todayStr();
    selectedDate = today;

    if (currentView === 'week') {
      loadWeek(today);
    } else if (currentView === 'day') {
      loadDay(today);
    } else {
      loadMonth(currentYear, currentMonth);
      loadDay(today);
    }
  }

  function handleSelectDay(dateStr) {
    selectedDate = dateStr;
    loadDay(dateStr);
  }

  function handlePrevDay() {
    if (!selectedDate) return;
    const d = new Date(selectedDate);
    d.setDate(d.getDate() - 1);
    selectedDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    loadDay(selectedDate);
  }

  function handleNextDay() {
    if (!selectedDate) {
      selectedDate = todayStr();
    } else {
      const d = new Date(selectedDate);
      d.setDate(d.getDate() + 1);
      selectedDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    loadDay(selectedDate);
  }

  function handlePrevWeek() {
    const anchor = weekAnchor || todayStr();
    const d = new Date(anchor);
    d.setDate(d.getDate() - 7);
    loadWeek(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }

  function handleNextWeek() {
    const anchor = weekAnchor || todayStr();
    const d = new Date(anchor);
    d.setDate(d.getDate() + 7);
    loadWeek(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }

  function handleSetView(view) {
    currentView = view;
    render();
    if (view === 'day') {
      if (!selectedDate) selectedDate = todayStr();
      loadDay(selectedDate);
    } else if (view === 'month') {
      loadMonth(currentYear, currentMonth);
    } else if (view === 'week') {
      loadWeek(selectedDate || todayStr());
    }
  }

  function handleOpenEvent(eventId, source) {
    // Переход к сущности по источнику.
    if (source === 'events') {
      const realId = eventId.replace('event-', '');
      openEditModal(realId);
      return;
    }

    if (FINANCE_SOURCES.includes(source)) {
      // Платежи и подписки живут в разделе «Финансы»
      document.querySelector('[data-view="finance"]')?.click();
      return;
    }

    if (source === 'tasks') {
      const realId = eventId.replace('reminder-', '').replace('event-', '');
      if (window.TasksModule && window.TasksModule.openDetail) {
        window.TasksModule.openDetail(realId);
      } else {
        const btn = document.querySelector(`[data-view="tasks"]`);
        if (btn) {
          btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          // Ждём рендера и открываем деталь
          setTimeout(() => {
            if (window.TasksModule && window.TasksModule.openDetail) {
              window.TasksModule.openDetail(realId);
            }
          }, 300);
        }
      }
    }
  }

  /* ─── Reload helper ─── */
  function reloadCurrentView() {
    if (currentView === 'month') {
      loadMonth(currentYear, currentMonth);
      if (selectedDate) loadDay(selectedDate);
    } else if (currentView === 'week') {
      loadWeek(weekAnchor || todayStr());
      if (selectedDate) loadDay(selectedDate);
    } else if (currentView === 'day') {
      loadDay(selectedDate || todayStr());
    }
  }

  /* ─── Add / Edit Event Modal ─── */
  let modalForm = { id: '', title: '', date: '', time: '', end_time: '', description: '' };
  let modalMode = 'create'; // "create" | "edit"

  function openCreateModal() {
    modalMode = 'create';
    modalForm = {
      id: '',
      title: '',
      date: selectedDate || todayStr(),
      time: '',
      end_time: '',
      description: '',
    };
    modalError = '';
    modalOpen = true;
    renderModal();
  }

  async function openEditModal(eventId) {
    modalMode = 'edit';
    modalError = '';
    modalOpen = true;
    modalForm = { id: eventId, title: '', date: '', time: '', end_time: '', description: '' };
    renderModal();

    try {
      const resp = await apiRequest(`/api/events/${eventId}`);
      const ev = resp.data || {};
      modalForm = {
        id: eventId,
        title: ev.title || '',
        date: ev.date || '',
        time: ev.time || '',
        end_time: ev.end_time || '',
        description: ev.description || '',
      };
    } catch (e) {
      modalError = e.message;
    }
    renderModal();
  }

  function closeModal() {
    modalOpen = false;
    modalError = '';
    renderModal();
  }

  async function submitModal() {
    const overlay = document.querySelector('.calendar-event-modal-overlay');
    const title = overlay?.querySelector('#event-modal-title')?.value.trim() || '';
    const date = overlay?.querySelector('#event-modal-date')?.value || '';
    const time = overlay?.querySelector('#event-modal-time')?.value || '';
    const endTime = overlay?.querySelector('#event-modal-end-time')?.value || '';
    const description = overlay?.querySelector('#event-modal-description')?.value.trim() || '';

    if (!title) {
      modalError = 'Укажите название события';
      renderModal();
      return;
    }
    if (!date) {
      modalError = 'Укажите дату события';
      renderModal();
      return;
    }

    modalSaving = true;
    modalError = '';
    renderModal();

    try {
      if (modalMode === 'create') {
        await apiRequest('/api/events', 'POST', {
          title,
          date,
          time,
          end_time: endTime,
          description,
        });
      } else {
        await apiRequest(`/api/events/${modalForm.id}`, 'PATCH', {
          title,
          date,
          time,
          end_time: endTime,
          description,
        });
      }
      modalSaving = false;
      modalOpen = false;
      renderModal();
      reloadCurrentView();
    } catch (e) {
      modalSaving = false;
      modalError = e.message;
      renderModal();
    }
  }

  async function deleteModalEvent() {
    if (!modalForm.id) return;
    if (!window.confirm('Удалить это событие?')) return;

    modalSaving = true;
    renderModal();
    try {
      await apiRequest(`/api/events/${modalForm.id}`, 'DELETE');
      modalSaving = false;
      modalOpen = false;
      renderModal();
      reloadCurrentView();
    } catch (e) {
      modalSaving = false;
      modalError = e.message;
      renderModal();
    }
  }

  function renderModal() {
    const existing = document.querySelector('.calendar-event-modal-overlay');
    if (existing) existing.remove();
    if (!modalOpen) return;

    const overlay = document.createElement('div');
    overlay.className = 'create-modal-overlay calendar-event-modal-overlay';
    overlay.innerHTML = `
      <div class="create-modal" role="dialog" aria-modal="true" aria-label="${modalMode === 'create' ? 'Новое событие' : 'Событие'}">
        <div class="create-modal-header">
          <h2>${modalMode === 'create' ? 'Новое событие' : 'Редактировать событие'}</h2>
        </div>
        <div class="detail-field">
          <label>Название</label>
          <input type="text" id="event-modal-title" class="create-modal-input" style="min-height:40px" placeholder="Например, встреча с командой" value="${escapeHTML(modalForm.title)}" ${modalSaving ? 'disabled' : ''} autofocus />
        </div>
        <div class="detail-field" style="margin-top:10px">
          <label>Дата</label>
          <input type="date" id="event-modal-date" style="width:100%;min-width:0" value="${escapeHTML(modalForm.date)}" ${modalSaving ? 'disabled' : ''} />
        </div>
        <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;margin-top:10px">
          <div class="detail-field">
            <label>Начало</label>
            <input type="time" id="event-modal-time" style="width:100%;min-width:0" value="${escapeHTML(modalForm.time)}" ${modalSaving ? 'disabled' : ''} />
          </div>
          <div class="detail-field">
            <label>Конец</label>
            <input type="time" id="event-modal-end-time" style="width:100%;min-width:0" value="${escapeHTML(modalForm.end_time)}" ${modalSaving ? 'disabled' : ''} />
          </div>
        </div>
        <div class="detail-field" style="margin-top:10px">
          <label>Описание</label>
          <textarea id="event-modal-description" class="create-modal-input" rows="2" placeholder="Необязательно" ${modalSaving ? 'disabled' : ''}>${escapeHTML(modalForm.description)}</textarea>
        </div>
        ${modalError ? `<p class="create-modal-hint" style="color:var(--error)">${escapeHTML(modalError)}</p>` : ''}
        <div class="create-modal-actions" style="justify-content:${modalMode === 'edit' ? 'space-between' : 'flex-end'}">
          ${modalMode === 'edit' ? `<button class="small-button ghost" type="button" data-action="delete-event" style="color:var(--error);border-color:rgba(229, 72, 77,0.3)" ${modalSaving ? 'disabled' : ''}>Удалить</button>` : ''}
          <div style="display:flex;gap:8px">
            <button class="small-button ghost" type="button" data-action="close-add-event" ${modalSaving ? 'disabled' : ''}>Отмена</button>
            <button class="small-button primary" type="button" data-action="submit-add-event" ${modalSaving ? 'disabled' : ''}>${modalSaving ? 'Сохраняю…' : 'Сохранить'}</button>
          </div>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) { closeModal(); return; }
      const btn = event.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'close-add-event') { event.preventDefault(); closeModal(); return; }
      if (action === 'submit-add-event') { event.preventDefault(); submitModal(); return; }
      if (action === 'delete-event') { event.preventDefault(); deleteModalEvent(); return; }
    });

    document.body.appendChild(overlay);
  }

  /* ─── Initialization ─── */
  function init(containerId) {
    const container = document.getElementById(containerId);
    if (!container) {
      console.warn('[CalendarModule] Container not found:', containerId);
      return;
    }

    const d = new Date();
    currentYear = d.getFullYear();
    currentMonth = d.getMonth() + 1;
    currentView = 'month';
    selectedDate = null;
    events = [];
    markers = {};
    loading = true;
    error = '';

    container.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === 'prev-month') { event.preventDefault(); handlePrevMonth(); return; }
      if (action === 'next-month') { event.preventDefault(); handleNextMonth(); return; }
      if (action === 'go-today') { event.preventDefault(); handleToday(); return; }
      if (action === 'prev-day') { event.preventDefault(); handlePrevDay(); return; }
      if (action === 'next-day') { event.preventDefault(); handleNextDay(); return; }
      if (action === 'prev-week') { event.preventDefault(); handlePrevWeek(); return; }
      if (action === 'next-week') { event.preventDefault(); handleNextWeek(); return; }
      if (action === 'set-view') { event.preventDefault(); handleSetView(btn.dataset.calView); return; }
      if (action === 'open-add-event') { event.preventDefault(); openCreateModal(); return; }

      const dayBtn = event.target.closest('[data-action="select-day"]');
      if (dayBtn) {
        event.preventDefault();
        handleSelectDay(dayBtn.dataset.date);
        return;
      }

      const eventBtn = event.target.closest('[data-action="open-event"]');
      if (eventBtn) {
        event.preventDefault();
        handleOpenEvent(eventBtn.dataset.eventId, eventBtn.dataset.eventSource);
        return;
      }
    });

    // Загружаем события месяца и маркеры
    loadMonth(currentYear, currentMonth);

    // Загружаем события на сегодня для детальной панели
    const today = todayStr();
    selectedDate = today;
    loadDay(today);

    initialized = true;
  }

  /* ─── Public API ─── */
  return {
    init,
    loadMonth,
    loadDay,
    reload: () => {
      if (currentView === 'month') {
        loadMonth(currentYear, currentMonth);
      } else if (selectedDate) {
        loadDay(selectedDate);
      }
    },
    getState: () => ({ currentYear, currentMonth, selectedDate, currentView, loading, error, events }),
  };
})();
