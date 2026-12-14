-- ARC-113: service promotion atomicity and booking authority.

CREATE TABLE service_promo_write_guard (
  id TEXT NOT NULL PRIMARY KEY CHECK (0)
);

CREATE TRIGGER trg_avrev_service_promo_prices_insert
AFTER INSERT ON service_promo_prices
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND (1);

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE (1)
     AND NOT EXISTS (
       SELECT 1
         FROM booking_availability_revisions
        WHERE salon_id = NEW.salon_id
     );
END;

CREATE TRIGGER trg_avrev_service_promo_prices_delete
AFTER DELETE ON service_promo_prices
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = OLD.salon_id
     AND (1);

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT OLD.salon_id, 1
   WHERE (1)
     AND NOT EXISTS (
       SELECT 1
         FROM booking_availability_revisions
        WHERE salon_id = OLD.salon_id
     );
END;

CREATE TRIGGER trg_avrev_service_promo_prices_update
AFTER UPDATE OF service_id, catalog_price_halalas, promo_price_halalas, starts_at, ends_at, is_active
ON service_promo_prices
WHEN (NEW.service_id IS NOT OLD.service_id
 OR NEW.catalog_price_halalas IS NOT OLD.catalog_price_halalas
 OR NEW.promo_price_halalas IS NOT OLD.promo_price_halalas
 OR NEW.starts_at IS NOT OLD.starts_at
 OR NEW.ends_at IS NOT OLD.ends_at
 OR NEW.is_active IS NOT OLD.is_active)
BEGIN
  
  UPDATE booking_availability_revisions
     SET revision = revision + 1
   WHERE salon_id = NEW.salon_id
     AND (1);

  INSERT INTO booking_availability_revisions (
    salon_id, revision
  )
  SELECT NEW.salon_id, 1
   WHERE (1)
     AND NOT EXISTS (
       SELECT 1
         FROM booking_availability_revisions
        WHERE salon_id = NEW.salon_id
     );
END;

CREATE TRIGGER trg_avsrc_promo_insert_guard
BEFORE INSERT ON service_promo_prices
WHEN EXISTS (
  SELECT 1
    FROM service_promo_prices existing
   WHERE (
     existing.id = NEW.id
     AND existing.salon_id IS NOT NEW.salon_id
   )
   OR (
     existing.rowid = NEW.rowid
     AND (
       existing.id IS NOT NEW.id
       OR existing.salon_id IS NOT NEW.salon_id
     )
   )
   OR (
     existing.salon_id = NEW.salon_id
     AND existing.service_id = NEW.service_id
     AND existing.id IS NOT NEW.id
     AND existing.is_active = 1
     AND NEW.is_active = 1
   )
)
BEGIN
  SELECT RAISE(ABORT, 'service_promo_source_conflict');
END;

CREATE TRIGGER trg_avsrc_promo_update_guard
BEFORE UPDATE ON service_promo_prices
WHEN
  NEW.id IS NOT OLD.id
  OR NEW.salon_id IS NOT OLD.salon_id
  OR NEW.rowid IS NOT OLD.rowid
  OR EXISTS (
    SELECT 1
      FROM service_promo_prices existing
     WHERE existing.rowid <> OLD.rowid
       AND existing.salon_id = NEW.salon_id
       AND existing.service_id = NEW.service_id
       AND existing.is_active = 1
       AND NEW.is_active = 1
  )
BEGIN
  SELECT RAISE(ABORT, 'service_promo_source_conflict');
END;
