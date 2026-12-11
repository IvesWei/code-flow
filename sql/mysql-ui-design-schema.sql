CREATE TABLE IF NOT EXISTS codeflow_ui_design_records (
  row_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  id VARCHAR(36) NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  record_kind VARCHAR(32) NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  status VARCHAR(32) NOT NULL,
  created_at VARCHAR(24) NOT NULL,
  updated_at VARCHAR(24) NOT NULL,
  body MEDIUMTEXT NULL,
  PRIMARY KEY (row_id),
  UNIQUE KEY uk_ui_design_id (id),
  KEY ui_design_owned_kind (owner_id, record_kind, updated_at, id),
  KEY ui_design_recovery (record_kind, status, id)
) ENGINE=InnoDB COMMENT='UI设计模块记录';
