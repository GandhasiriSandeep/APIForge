-- APIForge Phase 1 schema (load testing tables come in Phase 2).
--
-- Foreign keys are declared as table constraints on purpose: MySQL 8 parses
-- but silently ignores the inline `col BIGINT REFERENCES t(id)` form.
--
-- Rows inside a collection are deleted with it. Users and teams cannot be
-- deleted while something still refers to them.

CREATE TABLE users (
  id                BIGINT PRIMARY KEY AUTO_INCREMENT,
  sso_id            VARCHAR(255) NOT NULL,
  email             VARCHAR(255) NOT NULL,
  display_name      VARCHAR(255),
  avatar_url        VARCHAR(500),
  is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,  -- may edit global environments
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_sso_id (sso_id),
  UNIQUE KEY uq_users_email (email)
);

CREATE TABLE teams (
  id         BIGINT PRIMARY KEY AUTO_INCREMENT,
  name       VARCHAR(255) NOT NULL,
  slug       VARCHAR(100) NOT NULL,
  created_by BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_teams_slug (slug),
  CONSTRAINT fk_teams_created_by FOREIGN KEY (created_by) REFERENCES users (id)
);

CREATE TABLE team_members (
  team_id   BIGINT NOT NULL,
  user_id   BIGINT NOT NULL,
  role      ENUM('owner','admin','member','viewer') NOT NULL DEFAULT 'member',
  joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (team_id, user_id),
  CONSTRAINT fk_team_members_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
  CONSTRAINT fk_team_members_user FOREIGN KEY (user_id) REFERENCES users (id)
);

CREATE TABLE environments (
  id         BIGINT PRIMARY KEY AUTO_INCREMENT,
  scope      ENUM('personal','team','global') NOT NULL DEFAULT 'personal',
  team_id    BIGINT NULL,
  user_id    BIGINT NULL,
  name       VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_environments_team FOREIGN KEY (team_id) REFERENCES teams (id),
  CONSTRAINT fk_environments_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT ck_environments_owner CHECK (
    (scope = 'personal' AND user_id IS NOT NULL AND team_id IS NULL) OR
    (scope = 'team'     AND team_id IS NOT NULL AND user_id IS NULL) OR
    (scope = 'global'   AND team_id IS NULL     AND user_id IS NULL)
  )
);

CREATE TABLE environment_variables (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  environment_id BIGINT NOT NULL,
  var_key        VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,  -- case-sensitive
  var_value      TEXT,                            -- AES-256 ciphertext when is_secret
  is_secret      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_environment_variables_key (environment_id, var_key),
  CONSTRAINT fk_environment_variables_env FOREIGN KEY (environment_id) REFERENCES environments (id) ON DELETE CASCADE
);

CREATE TABLE collections (
  id            BIGINT PRIMARY KEY AUTO_INCREMENT,
  team_id       BIGINT NULL,
  owner_user_id BIGINT NULL,
  name          VARCHAR(255) NOT NULL,
  description   TEXT,
  is_public     BOOLEAN NOT NULL DEFAULT FALSE,   -- listed in the marketplace
  forked_from   BIGINT NULL,
  created_by    BIGINT NOT NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_collections_public (is_public),
  CONSTRAINT fk_collections_team FOREIGN KEY (team_id) REFERENCES teams (id),
  CONSTRAINT fk_collections_owner FOREIGN KEY (owner_user_id) REFERENCES users (id),
  CONSTRAINT fk_collections_forked_from FOREIGN KEY (forked_from) REFERENCES collections (id) ON DELETE SET NULL,
  CONSTRAINT fk_collections_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT ck_collections_one_owner CHECK ((team_id IS NULL) <> (owner_user_id IS NULL))
);

CREATE TABLE collection_permissions (
  id            BIGINT PRIMARY KEY AUTO_INCREMENT,
  collection_id BIGINT NOT NULL,
  team_id       BIGINT NULL,
  user_id       BIGINT NULL,
  permission    ENUM('viewer','editor','admin') NOT NULL,
  granted_by    BIGINT NOT NULL,
  granted_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_collection_permissions_team (collection_id, team_id),
  UNIQUE KEY uq_collection_permissions_user (collection_id, user_id),
  CONSTRAINT fk_collection_permissions_collection FOREIGN KEY (collection_id) REFERENCES collections (id) ON DELETE CASCADE,
  CONSTRAINT fk_collection_permissions_team FOREIGN KEY (team_id) REFERENCES teams (id),
  CONSTRAINT fk_collection_permissions_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_collection_permissions_granted_by FOREIGN KEY (granted_by) REFERENCES users (id),
  CONSTRAINT ck_collection_permissions_one_grantee CHECK ((team_id IS NULL) <> (user_id IS NULL))
);

CREATE TABLE folders (
  id            BIGINT PRIMARY KEY AUTO_INCREMENT,
  collection_id BIGINT NOT NULL,
  parent_id     BIGINT NULL,
  name          VARCHAR(255) NOT NULL,
  order_index   INT NOT NULL DEFAULT 0,
  CONSTRAINT fk_folders_collection FOREIGN KEY (collection_id) REFERENCES collections (id) ON DELETE CASCADE,
  CONSTRAINT fk_folders_parent FOREIGN KEY (parent_id) REFERENCES folders (id) ON DELETE CASCADE
);

CREATE TABLE proto_files (
  id            BIGINT PRIMARY KEY AUTO_INCREMENT,
  collection_id BIGINT NOT NULL,
  file_name     VARCHAR(255) NOT NULL,
  object_key    VARCHAR(500) NOT NULL,            -- location in MinIO
  uploaded_by   BIGINT NOT NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_proto_files_collection FOREIGN KEY (collection_id) REFERENCES collections (id) ON DELETE CASCADE,
  CONSTRAINT fk_proto_files_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users (id)
);

CREATE TABLE api_definitions (
  id                 BIGINT PRIMARY KEY AUTO_INCREMENT,
  collection_id      BIGINT NOT NULL,
  folder_id          BIGINT NULL,
  name               VARCHAR(255) NOT NULL,
  protocol           ENUM('http','grpc') NOT NULL DEFAULT 'http',
  current_version_id BIGINT NULL,                 -- constraint added below
  order_index        INT NOT NULL DEFAULT 0,
  created_by         BIGINT NOT NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_api_definitions_collection FOREIGN KEY (collection_id) REFERENCES collections (id) ON DELETE CASCADE,
  CONSTRAINT fk_api_definitions_folder FOREIGN KEY (folder_id) REFERENCES folders (id) ON DELETE CASCADE,
  CONSTRAINT fk_api_definitions_created_by FOREIGN KEY (created_by) REFERENCES users (id)
);

CREATE TABLE api_versions (
  id                 BIGINT PRIMARY KEY AUTO_INCREMENT,
  api_definition_id  BIGINT NOT NULL,
  version_number     INT NOT NULL,
  version_tag        VARCHAR(50),
  method             ENUM('GET','POST','PUT','PATCH','DELETE','OPTIONS','HEAD') NULL,  -- NULL for gRPC
  url                TEXT NOT NULL,               -- host:port for gRPC
  headers            JSON,                        -- metadata for gRPC
  query_params       JSON,
  body_type          ENUM('none','json','form-data','urlencoded','raw','binary') NOT NULL DEFAULT 'none',
  body_content       LONGTEXT,
  auth_config        JSON,
  proto_file_id      BIGINT NULL,
  grpc_service       VARCHAR(255),
  grpc_method        VARCHAR(255),
  change_comment     TEXT NOT NULL,
  is_breaking_change BOOLEAN NOT NULL DEFAULT FALSE,
  created_by         BIGINT NOT NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_api_versions_number (api_definition_id, version_number),
  CONSTRAINT fk_api_versions_definition FOREIGN KEY (api_definition_id) REFERENCES api_definitions (id) ON DELETE CASCADE,
  CONSTRAINT fk_api_versions_proto_file FOREIGN KEY (proto_file_id) REFERENCES proto_files (id) ON DELETE SET NULL,
  CONSTRAINT fk_api_versions_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT ck_api_versions_comment CHECK (CHAR_LENGTH(TRIM(change_comment)) > 0)
);

ALTER TABLE api_definitions
  ADD CONSTRAINT fk_api_definitions_current_version
  FOREIGN KEY (current_version_id) REFERENCES api_versions (id) ON DELETE SET NULL;

CREATE TABLE version_comments (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  api_version_id BIGINT NOT NULL,
  parent_id      BIGINT NULL,
  user_id        BIGINT NOT NULL,
  body           TEXT NOT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_version_comments_version FOREIGN KEY (api_version_id) REFERENCES api_versions (id) ON DELETE CASCADE,
  CONSTRAINT fk_version_comments_parent FOREIGN KEY (parent_id) REFERENCES version_comments (id) ON DELETE CASCADE,
  CONSTRAINT fk_version_comments_user FOREIGN KEY (user_id) REFERENCES users (id)
);

-- Kept for 30 days. environment_name is a snapshot, so history still says which
-- environment was active after that environment is renamed or deleted.
CREATE TABLE request_history (
  id                 BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id            BIGINT NOT NULL,
  api_version_id     BIGINT NULL,                 -- NULL for an unsaved request
  environment_id     BIGINT NULL,
  environment_name   VARCHAR(255),
  resolved_variables JSON,                        -- secret values are masked before saving
  protocol           ENUM('http','grpc') NOT NULL DEFAULT 'http',
  method             VARCHAR(255) NOT NULL,
  url                TEXT NOT NULL,
  request_headers    JSON,
  request_body       LONGTEXT,
  response_status    INT,
  response_time_ms   INT,
  response_headers   JSON,
  response_body      LONGTEXT,
  error_message      TEXT,
  executed_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_request_history_user (user_id, executed_at),
  KEY ix_request_history_expiry (executed_at),
  CONSTRAINT fk_request_history_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_request_history_version FOREIGN KEY (api_version_id) REFERENCES api_versions (id) ON DELETE SET NULL,
  CONSTRAINT fk_request_history_env FOREIGN KEY (environment_id) REFERENCES environments (id) ON DELETE SET NULL
);

CREATE TABLE notification_channels (
  id         BIGINT PRIMARY KEY AUTO_INCREMENT,
  team_id    BIGINT NOT NULL,
  type       ENUM('email','slack') NOT NULL,
  target     TEXT NOT NULL,                       -- AES-256 ciphertext: address or webhook URL
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notification_channels_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
  CONSTRAINT fk_notification_channels_created_by FOREIGN KEY (created_by) REFERENCES users (id)
);

CREATE TABLE audit_log (
  id          BIGINT PRIMARY KEY AUTO_INCREMENT,
  actor_id    BIGINT NULL,                        -- NULL for system actions
  action      VARCHAR(100) NOT NULL,              -- e.g. "secret.used"
  entity_type VARCHAR(50) NOT NULL,
  entity_id   BIGINT NULL,
  metadata    JSON,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_audit_log_entity (entity_type, entity_id, created_at),
  KEY ix_audit_log_actor (actor_id, created_at),
  CONSTRAINT fk_audit_log_actor FOREIGN KEY (actor_id) REFERENCES users (id)
);
