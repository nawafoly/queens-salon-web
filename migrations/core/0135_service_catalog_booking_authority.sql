-- ARC-113: service catalog changes invalidate stale booking decisions.

CREATE TRIGGER trg_avrev_services_insert
AFTER INSERT ON services
BEGIN
  INSERT INTO booking_availability_revisions (salon_id, revision)
  VALUES (NEW.salon_id, 1)
  ON CONFLICT(salon_id) DO UPDATE SET
    revision = booking_availability_revisions.revision + 1;
END;

CREATE TRIGGER trg_avrev_services_delete
AFTER DELETE ON services
BEGIN
  INSERT INTO booking_availability_revisions (salon_id, revision)
  VALUES (OLD.salon_id, 1)
  ON CONFLICT(salon_id) DO UPDATE SET
    revision = booking_availability_revisions.revision + 1;
END;

CREATE TRIGGER trg_avrev_services_update
AFTER UPDATE OF id, salon_id, name, active, duration_minutes, price_halalas, season_price_halalas, sort_order ON services
WHEN (
  NEW.id IS NOT OLD.id
  OR NEW.salon_id IS NOT OLD.salon_id
  OR NEW.name IS NOT OLD.name
  OR NEW.active IS NOT OLD.active
  OR NEW.duration_minutes IS NOT OLD.duration_minutes
  OR NEW.price_halalas IS NOT OLD.price_halalas
  OR NEW.season_price_halalas IS NOT OLD.season_price_halalas
  OR NEW.sort_order IS NOT OLD.sort_order
)
BEGIN
  INSERT INTO booking_availability_revisions (salon_id, revision)
  VALUES (OLD.salon_id, 1)
  ON CONFLICT(salon_id) DO UPDATE SET
    revision = booking_availability_revisions.revision + 1;

  INSERT INTO booking_availability_revisions (salon_id, revision)
  SELECT NEW.salon_id, 1
  WHERE NEW.salon_id IS NOT OLD.salon_id
  ON CONFLICT(salon_id) DO UPDATE SET
    revision = booking_availability_revisions.revision + 1;
END;
