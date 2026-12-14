-- ARC-113: rollback all recall effects if any mutation loses its CAS.

CREATE TABLE employee_leave_recall_cas_guard (
  id TEXT NOT NULL PRIMARY KEY CHECK (0)
);
