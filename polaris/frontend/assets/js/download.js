/* Скачивание объекта Storage.
   В Telegram WebView ссылка blob: с атрибутом download файл не сохраняет (пишет «скачано», а файла нет),
   поэтому берём у сервера короткоживущую подписанную ссылку и отдаём её нативному Telegram.WebApp.downloadFile
   (Telegram сам скачает и положит файл в загрузки). В обычном браузере — обычная ссылка со скачиванием. */
window.PolarisDownload = (() => {
  'use strict';

  function headers() {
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

  async function getLink(objectId, kind = 'download-link') {
    let response;
    try {
      response = await fetch(`/api/storage/objects/${encodeURIComponent(objectId)}/${kind}`,
        { method: 'POST', headers: headers(), cache: 'no-store' });
    } catch (e) {
      throw new Error('Нет связи с сервером Polaris');
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = payload.detail ?? payload.message ?? `HTTP ${response.status}`;
      const error = new Error(typeof detail === 'object' ? (detail.message || 'Ошибка запроса') : String(detail));
      error.status = response.status;  // например, 415: файл не воспроизводится в плеере
      throw error;
    }
    return payload.data ?? payload;
  }

  /* Результат: 'started' — Telegram начал скачивание, 'cancelled' — пользователь отказался,
     'external' — старый клиент Telegram: ссылка открыта во внешнем браузере, 'browser' — обычный браузер. */
  async function start(objectId, fileName) {
    const link = await getLink(objectId);
    const url = new URL(link.path, window.location.origin).href;
    const name = fileName || link.file_name || 'file';
    const tg = window.Telegram?.WebApp;
    if (tg?.initData) {
      if (typeof tg.downloadFile === 'function' && tg.isVersionAtLeast?.('8.0')) {
        return new Promise((resolve) => {
          tg.downloadFile({ url, file_name: name }, (accepted) => resolve(accepted ? 'started' : 'cancelled'));
        });
      }
      tg.openLink(url);
      return 'external';
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return 'browser';
  }

  const MESSAGES = {
    started: (name) => `«${name}»: скачивание запущено — файл появится в загрузках Telegram`,
    cancelled: () => 'Скачивание отменено',
    external: (name) => `«${name}» открыт во внешнем браузере — там и скачается`,
    browser: (name) => `«${name}» скачивается`,
  };

  const message = (result, name) => (MESSAGES[result] || MESSAGES.browser)(name);

  /* Ссылка для встроенного плеера (видео): на несколько часов и с поддержкой Range — плеер докачивает и перематывает сам */
  async function mediaLink(objectId) {
    const l = await getLink(objectId, 'media-link');
    return { url: new URL(l.path, window.location.origin).href, file_name: l.file_name, content_type: l.content_type, size: l.size, expires_in: l.expires_in };
  }

  /* Короткоживущий URL без заголовков авторизации — чтобы браузер сам грузил картинку в <img> */
  async function link(objectId) {
    const l = await getLink(objectId);
    return { url: new URL(l.path, window.location.origin).href, file_name: l.file_name, expires_in: l.expires_in };
  }

  return { start, message, link, mediaLink };
})();
