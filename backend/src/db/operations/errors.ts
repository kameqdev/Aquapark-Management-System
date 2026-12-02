export type DbOperationErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'UNAUTHORIZED_ROLE'
  | 'INVALID_RFID_CHECKSUM'
  | 'BAND_NOT_FREE'
  | 'TICKET_UNPAID'
  | 'TICKET_ALREADY_USED'
  | 'VISIT_NOT_ACTIVE'
  | 'VISIT_NOT_SETTLED'
  | 'PAYMENT_FAILED'
  | 'ZONE_INACTIVE'
  | 'ZONE_OCCUPANCY_UNDERFLOW';

export class DbOperationError extends Error {
  readonly code: DbOperationErrorCode;

  constructor(code: DbOperationErrorCode, message: string) {
    super(message);
    this.name = 'DbOperationError';
    this.code = code;
  }
}

export function formatMoney(amount: number): string {
  return (Math.round(amount * 100) / 100).toFixed(2);
}

export function parsePositiveAmount(value: number | string, fieldName: string): string {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new DbOperationError(
      'INVALID_INPUT',
      `${fieldName} must be a finite number greater than 0`
    );
  }
  return formatMoney(num);
}
