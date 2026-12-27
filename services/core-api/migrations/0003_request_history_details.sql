-- More than one environment applies to a run, and a run is opened again from
-- the request as it was typed. History was not written before this migration.
ALTER TABLE request_history
  DROP FOREIGN KEY fk_request_history_env,
  DROP COLUMN environment_id,
  DROP COLUMN environment_name,
  DROP COLUMN request_headers,
  DROP COLUMN request_body,
  DROP COLUMN response_headers,
  DROP COLUMN response_body,
  DROP COLUMN error_message,
  ADD COLUMN request JSON,       -- as typed, with its {{variables}} and without typed credentials
  ADD COLUMN left_out JSON,      -- parts of the request that were not kept
  ADD COLUMN environments JSON,  -- scope and name at the time of the run
  ADD COLUMN result JSON,        -- the response or the error, with secret values masked
  ADD KEY ix_request_history_page (user_id, id),
  DROP KEY ix_request_history_user;
