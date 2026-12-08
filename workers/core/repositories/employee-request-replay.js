import {
  cleanText,
  dbAll,
  dbBatch,
  dbFirst,
  generatedId,
  nowIso,
} from '../d1.js';
import { AppError } from '../errors.js';

function replayConflict() {
  throw new AppError(409, 'core_api:idempotency_key_reused');
}

export async function createEmployeeRequestAtomically(
  db,
  {
    salonId,
    row,
    actor = {},
    eventPayload,
    eventNote = null,
    idempotencyKey,
    notifications = [],
  }
) {
  const requestId = cleanText(row?.id);
  const requestNumber = cleanText(row?.request_number);
  if (!requestId || !requestNumber || !cleanText(salonId)) {
    throw new AppError(500, 'core_employee_request:creation_context_invalid');
  }

  const eventId = generatedId('request_event');
  const now = nowIso();
  const columns = Object.keys(row);
  const statements = [
    {
      sql: `INSERT INTO employee_requests (${columns.join(', ')})
        VALUES (${columns.map(() => '?').join(', ')})
        ON CONFLICT(salon_id, idempotency_key) DO NOTHING`,
      params: columns.map(column => row[column]),
    },
    {
      sql: `INSERT INTO employee_request_events (
          id, salon_id, request_id, request_number, event_type,
          from_status, to_status, actor_uid, actor_email, actor_name,
          actor_role, note, payload_json, before_json, after_json,
          request_idempotency_key, ip, user_agent, created_at
        )
        SELECT ?, r.salon_id, r.id, r.request_number,
               'submitted', NULL, 'submitted', ?, ?, ?, ?,
               ?, ?, NULL, NULL, ?, ?, ?, ?
          FROM employee_requests r
         WHERE r.salon_id = ? AND r.idempotency_key = ?
            AND r.request_number = ?`,
      params: [
        eventId,
        cleanText(actor.uid) || null,
        cleanText(actor.email) || null,
        cleanText(actor.name) || null,
        cleanText(actor.role) || null,
        cleanText(eventNote) || null,
        JSON.stringify(eventPayload ?? {}),
        `submitted:${idempotencyKey}`,
        cleanText(actor.ip) || null,
        cleanText(actor.userAgent) || null,
        now,
        salonId,
        idempotencyKey,
        requestNumber,
      ],
    },
    {
      sql: `SELECT CASE
        WHEN EXISTS (
          SELECT 1 FROM employee_request_events WHERE id = ?
        ) THEN 1
        WHEN EXISTS (
          SELECT 1
            FROM employee_requests r
           WHERE r.salon_id = ? AND r.idempotency_key = ?
             AND r.id != ? AND r.request_number != ?
             AND (
               SELECT COUNT(*) FROM employee_request_events e
                WHERE e.request_id = r.id AND e.event_type = 'submitted'
             ) = 1
        ) THEN 0
        ELSE abs(-9223372036854775808)
      END AS event_inserted`,
      params: [eventId, salonId, idempotencyKey, requestId, requestNumber],
    },
  ];

  const actorUid = cleanText(actor.uid);
  const uniqueNotifications = new Map();
  for (const notification of notifications) {
    const targetUid = cleanText(notification?.targetUid);
    if (!targetUid || targetUid === actorUid) continue;
    uniqueNotifications.set(targetUid, notification);
  }

  const requiredNotifications = [...uniqueNotifications].map(
    ([targetUid, notification]) => ({
      id:
        `request_notification_${eventId}_${targetUid}`
          .replace(/[^A-Za-z0-9_-]/g, '_'),
      targetUid,
      title: notification.title,
      body: notification.body ?? null,
    })
  );

  for (const notification of requiredNotifications) {
    statements.push({
      sql: `INSERT INTO notification_records (
          id, salon_id, target_uid, title, body, notification_type,
          related_type, related_id, is_read, read_at, created_at, updated_at
        )
        SELECT ?, ?, ?, ?, ?, 'employee_request', 'employee_request',
               ?, 0, NULL, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM employee_request_events
            WHERE salon_id = ? AND request_id = ? AND id = ?
         )`,
      params: [
        notification.id,
        salonId,
        notification.targetUid,
        notification.title,
        notification.body,
        requestId,
        now,
        now,
        salonId,
        requestId,
        eventId,
      ],
    });
  }

  const requestFields = columns;
  const requestFieldChunks = Array.from(
    { length: Math.ceil(requestFields.length / 8) },
    (_, index) => requestFields.slice(index * 8, (index + 1) * 8)
  );
  const requestMatches = requestFieldChunks.map(fields => `EXISTS (
    SELECT 1
      FROM employee_requests r
     WHERE r.id IS ?
       AND ${fields.map(field => `r.${field} IS ?`).join(' AND ')}
  )`).join('\nAND ');
  const eventFields = [
    ['id', eventId],
    ['salon_id', salonId],
    ['request_id', requestId],
    ['request_number', requestNumber],
    ['event_type', 'submitted'],
    ['from_status', null],
    ['to_status', 'submitted'],
    ['actor_uid', cleanText(actor.uid) || null],
    ['actor_email', cleanText(actor.email) || null],
    ['actor_name', cleanText(actor.name) || null],
    ['actor_role', cleanText(actor.role) || null],
    ['note', cleanText(eventNote) || null],
    ['payload_json', JSON.stringify(eventPayload ?? {})],
    ['before_json', null],
    ['after_json', null],
    ['request_idempotency_key', `submitted:${idempotencyKey}`],
    ['ip', cleanText(actor.ip) || null],
    ['user_agent', cleanText(actor.userAgent) || null],
    ['created_at', now],
  ];
  const eventFieldChunks = Array.from(
    { length: Math.ceil(eventFields.length / 8) },
    (_, index) => eventFields.slice(index * 8, (index + 1) * 8)
  );
  const eventMatches = `(
    SELECT COUNT(*)
      FROM employee_request_events
     WHERE request_id = ? AND event_type = 'submitted'
  ) = 1 AND ${eventFieldChunks.map(fields => `EXISTS (
    SELECT 1
      FROM employee_request_events e
     WHERE e.id IS ?
       AND ${fields.map(([field]) => `e.${field} IS ?`).join(' AND ')}
  )`).join('\nAND ')}`;

  for (const notification of requiredNotifications) {
    statements.push({
      sql: `SELECT CASE
        WHEN NOT EXISTS (
          SELECT 1 FROM employee_request_events WHERE id = ?
        ) AND EXISTS (
          SELECT 1
            FROM employee_requests r
           WHERE r.salon_id = ? AND r.idempotency_key = ?
             AND r.id != ? AND r.request_number != ?
             AND (
               SELECT COUNT(*) FROM employee_request_events e
                WHERE e.request_id = r.id AND e.event_type = 'submitted'
             ) = 1
        ) THEN 0
        WHEN EXISTS (
          SELECT 1
            FROM notification_records
           WHERE id = ? AND salon_id = ? AND target_uid = ?
             AND title = ? AND body IS ?
             AND notification_type = 'employee_request'
             AND related_type = 'employee_request'
             AND related_id = ? AND is_read = 0 AND read_at IS NULL
             AND created_at = ? AND updated_at = ?
        ) THEN 1
        ELSE json_extract('notification-invariant-failed', '$')
      END AS notification_valid`,
      params: [
        eventId,
        salonId,
        idempotencyKey,
        requestId,
        requestNumber,
        notification.id,
        salonId,
        notification.targetUid,
        notification.title,
        notification.body,
        requestId,
        now,
        now,
      ],
    });
  }

  const invariantParams = [
    ...requestFieldChunks.flatMap(fields => [
      requestId,
      ...fields.map(field => row[field]),
    ]),
    requestId,
    ...eventFieldChunks.flatMap(fields => [
      eventId,
      ...fields.map(([, value]) => value),
    ]),
    requestId,
    requiredNotifications.length,
  ];
  statements.push({
    sql: `SELECT CASE
      WHEN EXISTS (
        SELECT 1
          FROM employee_request_events
         WHERE id = ?
      ) AND ${requestMatches}
       AND ${eventMatches}
       AND (
         SELECT COUNT(*) FROM notification_records WHERE related_id = ?
       ) = ?
        THEN 1
      WHEN NOT EXISTS (
        SELECT 1
          FROM employee_request_events
         WHERE id = ?
      ) AND EXISTS (
        SELECT 1
          FROM employee_requests r
         WHERE r.salon_id = ? AND r.idempotency_key = ?
           AND r.id != ? AND r.request_number != ?
           AND (
             SELECT COUNT(*) FROM employee_request_events e
              WHERE e.request_id = r.id AND e.event_type = 'submitted'
           ) = 1
      ) THEN 0
      ELSE abs(-9223372036854775808)
    END AS created`,
    params: [
      eventId,
      ...invariantParams,
      eventId,
      salonId,
      idempotencyKey,
      requestId,
      requestNumber,
    ],
  });

  for (const { sql, params } of statements) {
    if (
      params.length > 100 ||
      new TextEncoder().encode(sql).length > 100_000
    ) {
      throw new AppError(500, 'core_employee_request:creation_context_invalid');
    }
  }

  const results = await dbBatch(db, statements);
  const creationResult =
    results?.[results.length - 1]?.results?.[0]?.created;
  if (Number(creationResult) === 0) {
    return { created: false, eventId: null };
  }
  if (Number(creationResult) !== 1) {
    throw new AppError(500, 'core_employee_request:creation_not_persisted');
  }

  return { created: true, eventId };
}

function parsePayload(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, stableValue(value[key])])
  );
}

function semanticPayload(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!fields) return value;
  if (!fields.every(field => Object.prototype.hasOwnProperty.call(value, field))) {
    return null;
  }
  return Object.fromEntries(fields.map(field => [field, value[field]]));
}

function sameJson(left, right) {
  if (left === null || right === null) return false;
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

export async function findEmployeeRequestReplay(
  db,
  {
    salonId,
    idempotencyKey,
    identity,
    actor,
    requestType,
    title,
    priority,
    payload,
    payloadFields,
    submittedNote,
  }
) {
  const existing = await dbFirst(
    db,
    `SELECT *
       FROM employee_requests
      WHERE salon_id = ?
        AND idempotency_key = ?
      LIMIT 1`,
    [salonId, idempotencyKey]
  );
  if (!existing) return null;

  const storedPayload = parsePayload(existing.payload_json);
  const storedSemanticPayload = semanticPayload(storedPayload, payloadFields);
  const expectedSemanticPayload = semanticPayload(payload, payloadFields);
  const submittedEvents = await dbAll(
    db,
    `SELECT salon_id, request_id, request_number, event_type,
            from_status, to_status, actor_uid, note, payload_json,
            request_idempotency_key
       FROM employee_request_events
      WHERE salon_id = ?
        AND request_id = ?
        AND event_type = 'submitted'
      ORDER BY created_at ASC`,
    [salonId, existing.id]
  );
  const submittedEvent =
    submittedEvents.length === 1 ? submittedEvents[0] : null;
  const eventPayload = submittedEvent
    ? parsePayload(submittedEvent.payload_json)
    : null;
  const actorUid = cleanText(actor?.uid);
  const expectedEmployeeUid = cleanText(identity?.employeeUid) || null;
  const storedEmployeeUid = cleanText(existing.employee_uid) || null;

  if (
    submittedEvents.length !== 1 ||
    !actorUid ||
    cleanText(existing.salon_id) !== cleanText(salonId) ||
    cleanText(existing.employee_id) !== cleanText(identity?.employeeId) ||
    storedEmployeeUid !== expectedEmployeeUid ||
    cleanText(existing.created_by_uid) !== actorUid ||
    cleanText(existing.request_type) !== cleanText(requestType) ||
    cleanText(existing.title) !== cleanText(title) ||
    cleanText(existing.priority) !== cleanText(priority) ||
    cleanText(submittedEvent?.salon_id) !== cleanText(existing.salon_id) ||
    cleanText(submittedEvent?.request_id) !== cleanText(existing.id) ||
    cleanText(submittedEvent?.request_number) !== cleanText(existing.request_number) ||
    cleanText(submittedEvent?.event_type) !== 'submitted' ||
    submittedEvent?.from_status !== null ||
    cleanText(submittedEvent?.to_status) !== 'submitted' ||
    cleanText(submittedEvent?.actor_uid) !== cleanText(existing.created_by_uid) ||
    cleanText(submittedEvent?.actor_uid) !== actorUid ||
    cleanText(submittedEvent?.request_idempotency_key) !==
      `submitted:${idempotencyKey}` ||
    cleanText(eventPayload?.requestType) !== cleanText(existing.request_type) ||
    (cleanText(submittedEvent?.note) || null) !==
      (cleanText(submittedNote) || null) ||
    !sameJson(storedSemanticPayload, expectedSemanticPayload)
  ) {
    replayConflict();
  }

  return existing;
}
