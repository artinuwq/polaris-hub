-- Вложенные папки Story. Отдельная таблица: миграции выполняются при каждом старте,
-- поэтому ALTER TABLE здесь использовать нельзя.
CREATE TABLE IF NOT EXISTS story_folder_links (
    project_id  TEXT PRIMARY KEY REFERENCES story_projects(id) ON DELETE CASCADE,
    parent_id   TEXT NOT NULL REFERENCES story_projects(id) ON DELETE CASCADE
);
