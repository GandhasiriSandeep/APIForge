-- Messages to send. A row is written together with the version it announces, so
-- none is lost when the server stops or a target is down.
CREATE TABLE notification_deliveries (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  channel_id      BIGINT NOT NULL,
  api_version_id  BIGINT NOT NULL,
  status          ENUM('pending','sent','failed') NOT NULL DEFAULT 'pending',
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_error      VARCHAR(500),
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_notification_deliveries (channel_id, api_version_id),
  KEY ix_notification_deliveries_due (status, next_attempt_at),
  CONSTRAINT fk_notification_deliveries_channel FOREIGN KEY (channel_id) REFERENCES notification_channels (id) ON DELETE CASCADE,
  CONSTRAINT fk_notification_deliveries_version FOREIGN KEY (api_version_id) REFERENCES api_versions (id) ON DELETE CASCADE
);
