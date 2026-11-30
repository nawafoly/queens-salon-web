-- A complete attendance read may span HTTP requests. A revision protects the
-- ordered record set against inserts, edits and deletes between those requests.
CREATE TABLE attendance_read_revision (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision INTEGER NOT NULL CHECK (revision >= 0)
);
INSERT INTO attendance_read_revision (singleton, revision) VALUES (1, 0);
CREATE TRIGGER trg_attendance_read_insert AFTER INSERT ON attendance_records
BEGIN
  UPDATE attendance_read_revision SET revision = revision + 1 WHERE singleton = 1;
END;
CREATE TRIGGER trg_attendance_read_update AFTER UPDATE ON attendance_records
BEGIN
  UPDATE attendance_read_revision SET revision = revision + 1 WHERE singleton = 1;
END;
CREATE TRIGGER trg_attendance_read_delete AFTER DELETE ON attendance_records
BEGIN
  UPDATE attendance_read_revision SET revision = revision + 1 WHERE singleton = 1;
END;
