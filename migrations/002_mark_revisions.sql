CREATE TABLE mark_revisions (
  event_id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1)
);
CREATE INDEX mark_revisions_day ON mark_revisions(date, course_id);
INSERT INTO mark_revisions (event_id, date, course_id, revision)
  SELECT id, date, course_id, 1 FROM marks;
