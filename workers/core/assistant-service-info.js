// Read-only staging QA. Catalog descriptions are public text, not model instructions.
// Never return recipe lines, inventory identifiers, quantities, costs or staff data.
const activeServices = 'https://malikat-staging-core-api.maedin.workers.dev/api/core/services?active=true';
const cleanName = value => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
function publicDescription(value) {
  const text = cleanName(value);
  // Do not truncate an instruction, exception or qualification halfway through.
  return text && text.length <= 1600 && !/[\u0000-\u001f<>]/u.test(text) ? text : null;
}

async function readDescriptions(env, services, fetchPublic) {
  const descriptions = new Map();
  const local = new Set();
  const expected = new Map(services.map(row => [row.id, cleanName(row.name)]));
  const collect = (row, fromDatabase) => {
    if (!row || !expected.has(row.id) || cleanName(row.name) !== expected.get(row.id)) return;
    if (fromDatabase) local.add(row.id);
    const description = publicDescription(row.description);
    if (description && !descriptions.has(row.id)) descriptions.set(row.id,description);
  };
  if (env.CORE_DB?.prepare) {
    try {
      const placeholders = services.map(() => '?').join(',');
      const {results} = await env.CORE_DB.prepare(
        'SELECT id, name, description FROM services WHERE salon_id = ? AND active = 1 AND id IN (' + placeholders + ')'
      ).bind(env.SALON_ID,...expected.keys()).all();
      for (const row of results ?? []) collect(row,true);
    } catch {
      // A local Wrangler database may not contain the staging catalog.
    }
  }
  if (services.some(row => !local.has(row.id))) {
    // Fixed public endpoint, no search terms, customer data, credentials or user-supplied URL.
    try {
      const response = await fetchPublic(activeServices,{
        method:'GET', redirect:'error', signal:AbortSignal.timeout(1800)
      });
      const body = response.ok ? await response.json() : null;
      if (body?.ok === true && Array.isArray(body.data)) {
        for (const row of body.data) {
          if (!local.has(row?.id) && (row?.active === true || Number(row?.active) === 1)) collect(row,false);
        }
      }
    } catch {
      // Unverified is distinct from unavailable. The customer can ask the salon.
    }
  }
  return {descriptions,local};
}

// A conservative signal for one standard service at a single active location.
// An interchangeable category, a batch that needs expiry checks, or a missing
// stock record always needs staff confirmation. Never infer retail availability.
const stockQuery = `
WITH recipe AS (
  SELECT r.id, r.salon_id
  FROM service_consumption_recipes r
  JOIN services s ON s.id = r.service_id AND s.salon_id = r.salon_id AND s.active = 1
  WHERE r.salon_id = ? AND r.service_id = ? AND r.is_active = 1
), requirements AS (
  SELECT r.salon_id, l.inventory_item_id, l.unit, SUM(l.default_qty) AS needed,
    MIN(CASE WHEN l.line_type = 'SPECIFIC_ITEM' AND l.default_qty > 0
      AND i.is_active = 1 AND i.track_batches = 0 AND i.unit = l.unit
      AND i.consumption_policy = 'SERVICE_TRACKED' THEN 1 ELSE 0 END) AS usable
  FROM recipe r
  JOIN service_consumption_recipe_lines l ON l.recipe_id = r.id AND l.salon_id = r.salon_id
  LEFT JOIN inventory_items i ON i.id = l.inventory_item_id AND i.salon_id = r.salon_id
  GROUP BY r.salon_id, l.inventory_item_id, l.unit
)
SELECT CASE WHEN (SELECT COUNT(*) FROM recipe) = 1
  AND EXISTS (SELECT 1 FROM requirements)
  AND EXISTS (
    SELECT 1 FROM inventory_locations loc
    WHERE loc.salon_id = ? AND loc.active = 1 AND loc.is_default = 1
      AND NOT EXISTS (
        SELECT 1 FROM requirements q
        WHERE q.usable = 0 OR NOT EXISTS (
          SELECT 1 FROM inventory_stock_levels sl
          WHERE sl.salon_id = q.salon_id AND sl.location_id = loc.id
            AND sl.item_id = q.inventory_item_id AND sl.qty_on_hand >= q.needed
        )
      )
  ) THEN 1 ELSE 0 END AS recorded`;

async function supplies(env,id) {
  try {
    const row = await env.CORE_DB.prepare(stockQuery).bind(env.SALON_ID,id,env.SALON_ID).first();
    if (row?.recorded === 1) return 'standard_materials_recorded';
  } catch {
    // Missing inventory tables must not disable public description queries.
  }
  return 'confirm_with_salon';
}

export async function readServiceInfo(env, services, includeStock, fetchPublic = fetch) {
  if (env.SALON_ID !== 'staging' || !Array.isArray(services) ||
      services.length < 1 || services.length > 4) return [];
  const {descriptions,local} = await readDescriptions(env,services,fetchPublic);
  return Promise.all(services.map(async ({id,name}) => ({
    id, name, description:descriptions.get(id) ?? null,
    materials: !includeStock ? 'not_checked'
      : local.has(id) ? await supplies(env,id) : 'confirm_with_salon'
  })));
}
