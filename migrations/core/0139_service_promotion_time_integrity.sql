-- ARC-113: compare promotion windows as actual UTC instants.

DROP TRIGGER trg_service_promo_validate_insert;
DROP TRIGGER trg_service_promo_validate_update;

CREATE TRIGGER trg_service_promo_validate_insert
BEFORE INSERT ON service_promo_prices
FOR EACH ROW
BEGIN
  SELECT CASE
    WHEN NEW.promo_price_halalas < 0
      THEN RAISE(ABORT, 'service_promo_prices:promo_price_negative')

    WHEN NEW.catalog_price_halalas < 0
      THEN RAISE(ABORT, 'service_promo_prices:catalog_price_negative')

    WHEN julianday(NEW.starts_at) IS NULL
      OR julianday(NEW.ends_at) IS NULL
      OR julianday(NEW.ends_at) < julianday(NEW.starts_at)
      THEN RAISE(ABORT, 'service_promo_prices:invalid_window')
  END;
END;

CREATE TRIGGER trg_service_promo_validate_update
BEFORE UPDATE ON service_promo_prices
FOR EACH ROW
BEGIN
  SELECT CASE
    WHEN NEW.promo_price_halalas < 0
      THEN RAISE(ABORT, 'service_promo_prices:promo_price_negative')

    WHEN NEW.catalog_price_halalas < 0
      THEN RAISE(ABORT, 'service_promo_prices:catalog_price_negative')

    WHEN (
      NEW.starts_at IS NOT OLD.starts_at
      OR NEW.ends_at IS NOT OLD.ends_at
    )
    AND (
      julianday(NEW.starts_at) IS NULL
      OR julianday(NEW.ends_at) IS NULL
      OR julianday(NEW.ends_at) < julianday(NEW.starts_at)
    )
      THEN RAISE(ABORT, 'service_promo_prices:invalid_window')
  END;
END;
