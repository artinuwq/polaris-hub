window.StoryModule = (() => {
  'use strict';

  let container = null;
  let boundTo = null;
  let isAdmin = false;
  let stories = [];
  let projects = [];
  let selectedProjectId = '';
  let activeStory = null;
  let comments = [];
  let readers = [];
  let editing = false;
  let showingReaders = false;
  let modal = '';
  let dirty = false;
  let pendingQuote = { quote: '', prefix: '', suffix: '' };
  let error = '';
  let success = '';
  let commentOpen = false;
  let editorMenuOpen = false;
  let accessOpen = false;
  let draft = null;
  let busy = false;

  const escapeHTML = (value) => String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

  function headers() {
    const result = { 'Content-Type': 'application/json' };
    const initData = window.Telegram?.WebApp?.initData || '';
    const embedToken = sessionStorage.getItem('polaris_embed_token') || '';
    const token = embedToken || (new URLSearchParams(window.location.search).get('forge_embed') === '1' ? '' : localStorage.getItem('polaris_update_token') || '');
    if (initData) result['X-Telegram-Init-Data'] = initData;
    const deviceId = sessionStorage.getItem('polaris_embed_device_id') || '';
    if (embedToken) {
      if (deviceId) {
        result.Authorization = `Bearer ${embedToken}`;
        result['X-Polaris-Device-Id'] = deviceId;
      }
    } else if (token) result['X-Polaris-Token'] = token;
    return result;
  }

  async function api(path, method = 'GET', body = undefined) {
    const options = { method, headers: headers(), cache: 'no-store' };
    if (body !== undefined) options.body = JSON.stringify(body);
    const response = await fetch(path, options);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = payload.detail || payload.message || `HTTP ${response.status}`;
      throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
    }
    return payload.data || {};
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function markdownHTML(source) {
    let value = escapeHTML(source || '').replace(/\r\n?/g, '\n');
    value = value.replace(/^```([^\n]*)\n([\s\S]*?)^```\s*$/gm, (_, lang, code) => `<pre><code>${code}</code></pre>`);
    value = value.replace(/^### (.+)$/gm, '<h3>$1</h3>').replace(/^## (.+)$/gm, '<h2>$1</h2>').replace(/^# (.+)$/gm, '<h1>$1</h1>');
    value = value.replace(/^> (.+)$/gm, '<blockquote>$1</blockquote>')
      .replace(/^[-*] (.+)$/gm, '<li>$1</li>').replace(/(?:<li>[\s\S]*?<\/li>\n?)+/g, (items) => `<ul>${items}</ul>`)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/`([^`]+)`/g, '<code>$1</code>');
    return value.split(/\n{2,}/).map((part) => /^(<h[1-3]|<ul>|<blockquote|<pre)/.test(part) ? part : `<p>${part.replaceAll('\n', '<br>')}</p>`).join('');
  }

  function markCommentQuotes() {
    const root = container?.querySelector('.story-content');
    if (!root || !activeStory?.comment_quotes?.length) return;
    for (const quote of activeStory.comment_quotes) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      let found = false;
      while ((node = walker.nextNode()) && !found) {
        const index = node.textContent.indexOf(quote);
        if (index < 0) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + quote.length);
        const mark = document.createElement('mark');
        mark.className = 'story-annotated';
        try { range.surroundContents(mark); found = true; } catch (_) { /* Keep complex nested formatting intact. */ }
      }
    }
  }

  function setError(message) {
    error = message || '';
    render();
  }

  async function loadProjects() {
    try {
      const result = await api('/api/stories/projects');
      projects = result.projects || [];
      if (selectedProjectId && !projects.some((project) => project.id === selectedProjectId)) selectedProjectId = '';
      error = '';
      return true;
    } catch (err) {
      error = err.message || 'Не удалось загрузить папки историй';
      return false;
    }
  }

  async function loadStories() {
    try {
      const query = selectedProjectId ? `?project_id=${encodeURIComponent(selectedProjectId)}` : '';
      const result = await api(`/api/stories${query}`);
      stories = result.stories || [];
      error = '';
    } catch (err) {
      error = err.message || 'Не удалось загрузить истории';
    }
    if (container?.isConnected) render();
  }

  async function loadWorkspace() {
    if (await loadProjects()) await loadStories();
    else if (container?.isConnected) render();
  }

  async function openStory(storyId, startEditing = isAdmin) {
    busy = true;
    render();
    try {
      activeStory = await api(`/api/stories/${encodeURIComponent(storyId)}`);
      comments = activeStory.can_view_comments
        ? (await api(`/api/stories/${encodeURIComponent(storyId)}/comments`)).comments || []
        : [];
      editing = startEditing;
      dirty = false;
      editorMenuOpen = false;
      draft = { title: activeStory.title, body: activeStory.body, project_id: activeStory.project_id, published: activeStory.published };
      accessOpen = false;
      error = '';
    } catch (err) {
      error = err.message || 'Не удалось открыть историю';
      activeStory = null;
    } finally {
      busy = false;
      if (container?.isConnected) render();
    }
  }

  async function loadReaders() {
    try {
      readers = (await api('/api/stories/access')).readers || [];
      error = '';
    } catch (err) {
      error = err.message || 'Не удалось загрузить доступы';
    }
    if (container?.isConnected) render();
  }

  function storyList() {
    if (!stories.length) {
      return `<article class="card story-empty">${isAdmin ? 'Историй пока нет. Создайте первую.' : 'Опубликованных историй пока нет.'}</article>`;
    }
    return `<div class="story-list">${stories.map((story) => `
      <button class="card story-list-item" type="button" data-story="${escapeHTML(story.id)}">
        <span class="story-list-title">${escapeHTML(story.title)}</span>
        <span class="story-list-meta">${story.published ? 'Опубликовано' : 'Черновик'}${story.updated_at ? ` · ${escapeHTML(formatDate(story.updated_at))}` : ''}</span>
      </button>`).join('')}</div>`;
  }

  function folderList(list) {
    if (!list.length) return '<article class="card story-empty">Папок пока нет.</article>';
    return `<div class="story-folder-list">${list.map((project) => `
      <button class="card story-folder-row" type="button" data-folder="${escapeHTML(project.id)}">
        <span class="story-folder-row-icon" aria-hidden="true">▰</span>
        <span class="story-folder-row-copy"><strong>${escapeHTML(project.name)}</strong><small>${escapeHTML(project.story_count || 0)} файлов · ${escapeHTML(themeLabel(project.theme))}</small></span>
        <span class="story-folder-row-arrow" aria-hidden="true">›</span>
      </button>`).join('')}</div>`;
  }

  function themeLabel(theme) {
    return theme === 'protocol_alpha' ? 'Протокол Альфа' : 'Бумага для архитекторов';
  }

  function projectPicker() {
    if (!projects.length) return '';
    return `<label class="story-project-picker">Папка
      <select class="st-input" id="story-project-filter">${projects.map((project) => `
        <option value="${escapeHTML(project.id)}" ${project.id === selectedProjectId ? 'selected' : ''}>
          ${escapeHTML(project.name)}
        </option>`).join('')}
      </select>
    </label>`;
  }

  function projectOptions(selectedId) {
    return projects.map((project) => `
      <option value="${escapeHTML(project.id)}" ${project.id === selectedId ? 'selected' : ''}>
        ${escapeHTML(project.name)} · ${escapeHTML(themeLabel(project.theme))}
      </option>`).join('');
  }

  const folderById = (id) => projects.find((p) => p.id === id);

  function fab() {
    if (!isAdmin) return '';
    const item = (action, icon, label) => `<div class="fm-fab-item"><span class="fm-fab-label">${label}</span><button type="button" class="fm-fab-btn" data-action="${action}" aria-label="${label}">${icon}</button></div>`;
    return `<div class="fm-fab-backdrop" data-action="fab-toggle"></div><div class="fm-fab"><div class="fm-fab-menu">
      ${selectedProjectId ? item('new', '📄', 'Создать файл') : ''}${item('new-folder', '📁', 'Новая папка')}
      </div><button type="button" class="fm-fab-main" data-action="fab-toggle" aria-label="Действия"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button></div>`;
  }

  function createModal() {
    if (!modal) return '';
    const isFolder = modal === 'folder';
    return `<div class="story-access-overlay" data-action="modal-close">
      <form class="story-access-modal card" id="story-create-form">
        <h2>${isFolder ? 'Новая папка' : 'Новый файл'}</h2>
        ${error ? `<p class="st-error">${escapeHTML(error)}</p>` : ''}
        <input class="st-input" name="name" required maxlength="${isFolder ? 80 : 160}" placeholder="Название" />
        ${isFolder ? '<select class="st-input" name="theme" aria-label="Оформление читателя"><option value="architect">Архитекторы · бумажное</option><option value="protocol_alpha">Протокол Альфа · футуристичное</option></select>' : ''}
        <div class="story-access-modal-actions"><button type="button" class="tk-btn" data-action="modal-close">Отмена</button><button type="submit" class="tk-btn primary">Создать</button></div>
      </form></div>`;
  }

  function editor() {
    return `<form class="story-editor" id="story-editor">
      <input class="story-editor-title" name="title" maxlength="160" required placeholder="Название" aria-label="Название" value="${escapeHTML(draft.title)}" />
      ${error ? `<p class="st-error">${escapeHTML(error)}</p>` : ''}
      <textarea class="story-editor-body" name="body" maxlength="200000" required placeholder="Текст (Markdown)" aria-label="Текст">${escapeHTML(draft.body)}</textarea>
    </form>`;
  }

  function fitEditor() {
    const el = container?.querySelector('.story-editor');
    if (!el) return;
    const vv = window.visualViewport;
    const top = Math.max(document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0, vv?.offsetTop || 0);
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    el.style.top = `${top}px`;
    el.style.height = `${Math.max(120, bottom - top)}px`;
  }

  function readerPanel() {
    if (!readers.length) return '<p class="story-empty">Пока никому не выдан доступ.</p>';
    return `<div class="story-reader-list">${readers.map((reader) => `
      <div class="story-reader">
        <span>Telegram ID <strong>${escapeHTML(reader.user_id)}</strong></span>
        <button class="small-button ghost" type="button" data-action="revoke" data-user-id="${escapeHTML(reader.user_id)}">Отозвать</button>
      </div>`).join('')}</div>`;
  }

  function renderComments() {
    if (!comments.length) return '<p class="story-empty">Комментариев пока нет.</p>';
    return `<section class="story-comments"><h2>Комментарии друзей <span class="story-private-badge">видны только вам</span></h2>
      ${comments.map((comment) => `
        <article class="card story-comment">
          ${comment.quote ? `<blockquote class="story-quote">${escapeHTML(comment.quote)}</blockquote>` : ''}
          <p class="story-comment-body">${escapeHTML(comment.body)}</p>
          <div class="story-comment-meta">${escapeHTML(comment.author_name || `ID ${comment.user_id}`)} · ${escapeHTML(formatDate(comment.created_at))}${comment.story_updated_at !== activeStory.updated_at ? ' · текст истории после комментария изменился' : ''}</div>
        </article>`).join('')}
    </section>`;
  }

  function renderDetail() {
    if (editing) return `${editor()}${storyIsland()}${accessOpen ? accessModal() : ''}`;
    const visibleStory = draft || activeStory;
    return `
      <div class="story-detail">
        <div class="story-detail-head">
          <button class="small-button" type="button" data-action="back">← К историям</button>
        </div>
        ${isAdmin && success ? `<p class="story-success">${escapeHTML(success)}</p>` : ''}
        <article class="card story-reading ${activeStory?.project_theme === 'protocol_alpha' ? 'story-theme-protocol' : 'story-theme-paper'}">
          <p class="story-project-caption">${escapeHTML(activeStory?.project_name || '')} · ${escapeHTML(themeLabel(activeStory?.project_theme))}</p>
          <h1>${escapeHTML(visibleStory.title)}</h1>
          <div class="story-content">${markdownHTML(visibleStory.body)}</div>
        </article>
        ${isAdmin ? activeStory?.can_view_comments ? renderComments() : '<p class="story-muted">Комментарии видны только автору этой истории.</p>' : `
          <section class="card story-comment-form-wrap" ${commentOpen ? '' : 'hidden'}>
            <h2>Оставить комментарий</h2>
            ${success ? `<p class="story-success">${escapeHTML(success)}</p>` : ''}
            <p class="story-muted">Выделите фрагмент текста, чтобы приложить его к комментарию. Комментарий увидит только автор рассказа.</p>
            <blockquote id="story-selected-quote" class="story-quote" ${pendingQuote.quote ? '' : 'hidden'}>${escapeHTML(pendingQuote.quote)}</blockquote>
            <form id="story-comment-form">
              <textarea class="st-input" name="comment" rows="4" maxlength="4000" required placeholder="Ваш комментарий"></textarea>
              <button class="tk-btn primary" type="submit" ${busy ? 'disabled' : ''}>Отправить</button>
            </form>
          </section>`}
      </div>${storyIsland()}${accessOpen ? accessModal() : ''}`;
  }

  function storyIsland() {
    if (!isAdmin) return '';
    const mode = (name, on, label) => `<button type="button" role="menuitemradio" aria-checked="${on}" data-action="${name}">${label}<span>${on ? '✓' : ''}</span></button>`;
    return `<div class="story-island-wrap">
      ${editorMenuOpen ? `<div class="story-island-menu" role="menu">
        <small>Режим</small>${mode('mode-read', !editing, 'Чтение')}${mode('mode-edit', editing, 'Редактор')}
        <hr />
        ${editing ? '<button type="button" data-action="island-save">Сохранить</button>' : ''}
        <button type="button" data-action="island-access">Доступ</button>
        <button type="button" data-action="back">Назад в папку</button>
        ${activeStory ? '<button type="button" class="is-danger" data-action="island-delete">Удалить файл</button>' : ''}
      </div>` : ''}
    </div>`;
  }

  // Меню открытого файла живёт в верхней капсуле приложения
  let capsuleSaved = null;

  function paintCapsule() {
    const capsule = document.getElementById('search-capsule');
    const text = document.getElementById('search-capsule-text');
    if (!capsule || !text) return;
    if (container && isAdmin && (activeStory || editing)) {
      const title = draft?.title || activeStory?.title || 'Новый файл';
      if (!capsuleSaved) capsuleSaved = { text: text.textContent, label: capsule.getAttribute('aria-label') };
      capsuleSaved.title = title;
      capsule.classList.add('is-file', 'is-story');
      capsule.classList.toggle('is-dirty', dirty && !busy);
      capsule.classList.toggle('is-saving', busy);
      capsule.setAttribute('aria-label', `${title}. ${dirty ? 'Не сохранено. ' : ''}Меню файла`);
      capsule.setAttribute('aria-expanded', String(editorMenuOpen));
      text.textContent = `${title} ▾`;
    } else if (capsuleSaved) {
      capsule.classList.remove('is-file', 'is-story', 'is-dirty', 'is-saving');
      capsule.removeAttribute('aria-expanded');
      capsule.setAttribute('aria-label', capsuleSaved.label || 'Поиск');
      if (text.textContent === `${capsuleSaved.title} ▾`) text.textContent = capsuleSaved.text;
      capsuleSaved = null;
    }
  }

  document.addEventListener('click', (event) => {
    if (!capsuleSaved || !event.target.closest('#search-capsule')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    editorMenuOpen = !editorMenuOpen;
    render();
  }, true);

  function accessModal() {
    const isPublished = draft?.published ?? activeStory?.published ?? false;
    return `<div class="story-access-overlay" data-action="access-backdrop">
      <section class="story-access-modal card" role="dialog" aria-modal="true" aria-labelledby="story-access-title">
        <div class="story-access-modal-head"><div><p class="kicker">Story</p><h2 id="story-access-title">Доступ к файлу</h2></div><button type="button" class="small-button" data-action="access-close" aria-label="Закрыть">×</button></div>
        <p class="story-muted">${escapeHTML(activeStory?.title || draft?.title || 'Новый файл')}</p>
        <label class="story-access-toggle"><span><strong>Открытый доступ</strong><small>Опубликованный файл доступен читателям с разрешением Story.</small></span><input type="checkbox" id="story-published-toggle" ${isPublished ? 'checked' : ''} ${activeStory ? '' : 'disabled'} /></label>
        ${!activeStory ? '<p class="story-muted">Сначала сохраните файл, чтобы настроить доступ.</p>' : ''}
        <div class="story-access-modal-actions"><button type="button" class="tk-btn" data-action="access-close">Отмена</button><button type="button" class="tk-btn primary" data-action="access-save" ${activeStory ? '' : 'disabled'}>Сохранить</button></div>
      </section>
    </div>`;
  }

  function render() {
    if (!container) return;
    const folder = folderById(selectedProjectId);
    const children = projects.filter((p) => (p.parent_id || '') === selectedProjectId);
    const listing = !selectedProjectId ? folderList(children)
      : `${children.length ? folderList(children) : ''}${stories.length || !children.length ? storyList() : ''}`;
    const content = activeStory || editing
      ? renderDetail()
      : showingReaders && isAdmin
        ? `<section class="card story-access">
            <div class="story-detail-head"><h1>Доступ к историям</h1><button class="small-button" type="button" data-action="back">К историям</button></div>
            <p class="story-muted">Добавьте Telegram ID друга. Разрешение включает чтение опубликованных историй и отправку комментариев. ID можно узнать через @userinfobot.</p>
            <form class="story-grant-form" id="story-access-form">
              <input class="st-input" name="user_id" type="number" min="1" step="1" required placeholder="Telegram ID" />
              <button class="tk-btn primary" type="submit">Выдать доступ</button>
            </form>
            ${readerPanel()}
          </section>`
        : `<header class="story-toolbar">
            <div><p class="kicker">Story</p><h1>${escapeHTML(folder?.name || 'Папки')}</h1></div>
            <div class="story-actions">
              ${selectedProjectId ? '<button class="small-button" type="button" data-action="folder-back">← Назад</button>' : ''}
              ${isAdmin ? '<button class="small-button" type="button" data-action="access">Доступ</button>' : ''}
            </div>
          </header>
          ${error && !modal ? `<p class="st-error">${escapeHTML(error)}</p>` : ''}
          ${success ? `<p class="story-success">${escapeHTML(success)}</p>` : ''}
          ${listing}${fab()}${createModal()}`;
    container.innerHTML = `${error && (activeStory || showingReaders) ? `<p class="st-error">${escapeHTML(error)}</p>` : ''}${content}${pendingQuote.quote && activeStory && !activeStory.can_view_comments ? '<button class="story-selection-comment" type="button" data-action="comment-open" aria-label="Оставить комментарий">▤</button>' : ''}`;
    markCommentQuotes();
    fitEditor();
    paintCapsule();
    const menu = container.querySelector('.story-island-wrap');
    if (menu) menu.style.top = `${(document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0) + 8}px`;
  }

  function selectionChanged() {
    const selected = window.getSelection();
    const rawText = selected?.toString() || '';
    const text = rawText.trim();
    const content = container?.querySelector('.story-content');
    if (!text || !content || !activeStory || !selected.rangeCount) return;
    const range = selected.getRangeAt(0);
    if (!content.contains(range.startContainer) || !content.contains(range.endContainer)) return;
    const before = document.createRange();
    before.selectNodeContents(content);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    const fullText = content.textContent || '';
    const quoteStart = start + (rawText.length - rawText.trimStart().length);
    const quote = text.slice(0, 5000);
    const end = quoteStart + quote.length;
    pendingQuote = {
      quote,
      prefix: fullText.slice(Math.max(0, quoteStart - 120), quoteStart),
      suffix: fullText.slice(end, end + 120),
    };
    let button = container.querySelector('.story-selection-comment');
    if (!button && !activeStory.can_view_comments) {
      button = document.createElement('button');
      button.className = 'story-selection-comment';
      button.type = 'button';
      button.dataset.action = 'comment-open';
      button.textContent = '▤';
      button.setAttribute('aria-label', 'Оставить комментарий');
      container.appendChild(button);
    }
    if (button) {
      const rect = range.getBoundingClientRect();
      button.style.left = `${Math.max(8, Math.min(window.innerWidth - 48, rect.left + rect.width / 2 - 18))}px`;
      button.style.top = `${Math.max(8, rect.top - 46)}px`;
    }
    const quoteEl = container.querySelector('#story-selected-quote');
    if (quoteEl) {
      quoteEl.textContent = pendingQuote.quote;
      quoteEl.hidden = false;
    }
  }

  async function onSubmit(event) {
    const form = event.target;
    if (form.id === 'story-editor') {
      event.preventDefault();
      if (busy) return;
      const payload = { ...draft, title: draft.title.trim() };
      busy = true;
      error = '';
      render();
      try {
        const result = activeStory
          ? await api(`/api/stories/${encodeURIComponent(activeStory.id)}`, 'PATCH', payload)
          : await api('/api/stories', 'POST', payload);
        activeStory = result;
        dirty = false;
        success = result.storage_warning || '';
        await loadStories();
        if (container?.isConnected) await openStory(result.id, true);
      } catch (err) {
        error = err.message || 'Не удалось сохранить историю';
      } finally {
        busy = false;
        if (container?.isConnected) render();
      }
      return;
    }
    if (form.id === 'story-create-form') {
      event.preventDefault();
      const data = new FormData(form);
      const name = String(data.get('name') || '').trim();
      if (!name || busy) return;
      if (modal === 'file') {
        modal = '';
        activeStory = null;
        comments = [];
        editing = true;
        dirty = true;
        error = '';
        draft = { title: name, body: '', project_id: selectedProjectId, published: false };
        render();
        container.querySelector('.story-editor-body')?.focus();
        return;
      }
      busy = true;
      try {
        await api('/api/stories/projects', 'POST', { name, theme: String(data.get('theme')), parent_id: selectedProjectId || null });
        modal = '';
        error = '';
        await loadWorkspace();
      } catch (err) {
        setError(err.message || 'Не удалось создать папку');
      } finally {
        busy = false;
      }
      return;
    }
    if (form.id === 'story-comment-form') {
      event.preventDefault();
      const comment = String(new FormData(form).get('comment') || '').trim();
      if (!comment || !activeStory) return;
      busy = true;
      success = '';
      render();
      try {
        await api(`/api/stories/${encodeURIComponent(activeStory.id)}/comments`, 'POST', {
          body: comment,
          quote: pendingQuote.quote,
          quote_prefix: pendingQuote.prefix,
          quote_suffix: pendingQuote.suffix,
        });
        pendingQuote = { quote: '', prefix: '', suffix: '' };
        commentOpen = false;
        error = '';
        success = 'Комментарий отправлен автору.';
        render();
      } catch (err) {
        setError(err.message || 'Не удалось отправить комментарий');
      } finally {
        busy = false;
        if (container?.isConnected) render();
      }
      return;
    }
    if (form.id === 'story-access-form') {
      event.preventDefault();
      const userId = Number(new FormData(form).get('user_id'));
      if (!Number.isSafeInteger(userId) || userId <= 0) {
        setError('Введите корректный Telegram ID');
        return;
      }
      busy = true;
      try {
        await api('/api/stories/access', 'POST', { user_id: userId });
        error = '';
        await loadReaders();
      } catch (err) {
        setError(err.message || 'Не удалось выдать доступ');
      } finally {
        busy = false;
      }
    }
  }

  async function onClick(event) {
    const target = event.target.closest('[data-action], [data-story], [data-folder]');
    if (!target || !container.contains(target)) return;
    if (target.dataset.folder) {
      selectedProjectId = target.dataset.folder;
      error = '';
      await loadStories();
      return;
    }
    if (target.dataset.story) {
      showingReaders = false;
      await openStory(target.dataset.story);
      return;
    }
    const action = target.dataset.action;
    if (action === 'fab-toggle') {
      container.querySelector('.fm-fab')?.classList.toggle('is-open');
      container.querySelector('.fm-fab-backdrop')?.classList.toggle('is-open');
      return;
    }
    if (action === 'modal-close' && target.classList.contains('story-access-overlay') && event.target !== target) return;
    if ((action === 'back' || action === 'folder-back') && dirty && !window.confirm('Выйти без сохранения?')) return;
    if (action === 'back') {
      activeStory = null;
      editing = false;
      dirty = false;
      editorMenuOpen = false;
      showingReaders = false;
      pendingQuote = { quote: '', prefix: '', suffix: '' };
      error = '';
      success = '';
      await loadStories();
    } else if (action === 'folder-back') {
      selectedProjectId = folderById(selectedProjectId)?.parent_id || '';
      error = '';
      await loadStories();
    } else if (action === 'new' || action === 'new-folder') {
      modal = action === 'new' ? 'file' : 'folder';
      error = '';
      render();
      container.querySelector('#story-create-form input')?.focus();
    } else if (action === 'modal-close') {
      modal = '';
      error = '';
      render();
    } else if (action === 'island-menu') {
      editorMenuOpen = !editorMenuOpen;
      render();
    } else if (action === 'mode-read' || action === 'mode-edit') {
      editing = action === 'mode-edit';
      editorMenuOpen = false;
      render();
    } else if (action === 'island-save') {
      editorMenuOpen = false;
      render();
      container.querySelector('#story-editor')?.requestSubmit();
    } else if (action === 'island-access') {
      accessOpen = true;
      editorMenuOpen = false;
      render();
    } else if (action === 'access-close' || action === 'access-backdrop' && event.target === target) {
      accessOpen = false;
      render();
    } else if (action === 'access-save' && activeStory) {
      const published = !!container.querySelector('#story-published-toggle')?.checked;
      try {
        activeStory = await api(`/api/stories/${encodeURIComponent(activeStory.id)}`, 'PATCH', { published });
        draft = { ...draft, published };
        accessOpen = false;
        await loadStories();
        if (container?.isConnected) render();
      } catch (err) { setError(err.message || 'Не удалось изменить доступ'); }
    } else if (action === 'island-delete' && activeStory && window.confirm('Удалить файл истории?')) {
      try {
        await api(`/api/stories/${encodeURIComponent(activeStory.id)}`, 'DELETE');
        activeStory = null;
        draft = null;
        editorMenuOpen = false;
        await loadStories();
      } catch (err) { setError(err.message || 'Не удалось удалить файл'); }
    } else if (action === 'edit') {
      editing = true;
      render();
    } else if (action === 'cancel-edit') {
      editing = false;
      editorMenuOpen = false;
      render();
    } else if (action === 'editor-menu') {
      editorMenuOpen = !editorMenuOpen;
      render();
    } else if (action === 'save') {
      container.querySelector('#story-editor')?.requestSubmit();
    } else if (action === 'comment-open') {
      commentOpen = true;
      render();
      container.querySelector('#story-comment-form textarea')?.focus();
    } else if (action === 'access') {
      activeStory = null;
      editing = false;
      showingReaders = true;
      await loadReaders();
    } else if (action === 'projects') {
      activeStory = null;
      editing = false;
      showingReaders = false;
      modal = '';
      error = '';
      render();
    } else if (action === 'toggle-publish' && activeStory) {
      try {
        activeStory = await api(`/api/stories/${encodeURIComponent(activeStory.id)}`, 'PATCH', {
          published: !activeStory.published,
        });
        await loadStories();
        if (container?.isConnected) render();
      } catch (err) {
        setError(err.message || 'Не удалось изменить публикацию');
      }
    } else if (action === 'delete' && activeStory && window.confirm('Удалить историю вместе с комментариями?')) {
      try {
        const result = await api(`/api/stories/${encodeURIComponent(activeStory.id)}`, 'DELETE');
        success = result.storage_warning || '';
        activeStory = null;
        await loadStories();
      } catch (err) {
        setError(err.message || 'Не удалось удалить историю');
      }
    } else if (action === 'revoke') {
      try {
        await api(`/api/stories/access/${encodeURIComponent(target.dataset.userId)}`, 'DELETE');
        await loadReaders();
      } catch (err) {
        setError(err.message || 'Не удалось отозвать доступ');
      }
    }
  }

  function onChange(event) {
    if (event.target.id !== 'story-project-filter') return;
    selectedProjectId = event.target.value;
    activeStory = null;
    modal = '';
    error = '';
    render();
    loadStories();
  }

  function init(elementId, admin = false) {
    container = document.getElementById(elementId);
    isAdmin = admin === true;
    if (!container) return;
    selectedProjectId = '';
    if (boundTo !== container) {
      boundTo = container;
      container.addEventListener('click', onClick);
      container.addEventListener('submit', onSubmit);
      container.addEventListener('change', onChange);
      container.addEventListener('input', (event) => {
        const field = event.target;
        if (!field.closest('#story-editor')) return;
        draft = { ...draft, [field.name]: field.value };
        dirty = true;
        paintCapsule();
      });
      container.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && editing) {
          event.preventDefault();
          container.querySelector('#story-editor')?.requestSubmit();
        }
      });
    }
    activeStory = null;
    editing = false;
    commentOpen = false;
    editorMenuOpen = false;
    dirty = false;
    showingReaders = false;
    modal = '';
    error = '';
    success = '';
    render();
    loadWorkspace();
  }

  function leave() {
    container = null;
    boundTo = null;
    paintCapsule();
    pendingQuote = { quote: '', prefix: '', suffix: '' };
  }

  document.addEventListener('selectionchange', selectionChanged);
  window.visualViewport?.addEventListener('resize', fitEditor);
  window.visualViewport?.addEventListener('scroll', fitEditor);
  window.addEventListener('resize', fitEditor);
  return { init, leave };
})();
