CREATE TABLE student_separations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_a INTEGER NOT NULL REFERENCES students (student_id),
  student_b INTEGER NOT NULL REFERENCES students (student_id),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (student_a < student_b),
  UNIQUE (student_a, student_b)
);
CREATE INDEX idx_sep_b ON student_separations (student_b);
