// Shared response contract: an operational save is distinct from its financial completion.
export function pendingReconciliations(value,depth=0) {
  if (!value || typeof value !== 'object' || depth>10) return [];
  const id=value.operationId || value.operation?.id;
  if (value.fullyCompleted === false && id) return [{id,status:value.status || value.operation?.status || 'pending'}];
  return Object.values(value).flatMap(child=>pendingReconciliations(child,depth+1));
}


function responseIdentity(value) {
  if (typeof value !== "string") return null;

  const id = value.trim();

  return id && id.length <= 512
    ? id
    : null;
}

export function pendingResponseReconciliations(
  payload,
  httpStatus,
  requestOperationId
) {
  const result = [];
  const seen = new Set();

  function add(id,status) {
    const validId = responseIdentity(id);

    if (!validId) return;

    const validStatus = [
      "pending",
      "needs_attention",
      "unknown"
    ].includes(status)
      ? status
      : "pending";

    const key = validId + ":" + validStatus;

    if (seen.has(key)) return;

    seen.add(key);

    result.push({
      id:validId,
      status:validStatus
    });
  }

  if (!payload || typeof payload !== "object") {
    if (httpStatus === 202) {
      add(requestOperationId,"unknown");
    }

    return result;
  }

  if (
    payload.ok === false ||
    httpStatus < 200 ||
    httpStatus >= 300
  ) {
    return result;
  }

  const data = payload.data ?? payload;

  // Preserve HR compensation/settlement notices.
  for (const operation of pendingReconciliations(data)) {
    add(operation.id,operation.status);
  }

  const operationId =
    responseIdentity(payload.receipt?.operationId) ||
    responseIdentity(requestOperationId);

  // Booking lifecycle reconciliation is attached
  // to the HTTP envelope, not only payload.data.
  const reconciliation = payload.reconciliation;

  if (
    reconciliation &&
    typeof reconciliation === "object"
  ) {
    if (
      reconciliation.status === "pending" ||
      reconciliation.status === "needs_attention"
    ) {
      add(operationId,reconciliation.status);
    } else if (
      reconciliation.status !== "completed"
    ) {
      add(operationId,"unknown");
    }
  }

  // Financial repositories also expose deferred
  // effects on the returned domain object.
  if (
    Array.isArray(data?.reconciliation_pending) &&
    data.reconciliation_pending.length > 0 &&
    result.length === 0
  ) {
    add(operationId,"pending");
  }

  // An accepted-but-incomplete response must not
  // silently disappear when its metadata is absent
  // or malformed.
  if (
    httpStatus === 202 &&
    result.length === 0
  ) {
    add(operationId,"unknown");
  }

  return result;
}


export function confirmedResponseReconciliations(
  payload,
  httpStatus,
  requestOperationId
) {
  if (
    !payload ||
    typeof payload !== "object" ||
    payload.ok !== true ||
    httpStatus !== 200 ||
    payload.reconciliation?.status !== "completed"
  ) {
    return [];
  }

  const id=responseIdentity(
    payload.receipt?.operationId
  );

  const requestedId=responseIdentity(
    requestOperationId
  );

  // Completion must have explicit matching evidence.
  // Never infer completion from absence of a warning.

  if (!id || !requestedId || id !== requestedId) {
    return [];
  }

  if (
    pendingResponseReconciliations(
      payload,httpStatus,requestOperationId
    ).length > 0
  ) {
    return [];
  }

  const { receipt, reconciliation, data } = payload;
  const proof = reconciliation.evidence;
  if (
    proof?.operationId !== id ||
    !responseIdentity(proof.salonId) ||
    !responseIdentity(proof.bookingId) ||
    proof.bookingId !== receipt.bookingId ||
    !Number.isSafeInteger(proof.operationGeneration) ||
    proof.operationGeneration < 1 ||
    !Number.isSafeInteger(proof.completedGeneration) ||
    proof.completedGeneration < proof.operationGeneration ||
    proof.completedGeneration !== reconciliation.generation ||
    !Number.isSafeInteger(proof.completedAttempt) ||
    proof.completedAttempt < 1 || proof.completedAttempt > 8 ||
    proof.completedAttempt !== reconciliation.attempts
  ) {
    return [];
  }

  const matches = proof.kind === "booking"
    ? receipt.version === "booking-lifecycle-v1" &&
      receipt.outcome === "applied" &&
      proof.action === receipt.action &&
      Number.isSafeInteger(proof.revision) && proof.revision === receipt.revision
    : ["payment", "refund"].includes(proof.kind) &&
      receipt.outcome === "applied" && receipt.kind === proof.kind &&
      receipt.salonId === proof.salonId && data?.salon_id === proof.salonId &&
      responseIdentity(proof.entityId) &&
      receipt.entityId === proof.entityId && data?.id === proof.entityId &&
      data?.booking_id === proof.bookingId;
  return matches ? [{id,status:"completed"}] : [];
}

export function normalizeReconciliationNotice(
  value
) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return null;
  }

  const id=responseIdentity(value.id);

  if (!id) return null;

  const status=[
    "pending",
    "needs_attention",
    "unknown",
    "completed"
  ].includes(value.status)
    ? value.status
    : "unknown";

  return {id,status};
}


export function reconciliationNoticePresentation(
  value,
  english=false
) {
  const notice=normalizeReconciliationNotice(value);

  if (!notice || notice.status==="completed") {
    return null;
  }

  const {id,status}=notice;

  const messages={
    pending: {
      en:"The operation was accepted. Financial reconciliation is still pending. Do not repeat the original operation.",
      ar:"تم قبول العملية، والتسوية المالية قيد الاستكمال. لا تعيد تنفيذ العملية الأصلية."
    },
    needs_attention: {
      en:"Administrator review is required. Do not repeat the original operation.",
      ar:"تحتاج التسوية إلى مراجعة الإدارة. لا تعيد تنفيذ العملية الأصلية."
    },
    unknown: {
      en:"Financial completion could not be verified. Refresh the records and contact administration before repeating the operation.",
      ar:"لم يتأكد اكتمال التسوية المالية. حدث السجلات وراجع الإدارة. لا تعيد تنفيذ العملية الأصلية."
    }
  };

  const message=messages[status];

  return {
    id:"hr-reconciliation:"+id,
    tone:"warning",
    persistent:true,
    title:english
      ? "Financial reconciliation incomplete"
      : "التسوية المالية غير مكتملة",
    description:english
      ? message.en+" Reference: "+id
      : message.ar+" "+"المرجع: "+id
  };
}
