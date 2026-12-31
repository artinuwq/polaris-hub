CREATE TABLE IF NOT EXISTS story_readers (
    user_id     INTEGER PRIMARY KEY,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS story_projects (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL COLLATE NOCASE UNIQUE,
    theme       TEXT NOT NULL CHECK (theme IN ('protocol_alpha', 'architect')),
    folder_key  TEXT NOT NULL UNIQUE,
    created_at  TEXT NOT NULL
);

INSERT OR IGNORE INTO story_projects (id, name, theme, folder_key, created_at)
VALUES (
    '00000000-0000-0000-0000-000000000001',
    'Общие истории',
    'architect',
    'projects/Общие истории--default',
    datetime('now')
);

CREATE TABLE IF NOT EXISTS stories (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    project_id          TEXT NOT NULL REFERENCES story_projects(id),
    storage_object_id   TEXT NOT NULL,
    owner_id            INTEGER NOT NULL,
    published           INTEGER NOT NULL DEFAULT 0,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stories_project_published_updated
    ON stories(project_id, published, updated_at DESC);

CREATE TABLE IF NOT EXISTS story_comments (
    id              TEXT PRIMARY KEY,
    story_id        TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    user_id         INTEGER NOT NULL,
    author_name     TEXT NOT NULL DEFAULT '',
    quote           TEXT NOT NULL DEFAULT '',
    quote_prefix    TEXT NOT NULL DEFAULT '',
    quote_suffix    TEXT NOT NULL DEFAULT '',
    body            TEXT NOT NULL,
    story_updated_at TEXT NOT NULL,
    created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_story_comments_story_created
    ON story_comments(story_id, created_at);
