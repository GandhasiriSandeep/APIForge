-- What an entry is about may be deleted later, so its team and name are kept
-- with it. No foreign key, for the same reason.
ALTER TABLE audit_log
  ADD COLUMN team_id BIGINT NULL AFTER entity_id,
  ADD COLUMN entity_name VARCHAR(255) NULL AFTER team_id,
  ADD KEY ix_audit_log_team (team_id, id);

UPDATE audit_log a JOIN teams t ON a.entity_type = 'team' AND t.id = a.entity_id SET a.team_id = t.id, a.entity_name = t.name;
UPDATE audit_log a JOIN collections c ON a.entity_type = 'collection' AND c.id = a.entity_id SET a.team_id = c.team_id, a.entity_name = c.name;
UPDATE audit_log a JOIN environments e ON a.entity_type = 'environment' AND e.id = a.entity_id SET a.team_id = e.team_id, a.entity_name = e.name;
