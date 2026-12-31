# Polaris

Документация проекта Polaris.

## Установка одной командой (curl)

На Linux-сервере:

```bash
curl -fsSL https://raw.githubusercontent.com/artinuwq/polaris-hub/main/install.sh | sudo bash
```

Скрипт скачает репозиторий в `/opt/polaris-hub`, поставит зависимости и спросит только:
- токен бота (`@BotFather`)
- ваш Telegram user id (`@userinfobot`)

Дальше сам создаст `.env`, venv и systemd-сервис `polaris`.

### Без вопросов

```bash
curl -fsSL https://raw.githubusercontent.com/artinuwq/polaris-hub/main/install.sh \
  | sudo bash -s -- \
      --token '123456:ABC-TOKEN' \
      --admin-id '987654321'
```

Проверка: `python3 /opt/polaris-hub/polaris/scripts/doctor.py`  
Сервис: `systemctl status polaris`  
Обновление: в боте `/update`

## Удаление

```bash
curl -fsSL https://raw.githubusercontent.com/artinuwq/polaris-hub/main/uninstall.sh | sudo bash
```

Без подтверждения:

```bash
curl -fsSL https://raw.githubusercontent.com/artinuwq/polaris-hub/main/uninstall.sh | sudo bash -s -- --yes
```

## Структура
- Backend: Python/FastAPI
- Bot: Telegram Bot API
- Frontend: Mini App HTML/CSS/JS
- Data: SQLite + миграции

## Истории

Владелец может публиковать рассказы, хранить их в Polaris Storage по папкам проектов с двумя темами читателя и выдавать друзьям ограниченный доступ по Telegram ID. Комментарии к выделенным фрагментам видны только владельцу. Подробнее: [docs/stories.md](docs/stories.md).

## Резервные копии

`python scripts/backup.py export --encrypt` / `inspect` / `restore` / `rollback` — см. [../docs/backup.md](../docs/backup.md). Архив конфиденциален.
