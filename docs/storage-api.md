# Polaris Storage API

Документ описывает два внешних интерфейса Polaris Storage:

1. **Management API** (`/api/storage/*`) — административные операции Mini App и сайта.
2. **S3-compatible API** (`/s3/*` по умолчанию) — доступ к объектам по AWS Signature V4 для Polaris Forge, SDK и CLI.

Оба интерфейса работают с одним Storage Core. Telegram Backend хранит физические блоки; SQLite хранит bucket-ы, ключи объектов, метаданные и связи с блоками. Внутренние Telegram `file_id`, `message_id`, `chat_id` клиентам не раскрываются.

## 1. Общие правила

- Bucket — корень пространства имён. Вложенные папки виртуальны и определяются префиксами ключей с `/`.
- Ключ объекта — UTF-8 до 1024 байт; управляющие символы, ведущий `/`, пустые сегменты `//` и сегменты `.`/`..` запрещены для путей файлового менеджера.
- Папка представляется общим префиксом. Пустая папка может иметь объект-маркер с ключом, заканчивающимся на `/`.
- Удаление и перемещение папки затрагивают все объекты с соответствующим префиксом.
- Ошибка конфликта назначения не перезаписывает существующий объект.
- S3 CopyObject — копирование, а не перемещение. Для перемещения клиент копирует все объекты, проверяет успешность копирования и только затем удаляет исходные объекты.

## 2. Management API

### Авторизация и формат ответа

Все management-маршруты требуют администратора: Telegram Mini App `initData` (`X-Telegram-Init-Data`) или `X-Polaris-Token`. S3 Access Key не является токеном администратора и не даёт доступ к management API.

Успех: `{"success": true, "data": ...}`. Ошибка: HTTP status и `detail`; валидация может вернуть `detail: {"message": "...", "errors": {"field": "..."}}`. Секреты и ответы с одноразовыми ключами получают `Cache-Control: no-store`.

### Список методов

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/storage/status` | Состояние компонентов, статистика, restart_required |
| GET | `/api/storage/config` | Конфигурация; секреты маскированы |
| PUT | `/api/storage/config` | Проверка изменений и diff; `{changes, confirm}` |
| POST | `/api/storage/test` | Тесты Storage и S3; `{steps?, use_saved?}` |
| GET | `/api/storage/buckets` | Список bucket-ов и статистика |
| POST | `/api/storage/buckets` | Создать bucket; `{name}` |
| GET | `/api/storage/buckets/{bucket}` | Сведения о bucket |
| DELETE | `/api/storage/buckets/{bucket}` | Удалить только пустой bucket |
| GET | `/api/storage/buckets/{bucket}/objects` | Плоский список; `prefix`, `after`, `limit` |
| GET | `/api/storage/buckets/{bucket}/browse` | Папки и файлы текущего уровня; `prefix`, `cursor`, `limit` |
| POST | `/api/storage/buckets/{bucket}/folders` | Создать маркер папки; `{prefix}` |
| DELETE | `/api/storage/buckets/{bucket}/folders` | Удалить все объекты папки; `prefix` |
| POST | `/api/storage/buckets/{bucket}/move` | Переименовать/переместить файл или папку внутри bucket |
| PUT | `/api/storage/buckets/{bucket}/upload` | Загрузить тело запроса как объект; `key` в query |
| POST | `/api/storage/buckets/{bucket}/multipart` | Начать multipart; `{key, content_type}` |
| PUT | `/api/storage/multipart/{id}/parts/{number}` | Передать часть; тело запроса — байты |
| POST | `/api/storage/multipart/{id}/complete` | Собрать объект; `{parts:[{part_number, etag}]}` |
| GET | `/api/storage/objects/{id}` | Метаданные объекта |
| DELETE | `/api/storage/objects/{id}` | Удалить объект |
| GET | `/api/storage/objects/{id}/download` | Потоковое скачивание с проверкой SHA-256 |
| POST | `/api/storage/objects/{id}/download-link` | Создать подписанную ссылку скачивания |
| GET | `/api/storage/download/{token}` | Скачать по подписанному токену |
| POST | `/api/storage/objects/{id}/media-link` | Ссылка на потоковое воспроизведение |
| GET | `/api/storage/media/{token}` | Воспроизведение с поддержкой Range |
| GET | `/api/storage/credentials` | Список Access Keys без секретов |
| POST | `/api/storage/credentials` | Создать Access Key; secret возвращается один раз |
| POST | `/api/storage/credentials/{id}/revoke` | Отозвать ключ |
| POST | `/api/storage/credentials/{id}/rotate` | Выпустить новый секрет |
| PATCH | `/api/storage/credentials/{id}` | Изменить имя/описание |
| DELETE | `/api/storage/credentials/{id}` | Удалить отозванный ключ |
| GET | `/api/storage/diagnostics` | Диагностика, multipart и recovery |
| POST | `/api/storage/diagnostics/run` | Запустить проверки; `{checks?}` |
| GET | `/api/storage/multipart` | Незавершённые multipart-загрузки |
| POST | `/api/storage/multipart/{upload_id}/abort` | Отменить multipart |

### Перемещение и переименование

`POST /api/storage/buckets/{bucket}/move`

```json
{
  "source": "drafts/old.txt",
  "destination": "documents/final.txt",
  "kind": "object"
}
```

Для папки `kind` равен `folder`, а оба пути оканчиваются на `/`:

```json
{
  "source": "drafts/",
  "destination": "archive/drafts/",
  "kind": "folder"
}
```

Операция меняет ключи в SQLite одной транзакцией: содержимое не скачивается и не загружается повторно, ссылки на физические blob-ы остаются прежними. ID объектов сохраняются. Для папки обновляется каждый ключ с исходным префиксом, включая маркер пустой папки. Папку нельзя переместить внутрь самой себя. Если хотя бы один целевой ключ занят, вся операция отклоняется с `409`; частичного перемещения нет. Перемещение между разными bucket-ами этим management-методом не выполняется.

Успех:

```json
{"success": true, "data": {"moved": 3, "source": "drafts/", "destination": "archive/drafts/", "folder": true}}
```

## 3. S3-compatible API

Endpoint по умолчанию: `https://<host>/s3`. Используется только path-style addressing и SigV4. Полная матрица ограничений, параметры конфигурации, multipart, Range и примеры SDK описаны в [s3-api.md](s3-api.md).

### Поддерживаемые операции

| Группа | Методы |
|---|---|
| Buckets | ListBuckets, CreateBucket, HeadBucket, DeleteBucket, GetBucketLocation |
| Objects | PutObject, GetObject, HeadObject, DeleteObject, DeleteObjects, CopyObject |
| Listing | ListObjects, ListObjectsV2 |
| Multipart | CreateMultipartUpload, UploadPart, CompleteMultipartUpload, AbortMultipartUpload, ListParts, ListMultipartUploads |
| Auth | SigV4 Authorization header и presigned URL |

### CopyObject

Запрос: `PUT /{destination-bucket}/{destination-key}` с заголовком `x-amz-copy-source: /{source-bucket}/{source-key}`.

- Источник должен быть доступен ключу с `ReadObject`.
- Назначение должно быть доступно ключу с `WriteObject`.
- Поддерживается копирование между bucket-ами, если оба доступны ключу.
- Источник остаётся неизменным.
- Копирование потоковое, с повторным использованием дедупликации Storage Core при совпадении содержимого в целевом dedup scope.
- `CopyObject` не является атомарным перемещением и не удаляет источник.
- `UploadPartCopy` пока не поддерживается.

### Перемещение в S3-клиенте

S3 не имеет отдельной атомарной операции RenameObject/MoveObject. Клиент реализует перемещение последовательностью:

1. Получить полный список исходных ключей (для папки — все ключи с префиксом, без delimiter).
2. Проверить, что целевые ключи не существуют.
3. Выполнить CopyObject для каждого ключа.
4. Если копирование не удалось — удалить созданные копии, исходники оставить.
5. Только после успешного копирования всех ключей удалить исходные ключи.

Если удаление исходников частично не удалось, клиент должен сообщить, что копии уже созданы, а часть исходников осталась. Это безопаснее, чем удалять источник до подтверждения копирования.

## 4. Разница двух способов перемещения

| Сценарий | Management API | S3 CopyObject |
|---|---|---|
| Переименование файла в том же bucket | Изменение ключа одной транзакцией SQLite | Копирование содержимого + удаление старого ключа |
| Перемещение папки в том же bucket | Обновление всех ключей одной транзакцией | CopyObject для каждого ключа + удаление исходных |
| Между bucket-ами | Не поддерживается этим endpoint | Поддерживается при наличии ReadObject на источнике и WriteObject на назначении |
| Сохранение ID объекта | Да | Нет, создаётся новый объект |
| Повторная передача содержимого | Нет | Потоковая копия; backend может дедуплицировать блоки |

## 5. Связанные документы

- [Storage architecture](storage.md)
- [S3 API details](s3-api.md)
- [Storage management and Access Keys](storage-management.md)
