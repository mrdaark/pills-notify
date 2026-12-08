-- A legacy import may have truncated a dose or missed a pending clarification.
-- Preserve those drafts and all active courses; require a new explicit review of drafts.
UPDATE courses
SET spec = json_set(
      spec, '$.approvalRequired', json('true'), '$.approved', json('false'), '$.note',
      CASE WHEN length(coalesce(json_extract(spec, '$.note'), '')) <= 1000 THEN
        trim('Черновик из старого импорта: сверь дозу, указания и уточнения с исходным назначением.'
             || char(10) || coalesce(json_extract(spec, '$.note'), ''))
      ELSE json_extract(spec, '$.note') END
    ),
    revision = revision + 1
WHERE source LIKE 'md:%'
  AND NOT EXISTS (SELECT 1 FROM versions WHERE course_id = courses.id);
