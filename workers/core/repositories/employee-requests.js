// CORE D1 ONLY — Saudi labor compliance guard around the legacy request workflow.
// Existing historical request records remain readable/auditable. New requests
// cannot enter legally-invalid leave-cash or ambiguous leave-type paths.

import {
  dbAll,
  cleanText,
  dbFirst,
} from '../d1.js';
import { AppError } from '../errors.js';
import { assertEmployeeAnnualLeaveNotice } from '../employee-annual-leave-notice.js';
import { calculateFixedActualWageHalalas, employerLoanDeductionCapHalalas } from '../../../src/helpers/hr/saLaborPolicy.js';
import {
  leaveDecisionRuntime,
  requireExplicitSaLeaveType,
} from './leaves.js';
import { executeStatutoryOvertimeRequest } from './employee-request-overtime.js';
import { createSalaryCertificateRequest } from './salary-certificate-requests.js';
import {
  createEmployeeRequest as legacyCreateEmployeeRequest,
  markInterruptedEmployeeRequestForReview,
  transitionEmployeeRequest as legacyTransitionEmployeeRequest,
} from './employee-requests-legacy.js';

export * from './employee-requests-legacy.js';

function parsePayload(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...value };
  }
  try {
    const parsed = JSON.parse(cleanText(value) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function normalizeManualLeavePolicy(input = {}) {
  const manualPolicy =
    input?.manualLeavePolicy && typeof input.manualLeavePolicy === 'object'
      ? input.manualLeavePolicy
      : input?.manual_leave_policy && typeof input.manual_leave_policy === 'object'
        ? input.manual_leave_policy
        : null;

  if (!manualPolicy) return null;

  const deductFromBalance =
    manualPolicy.deductFromBalance ?? manualPolicy.deduct_from_balance;
  const affectsPayroll =
    manualPolicy.affectsPayroll ?? manualPolicy.affects_payroll;

  if (
    typeof deductFromBalance !== 'boolean' ||
    typeof affectsPayroll !== 'boolean'
  ) {
    return null;
  }

  return {
    deductFromBalance,
    affectsPayroll,
  };
}

function riyadhMonthKey() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
  }).format(new Date()).slice(0, 7);
}

function normalizeSalaryAdvanceExecution(payload, input = {}) {
  const requestedHalalas = Number(payload.amountHalalas || 0);
  const approvedHalalas = input.approvedHalalas !== undefined
    ? Number(input.approvedHalalas)
    : input.approvedAmount !== undefined
      ? Math.round(Number(input.approvedAmount) * 100)
      : requestedHalalas;

  if (!Number.isInteger(requestedHalalas) || requestedHalalas <= 0) {
    throw new AppError(409, 'core_employee_request:salary_advance_request_amount_invalid');
  }
  if (!Number.isInteger(approvedHalalas) || approvedHalalas <= 0) {
    throw new AppError(400, 'core_employee_request:invalid_approved_amount');
  }
  if (approvedHalalas > requestedHalalas) {
    throw new AppError(409, 'core_employee_request:salary_advance_approval_exceeds_request');
  }

  const firstDeductionMonth = cleanText(input.firstDeductionMonth) || riyadhMonthKey();
  if (!/^\d{4}-\d{2}$/.test(firstDeductionMonth)) {
    throw new AppError(400, 'core_employee_request:invalid_first_deduction_month');
  }
  if (firstDeductionMonth < riyadhMonthKey()) {
    throw new AppError(409, 'core_employee_request:salary_advance_deduction_month_in_past');
  }

  return {
    ...input,
    approvedHalalas,
    firstDeductionMonth,
  };
}

async function assertSalaryAdvanceSchedulePossible(db, salonId, employeeId, payload, input) {
  const employment = await dbFirst(
    db,
    `SELECT base_salary_halalas, housing_allowance_halalas,
            transportation_allowance_halalas, other_allowances_halalas
       FROM employee_employment
      WHERE salon_id = ? AND employee_id = ? LIMIT 1`,
    [salonId, employeeId]
  );
  if (!employment) {
    throw new AppError(409, 'core_employee_request:employee_salary_required');
  }

  const fixedActualWageHalalas = calculateFixedActualWageHalalas({
    baseSalaryHalalas: employment.base_salary_halalas,
    housingAllowanceHalalas: employment.housing_allowance_halalas,
    transportationAllowanceHalalas: employment.transportation_allowance_halalas,
    otherAllowancesHalalas: employment.other_allowances_halalas,
  });
  const capHalalas = employerLoanDeductionCapHalalas(fixedActualWageHalalas);
  const installmentCount = payload.repaymentMethod === 'installments'
    ? Number(payload.installmentCount || 0)
    : 1;
  const approvedHalalas = Number(input.approvedHalalas || 0);
  const largestInstallmentHalalas = installmentCount > 0
    ? Math.ceil(approvedHalalas / installmentCount)
    : approvedHalalas;

  if (capHalalas <= 0 || largestInstallmentHalalas > capHalalas) {
    const minimumInstallmentCount = capHalalas > 0
      ? Math.ceil(approvedHalalas / capHalalas)
      : null;
    throw new AppError(
      409,
      'core_employee_request:salary_advance_installment_cap_exceeded',
      'core_employee_request:salary_advance_installment_cap_exceeded',
      {
        approvedHalalas,
        installmentCount,
        largestInstallmentHalalas,
        fixedActualWageHalalas,
        capHalalas,
        minimumInstallmentCount,
      }
    );
  }
}

function assertSalaryCertificateApproval(input = {}) {
  const payload = parsePayload(input.payload);
  const signerName = cleanText(payload.reviewerName || payload.certificateSignerName);
  const signature = cleanText(payload.reviewerSignatureDataUrl);
  if (!signerName) {
    throw new AppError(400, 'core_employee_request:salary_certificate_reviewer_name_required');
  }
  if (!signature.startsWith('data:image/') || !signature.includes(';base64,') || signature.length < 200) {
    throw new AppError(400, 'core_employee_request:salary_certificate_reviewer_signature_required');
  }
}

export function employeeRequestComplianceGate(
  requestTypeValue,
  actionValue = ''
) {
  const requestType = cleanText(requestTypeValue).toLowerCase();
  const action = cleanText(actionValue).toLowerCase();

  if (requestType === 'exceptional_financial_payment') {
    if (!action || ['approve', 'execute'].includes(action)) {
      return {
        allowed: false,
        code: 'core_employee_request:annual_leave_cash_substitution_during_service_not_allowed',
      };
    }
  }

  return { allowed: true, code: null };
}

function assertGate(requestType, action = '') {
  const gate = employeeRequestComplianceGate(requestType, action);
  if (!gate.allowed) {
    throw new AppError(409, gate.code);
  }
}

function assertLeaveRequestDecisionAllowed(
  payload,
  actionKey,
  input = {},
  options = {},
  resolvedLeaveType = null
) {
  if (!['approve', 'execute'].includes(actionKey)) return;

  const resolved =
    resolvedLeaveType || requireExplicitSaLeaveType(payload);
  const runtime = leaveDecisionRuntime(
    {
      leave_type: resolved.leaveType,
      status: 'pending',
    },
    'approved'
  );

  if (runtime === 'hr_review_block') {
    const manualPolicy = normalizeManualLeavePolicy(input);
    const manualPolicyResolved =
      options.manualLeavePolicyAuthorized === true &&
      manualPolicy !== null;

    if (!manualPolicyResolved) {
      throw new AppError(
        409,
        'core_leave:hr_review_resolution_required'
      );
    }
    return;
  }
  if (runtime === 'statutory_validation_block') {
    throw new AppError(
      409,
      'core_leave:statutory_validation_required'
    );
  }
}

export async function getExceptionalFinancialPaymentPreview() {
  assertGate('exceptional_financial_payment');
}


export function canonicalizeNewLeaveRequestPayload(
  payload,
  resolved
) {
  const canonical = requireExplicitSaLeaveType(payload);

  if (
    !resolved ||
    resolved.leaveType !== canonical.leaveType ||
    resolved.rawLeaveType !== canonical.rawLeaveType
  ) {
    throw new AppError(
      400,
      'core_leave:conflicting_leave_type'
    );
  }

  const nextPayload = {
    ...payload,
    leaveType: canonical.leaveType,
  };

  // New requests must have exactly one authoritative
  // leave-type field. Legacy aliases are accepted only
  // as inputs, not retained as competing stored fields.

  delete nextPayload.leave_type;
  delete nextPayload.type;

  return nextPayload;
}

export async function createEmployeeRequest(
  db,
  salonId,
  data = {},
  actor = {},
  options = {}
) {
  const requestType = cleanText(
    data.requestType || data.request_type
  ).toLowerCase();

  assertGate(requestType);

  if (requestType === 'salary_certificate') {
    return createSalaryCertificateRequest(db, salonId, data, actor, options);
  }

  if (requestType !== 'leave') {
    return legacyCreateEmployeeRequest(
      db,
      salonId,
      data,
      actor,
      options
    );
  }

  const payload = parsePayload(
    data.payload ?? data.payload_json ?? data
  );
  const resolved = requireExplicitSaLeaveType(payload);
  const nextPayload =
    canonicalizeNewLeaveRequestPayload(payload, resolved);

  if (options.employeeSelfService === true) {
    assertEmployeeAnnualLeaveNotice(resolved.leaveType, nextPayload.startDate);
  }

  return legacyCreateEmployeeRequest(
    db,
    salonId,
    {
      ...data,
      payload: nextPayload,
      payload_json: undefined,
    },
    actor,
    options
  );
}

export async function recoverInterruptedEmployeeRequestExecutions(
  db,
  salonId,
  options = {}
) {
  // Staleness only selects candidates; each attempt still requires durable execution and business evidence below.
  const rows = await dbAll(
    db,
    `SELECT *
       FROM employee_requests
      WHERE salon_id = ?
        AND status = 'executing'
        AND execution_status = 'running'
        AND (
          execution_started_at IS NULL
          OR julianday(execution_started_at) IS NULL
          OR julianday(execution_started_at) <= julianday('now', '-5 minutes')
        )
        AND request_type IN (
          'leave',
          'salary_advance',
          'exceptional_financial_payment',
          'overtime'
        )
      ORDER BY execution_started_at, id`,
    [salonId]
  );
  const actor = {
    uid: 'system:employee-request-recovery',
    name: 'استعادة النظام',
    role: 'system',
  };
  const result = { recovered: 0, requiresReview: 0, errors: 0 };

  for (const row of rows) {
    if (row.request_type === 'exceptional_financial_payment') {
      try {
        await markInterruptedEmployeeRequestForReview(
          db,
          salonId,
          row,
          actor
        );
        result.requiresReview += 1;
      } catch (error) {
        const latest = await dbFirst(
          db,
          `SELECT status, execution_status, version
             FROM employee_requests
            WHERE salon_id = ? AND id = ? LIMIT 1`,
          [salonId, row.id]
        );
        if (
          latest?.execution_status === 'failed' ||
          latest?.status === 'completed' ||
          (
            latest?.status === 'executing' &&
            latest.execution_status === 'running' &&
            Number(latest.version) !== Number(row.version)
          )
        ) {
          continue;
        }
        console.error('employee_request_recovery_review_failed', {
          requestId: row.id,
          message: cleanText(error?.message || error?.name || 'recovery_review_failed'),
        });
        result.errors += 1;
      }
      continue;
    }

    const executionEvent = await dbFirst(
      db,
      `SELECT payload_json
         FROM employee_request_events
        WHERE salon_id = ? AND request_id = ?
          AND event_type IN ('execution_started', 'execution_retried')
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [salonId, row.id]
    );
    const eventPayload = parsePayload(executionEvent?.payload_json);
    const hasPersistedInput =
      Object.prototype.hasOwnProperty.call(eventPayload, 'executionInput') &&
      eventPayload.executionInput &&
      typeof eventPayload.executionInput === 'object' &&
      !Array.isArray(eventPayload.executionInput);
    let executionInput = hasPersistedInput
      ? { ...eventPayload.executionInput }
      : {};

    let source = null;
    if (row.request_type === 'leave') {
      source = await dbFirst(
        db,
        `SELECT id, status
           FROM employee_leaves
          WHERE salon_id = ? AND request_id = ? AND employee_id = ?
            AND status IN ('pending', 'approved')
          LIMIT 1`,
        [salonId, row.id, row.employee_id]
      );
    } else if (row.request_type === 'salary_advance') {
      source = await dbFirst(
        db,
        `SELECT *
           FROM salary_advances
          WHERE salon_id = ? AND request_id = ? AND employee_id = ?
          LIMIT 1`,
        [salonId, row.id, row.employee_id]
      );
    } else if (row.request_type === 'overtime') {
      source = await dbFirst(
        db,
        `SELECT id, payroll_month
           FROM employee_overtime_records
          WHERE salon_id = ? AND request_id = ? AND employee_id = ?
          LIMIT 1`,
        [salonId, row.id, row.employee_id]
      );
    }

    const hasExecutionEvidence =
      Boolean(executionEvent) &&
      (
        Boolean(source) ||
        row.request_type === 'leave' ||
        (
          hasPersistedInput &&
          (
            (
              row.request_type === 'salary_advance' &&
              Number.isInteger(Number(executionInput.approvedHalalas)) &&
              Number(executionInput.approvedHalalas) > 0 &&
              cleanText(executionInput.financialReference) &&
              cleanText(executionInput.firstDeductionMonth)
            )
          )
        )
      );

    if (!hasExecutionEvidence) {
      try {
        await markInterruptedEmployeeRequestForReview(
          db,
          salonId,
          row,
          actor
        );
        result.requiresReview += 1;
      } catch (error) {
        const latest = await dbFirst(
          db,
          `SELECT status, execution_status, version
             FROM employee_requests
            WHERE salon_id = ? AND id = ? LIMIT 1`,
          [salonId, row.id]
        );
        if (latest?.execution_status === 'failed' || latest?.status === 'completed') {
          continue;
        }
        if (
          latest?.status === 'executing' &&
          latest.execution_status === 'running' &&
          Number(latest.version) !== Number(row.version)
        ) {
          continue;
        }
        console.error('employee_request_recovery_review_failed', {
          requestId: row.id,
          message: cleanText(error?.message || error?.name || 'recovery_review_failed'),
        });
        result.errors += 1;
      }
      continue;
    }

    if (row.request_type === 'salary_advance' && source) {
      executionInput.approvedHalalas = Number(source.approved_halalas);
      executionInput.firstDeductionMonth = cleanText(source.first_deduction_month);
      executionInput.financialReference = cleanText(source.financial_reference);
    }

    try {
      await transitionEmployeeRequest(
        db,
        salonId,
        row.id,
        'execute',
        {
          ...executionInput,
          version: row.version,
          idempotencyKey: `execution_recovery:${row.id}:${row.execution_attempts}`,
        },
        actor,
        {
          ...options,
          recoverInterrupted: true,
          recoveryEvidence: true,
        }
      );
      result.recovered += 1;
    } catch (error) {
      const latest = await dbFirst(
        db,
        `SELECT status, execution_status, source_reference_id, version
           FROM employee_requests
          WHERE salon_id = ? AND id = ? LIMIT 1`,
        [salonId, row.id]
      );
      if (
        latest?.status === 'completed' &&
        latest.execution_status === 'completed' &&
        cleanText(latest.source_reference_id)
      ) {
        result.recovered += 1;
        continue;
      }
      if (
        latest?.status === 'executing' &&
        latest.execution_status === 'running' &&
        Number(row.version) !== Number(latest.version)
      ) {
        continue;
      }
      console.error('employee_request_recovery_failed', {
        requestId: row.id,
        message: cleanText(error?.message || error?.name || 'recovery_failed'),
      });
      result.errors += 1;
    }
  }

  return result;
}

export async function transitionEmployeeRequest(
  db,
  salonId,
  idValue,
  action,
  input = {},
  actor = {},
  options = {}
) {
  const row = await dbFirst(
    db,
    `SELECT request_type, status, source_reference_id, payload_json, employee_id
       FROM employee_requests
      WHERE salon_id = ?
        AND id = ?
      LIMIT 1`,
    [salonId, cleanText(idValue)]
  );

  if (!row) {
    throw new AppError(404, 'core_employee_request:not_found');
  }

  const actionKey = cleanText(action).toLowerCase();
  const requestType = cleanText(row.request_type).toLowerCase();
  assertGate(requestType, actionKey);
  let resolvedLeaveType = null;

  if (requestType === 'salary_certificate' && actionKey === 'approve') {
    assertSalaryCertificateApproval(input);
  }

  if (requestType === 'leave') {
    const requestPayload = parsePayload(row.payload_json);
    if (['approve', 'execute'].includes(actionKey)) {
      resolvedLeaveType = requireExplicitSaLeaveType(requestPayload);
    }
    // Resolve the signed-off financial decision before the compliance gate.
    // Otherwise approved custom leave would be rejected before execution
    // can reach the legacy executor's own approved-policy verification.
    if (
      actionKey === 'execute' &&
      resolvedLeaveType?.leaveType === 'other_hr_review'
    ) {
      const approvalEvent = await dbFirst(
        db,
        `SELECT payload_json FROM employee_request_events
           WHERE salon_id = ? AND request_id = ? AND to_status = 'approved'
           ORDER BY created_at DESC LIMIT 1`,
        [salonId, cleanText(idValue)]
      );
      const approvedPolicy = normalizeManualLeavePolicy(parsePayload(approvalEvent?.payload_json));
      if (!approvedPolicy) throw new AppError(409, 'core_leave:hr_review_resolution_required');
      const suppliedPolicy = normalizeManualLeavePolicy(input);
      if (input.manualLeavePolicy !== undefined || input.manual_leave_policy !== undefined) {
        if (!suppliedPolicy ||
            suppliedPolicy.deductFromBalance !== approvedPolicy.deductFromBalance ||
            suppliedPolicy.affectsPayroll !== approvedPolicy.affectsPayroll) {
          throw new AppError(409, 'core_leave:approved_policy_mismatch');
        }
      }
      input = { ...input, manualLeavePolicy: approvedPolicy };
      if (options.recoverInterrupted === true) {
        options = { ...options, manualLeavePolicyAuthorized: true };
      }
    }
    assertLeaveRequestDecisionAllowed(
      requestPayload,
      actionKey,
      input,
      options,
      resolvedLeaveType
    );
  }

  if (
    requestType === 'leave' &&
    actionKey === 'execute'
  ) {
    if (resolvedLeaveType?.leaveType === 'sick') {
      const approvalEvent = await dbFirst(
        db,
        `SELECT payload_json
           FROM employee_request_events
          WHERE salon_id = ?
            AND request_id = ?
            AND event_type IN ('approve', 'approved')
          ORDER BY created_at DESC
          LIMIT 1`,
        [salonId, cleanText(idValue)]
      );
      const approvalPayload = parsePayload(approvalEvent?.payload_json);
      if (approvalPayload.documentationVerified !== true) {
        throw new AppError(409, 'core_sick_leave:documentation_verification_required');
      }
      options = { ...options, leaveDecision: { documentationVerified: true, documentationStatus: 'verified' } };
    }
  }

  if (
    requestType === 'overtime' &&
    actionKey === 'execute'
  ) {
    if (options.ownOnly) {
      throw new AppError(
        403,
        'core_employee_request:employee_action_forbidden'
      );
    }
    if (options.recoverInterrupted === true) {
      const existingOvertime = await dbFirst(
        db,
        `SELECT id
           FROM employee_overtime_records
          WHERE salon_id = ? AND request_id = ? AND employee_id = ?
          LIMIT 1`,
        [salonId, cleanText(idValue), row.employee_id]
      );
      if (!existingOvertime) {
        throw new AppError(409, 'core_employee_request:execution_recovery_requires_review');
      }
      return legacyTransitionEmployeeRequest(
        db,
        salonId,
        idValue,
        action,
        input,
        actor,
        options
      );
    }
    return executeStatutoryOvertimeRequest(
      db,
      salonId,
      idValue,
      input,
      actor
    );
  }

  if (
    requestType === 'salary_advance' &&
    actionKey === 'execute'
  ) {
    if (options.ownOnly) {
      throw new AppError(
        403,
        'core_employee_request:employee_action_forbidden'
      );
    }
    const salaryAdvancePayload = parsePayload(row.payload_json);
    const existingAdvance = options.recoverInterrupted === true
      ? await dbFirst(
          db,
          `SELECT approved_halalas, first_deduction_month,
                  financial_reference
             FROM salary_advances
            WHERE salon_id = ? AND request_id = ? AND employee_id = ?
            LIMIT 1`,
          [salonId, cleanText(idValue), row.employee_id]
        )
      : null;
    if (existingAdvance) {
      input = {
        ...input,
        approvedHalalas: Number(existingAdvance.approved_halalas),
        firstDeductionMonth: cleanText(existingAdvance.first_deduction_month),
        financialReference: cleanText(existingAdvance.financial_reference),
      };
    } else {
      input = normalizeSalaryAdvanceExecution(
        salaryAdvancePayload,
        input
      );
      await assertSalaryAdvanceSchedulePossible(
        db,
        salonId,
        row.employee_id,
        salaryAdvancePayload,
        input
      );
    }
  }

  const transitioned = await legacyTransitionEmployeeRequest(
    db,
    salonId,
    idValue,
    action,
    input,
    actor,
    options
  );

  if (
    requestType !== 'leave' ||
    actionKey !== 'approve' ||
    options.ownOnly ||
    options.autoExecuteApprovedLeave !== true ||
    transitioned?.status !== 'approved'
  ) {
    return transitioned;
  }

  if (
    transitioned.execution_status !== 'not_started' ||
    cleanText(transitioned.source_reference_id)
  ) {
    throw new AppError(
      409,
      'core_employee_request:leave_auto_execution_state_conflict'
    );
  }

  // Re-enter the canonical dispatcher, not the legacy executor.
  // Approved financial policy and documentation evidence are
  // resolved again from the authoritative approval event.
  return transitionEmployeeRequest(
    db,
    salonId,
    idValue,
    'execute',
    {
      version: transitioned.version,
      idempotencyKey:
        'leave_auto_execute:' + transitioned.version,
    },
    actor,
    {
      ...options,
      autoExecuteApprovedLeave: false,
    }
  );
}
