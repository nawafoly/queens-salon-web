// R2 ONLY — binary files must not be stored in D1 or Firestore.
// D1 stores metadata only. Firebase is allowed only for authentication token verification.

import { cleanText, dbAll, dbFirst, dbRun, generatedId, nowIso, optionalText, requiredId, requiredText } from '../d1.js';
import { AppError } from '../errors.js';

function requireBucket(env) {
  if (!env?.FILES_BUCKET) throw new AppError(503, 'files_r2:not_configured', 'R2 files bucket is not configured');
  return env.FILES_BUCKET;
}

const ALLOWED_DOCUMENT_TYPES = new Set(['identity', 'contract', 'certificate', 'other']);

function normalizeDocumentType(value) {
  const documentType = cleanText(value).toLowerCase();
  if (!documentType) return null;
  if (!ALLOWED_DOCUMENT_TYPES.has(documentType)) {
    throw new AppError(400, 'files_r2:invalid_document_type');
  }
  return documentType;
}

export async function listFileMetadata(db, salonId, query = {}) {
  const employeeId = cleanText(query.employeeId || query.employee_id);
  const category = cleanText(query.category);
  const status = cleanText(query.status);
  const limit = Math.max(1, Math.min(1000, Number(query.limit || 1000) || 1000));
  const where = ['salon_id = ?'];
  const params = [salonId];

  if (employeeId) {
    where.push('employee_id = ?');
    params.push(employeeId);
  }
  if (category) {
    where.push('category = ?');
    params.push(category);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }

  params.push(limit);
  return dbAll(
    db,
    `SELECT * FROM file_metadata
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT ?`,
    params
  );
}

export async function getFileMetadata(db, salonId, idValue) {
  const id = requiredId(idValue);
  const row = await dbFirst(db, 'SELECT * FROM file_metadata WHERE salon_id = ? AND id = ? LIMIT 1', [salonId, id]);
  if (!row) throw new AppError(404, 'files_r2:not_found');
  return row;
}

export async function createFileMetadata(db, salonId, data, actor = {}) {
  const now = nowIso();
  const id = requiredId(generatedId('file'));

  if (
    data.storageKey !== undefined ||
    data.storage_key !== undefined ||
    data.bucketName !== undefined ||
    data.bucket_name !== undefined
  ) {
    throw new AppError(400, 'files_r2:storage_location_server_managed');
  }
  const storageKey = requiredText(
    `managed-files/v1/${encodeURIComponent(salonId)}/${crypto.randomUUID()}`,
    'storageKey',
    900
  );
  const row = {
    id,
    salon_id: salonId,
    employee_id: optionalText(data.employeeId || data.employee_id) || null,
    category: requiredText(data.category || 'general', 'category', 120),
    document_type: normalizeDocumentType(data.documentType || data.document_type),
    title: optionalText(data.title) || null,
    description: optionalText(data.description) || null,
    file_name: requiredText(data.fileName || data.file_name, 'fileName', 300),
    storage_key: storageKey,
    bucket_name: null,
    content_type: optionalText(data.contentType || data.content_type) || null,
    size_bytes: data.sizeBytes === undefined && data.size_bytes === undefined ? null : Number(data.sizeBytes ?? data.size_bytes),
    status: cleanText(data.status || 'active'),
    visibility: cleanText(data.visibility || 'private'),
    uploaded_by_uid: optionalText(actor.uid) || null,
    replaced_by_file_id: optionalText(data.replacedByFileId || data.replaced_by_file_id) || null,
    replaces_file_id: optionalText(data.replacesFileId || data.replaces_file_id) || null,
    created_at: now,
    updated_at: now,
  };
  await dbRun(db, `INSERT INTO file_metadata
    (id, salon_id, employee_id, category, document_type, title, description, file_name, storage_key, bucket_name,
     content_type, size_bytes, status, visibility, uploaded_by_uid, replaced_by_file_id, replaces_file_id,
     created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, Object.values(row));
  return row;
}


export async function patchFileMetadata(db, salonId, idValue, data = {}) {
  const existing = await getFileMetadata(db, salonId, idValue);
  const allowedStatuses = new Set(['active', 'read', 'archived', 'replaced']);
  const statusRaw = data.status === undefined ? cleanText(existing.status || 'active') : cleanText(data.status).toLowerCase();
  const status = statusRaw || 'active';
  if (!allowedStatuses.has(status)) {
    throw new AppError(400, 'files_r2:invalid_status');
  }

  const title = data.title === undefined ? existing.title : optionalText(data.title) || null;
  const description = data.description === undefined ? existing.description : optionalText(data.description) || null;
  const documentType = data.documentType === undefined && data.document_type === undefined
    ? normalizeDocumentType(existing.document_type)
    : normalizeDocumentType(data.documentType || data.document_type);
  const replacedByFileId = data.replacedByFileId === undefined && data.replaced_by_file_id === undefined
    ? existing.replaced_by_file_id
    : optionalText(data.replacedByFileId || data.replaced_by_file_id) || null;
  const replacesFileId = data.replacesFileId === undefined && data.replaces_file_id === undefined
    ? existing.replaces_file_id
    : optionalText(data.replacesFileId || data.replaces_file_id) || null;

  await dbRun(db, `UPDATE file_metadata
    SET title = ?, description = ?, document_type = ?, status = ?, replaced_by_file_id = ?, replaces_file_id = ?, updated_at = ?
    WHERE salon_id = ? AND id = ?`, [
    title, description, documentType, status, replacedByFileId, replacesFileId, nowIso(), salonId, existing.id,
  ]);
  return getFileMetadata(db, salonId, existing.id);
}

export async function putFileContent(db, salonId, idValue, request, env, options = {}) {
  const metadata = await getFileMetadata(db, salonId, idValue);
  const bucket = requireBucket(env);
  const contentType = request.headers.get('Content-Type') || metadata.content_type || 'application/octet-stream';
  const normalizedType = contentType.split(';')[0].trim().toLowerCase();

  if (
    [
      'text/html',
      'application/xhtml+xml',
      'image/svg+xml',
      'application/javascript',
      'text/javascript',
      'application/ecmascript',
      'text/ecmascript',
      'text/xml',
      'application/xml',
    ].includes(normalizedType)
  ) {
    throw new AppError(415, 'files_r2:unsafe_content_type');
  }

  const body = await request.arrayBuffer();

  if (body.byteLength === 0) {
    throw new AppError(400, 'files_r2:empty_file');
  }
  const maxBytes = Math.max(0, Number(options.maxBytes || 0) || 0);
  if (maxBytes && body.byteLength > maxBytes) {
    throw new AppError(413, 'files_r2:file_too_large', `File exceeds the ${maxBytes} byte limit`);
  }
  await bucket.put(metadata.storage_key, body, { httpMetadata: { contentType } });
  await dbRun(db, 'UPDATE file_metadata SET content_type = ?, size_bytes = ?, updated_at = ? WHERE salon_id = ? AND id = ?', [contentType, body.byteLength, nowIso(), salonId, metadata.id]);
  return getFileMetadata(db, salonId, metadata.id);
}

export async function getFileContentFromMetadata(metadata, env) {
  const bucket = requireBucket(env);
  const object = await bucket.get(metadata.storage_key);
  if (!object) throw new AppError(404, 'files_r2:content_not_found');
  const headers = new Headers();
  if (object.httpMetadata?.contentType) headers.set('Content-Type', object.httpMetadata.contentType);
  if (object.httpMetadata?.contentLanguage) headers.set('Content-Language', object.httpMetadata.contentLanguage);
  headers.set('Content-Disposition', `inline; filename="${metadata.file_name.replace(/"/g, '')}"`);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(object.body, { headers });
}

export async function getFileContent(db, salonId, idValue, env) {
  const metadata = await getFileMetadata(db, salonId, idValue);
  return getFileContentFromMetadata(metadata, env);
}
