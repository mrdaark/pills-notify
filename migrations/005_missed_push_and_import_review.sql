CREATE TABLE push_misses (
  missed_at INTEGER NOT NULL
);
CREATE INDEX push_misses_recent ON push_misses(missed_at);

-- Keep user-entered values and history; incomplete drafts from an older importer need a full review.
UPDATE courses
SET spec = json_set(
      spec, '$.approvalRequired', json('true'), '$.approved', json('false'), '$.note',
      CASE WHEN length(coalesce(json_extract(spec, '$.note'), '')) <= 1000 THEN
        trim('После обновления импорта сверь с исходником все слоты и открытые уточнения.'
             || char(10) || coalesce(json_extract(spec, '$.note'), ''))
      ELSE json_extract(spec, '$.note') END
    ),
    revision = revision + 1
WHERE source LIKE 'md:%'
  AND NOT EXISTS (SELECT 1 FROM versions WHERE course_id = courses.id);
