CREATE TABLE IF NOT EXISTS codeflow_ui_design_records (
  id VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  record_kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  status VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  updated_at VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  body JSON NOT NULL,
  PRIMARY KEY (id),
  KEY ui_design_owned_kind (owner_id, record_kind, updated_at, id),
  KEY ui_design_recovery (record_kind, status, id)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
