export function pendingReconciliations(value: unknown,depth?:number): Array<{id:string;status:string}>;

export type ResponseReconciliationStatus =
  | "pending"
  | "needs_attention"
  | "unknown";

export interface ResponseReconciliationNotice {
  id: string;
  status: ResponseReconciliationStatus;
}

export function pendingResponseReconciliations(
  payload: unknown,
  httpStatus: number,
  requestOperationId: string
): ResponseReconciliationNotice[];


export interface CompletedReconciliationNotice {
  id: string;
  status: "completed";
}

export function confirmedResponseReconciliations(
  payload: unknown,
  httpStatus: number,
  requestOperationId: string
): CompletedReconciliationNotice[];

export function normalizeReconciliationNotice(
  value: unknown
): ResponseReconciliationNotice |
   CompletedReconciliationNotice |
   null;

export function reconciliationNoticePresentation(
  value: unknown,
  english?: boolean
): {
  id: string;
  tone: "warning";
  persistent: true;
  title: string;
  description: string;
} | null;
