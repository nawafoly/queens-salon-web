import {
  cleanText,
  normalizeId,
  canonicalIdCandidates,
  dbAll,
  placeholders,
} from '../d1.js';

export function resolveEmployeeAccountStatus(rows) {
  const active = rows.filter(
    row => row.link_status === 'active'
  );

  const pending = rows.filter(
    row => row.link_status === 'pending'
  );

  if (active.length > 1) return 'unknown';

  if (!active.length) {
    if (pending.length > 1) return 'unknown';

    if (pending.length === 1) {
      if (!pending[0].account_status) return 'unknown';

      return pending[0].account_status === 'deleted'
        ? 'deleted'
        : 'pending';
    }

    return 'unlinked';
  }

  const status = cleanText(
    active[0].account_status
  ).toLowerCase();

  return [
    'active',
    'disabled',
    'pending',
    'deleted',
  ].includes(status)
    ? status
    : 'unknown';
}

export async function attachEmployeeAccountStatus(
  db,
  salonId,
  employees,
  allowed = false
) {
  const unknown = () => employees.map(employee => ({
    ...employee,
    account_status: 'unknown',
  }));

  if (!allowed) return unknown();

  const ids = Array.from(new Set(
    employees
      .map(row => normalizeId(row.id))
      .filter(Boolean)
  ));

  if (!ids.length) return unknown();

  const candidates = Array.from(new Set(
    ids.flatMap(id => canonicalIdCandidates(id))
  ));

  const grouped = new Map(
    ids.map(id => [id, []])
  );

  try {
    let links = [];

    if (db.__fakeD1 && typeof db.rows === 'function') {
      const accounts = db.rows('app_users')
        .filter(row => row.salon_id === salonId);

      const byId = new Map(
        accounts.map(row => [row.id, row])
      );

      links = db.rows('user_employee_links')
        .filter(row =>
          row.salon_id === salonId &&
          candidates.includes(row.employee_id) &&
          ['active', 'pending'].includes(row.link_status)
        )
        .map(row => ({
          employee_id: row.employee_id,
          link_status: row.link_status,
          account_status:
            byId.get(row.user_id)?.status ?? null,
        }));
    } else {
      for (
        let offset = 0;
        offset < candidates.length;
        offset += 60
      ) {
        const batch =
          candidates.slice(offset, offset + 60);

        const rows = await dbAll(
          db,
          `SELECT
             l.employee_id,
             l.link_status,
             a.status AS account_status
           FROM user_employee_links l
           LEFT JOIN app_users a
             ON a.id = l.user_id
            AND a.salon_id = l.salon_id
           WHERE l.salon_id = ?
             AND l.link_status IN ('active', 'pending')
             AND l.employee_id IN (
               ${placeholders(batch.length)}
             )`,
          [salonId, ...batch]
        );

        links.push(...rows);
      }
    }

    for (const row of links) {
      const id = normalizeId(row.employee_id);
      grouped.get(id)?.push(row);
    }

    return employees.map(employee => ({
      ...employee,
      account_status: resolveEmployeeAccountStatus(
        grouped.get(normalizeId(employee.id)) || []
      ),
    }));
  } catch {
    return unknown();
  }
}
