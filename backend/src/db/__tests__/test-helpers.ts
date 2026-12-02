import { expect } from 'bun:test';
import {
  DbOperationError,
  type DbOperationErrorCode,
} from '../operations/errors';
import { seedDatabase, type SeedResult } from '../seed';

export interface PgErrorDetails {
  code?: string;
  constraint?: string;
  message: string;
}

/**
 * Unwraps Drizzle's DrizzleQueryError to extract the underlying PostgreSQL error code and constraint name.
 */
export function extractPgError(err: unknown): PgErrorDetails {
  if (err && typeof err === 'object') {
    const asRecord = err as Record<string, unknown>;
    const cause =
      asRecord.cause && typeof asRecord.cause === 'object'
        ? (asRecord.cause as Record<string, unknown>)
        : asRecord;

    return {
      code: typeof cause.code === 'string' ? cause.code : undefined,
      constraint:
        typeof cause.constraint === 'string' ? cause.constraint : undefined,
      message:
        typeof cause.message === 'string'
          ? cause.message
          : err instanceof Error
            ? err.message
            : String(err),
    };
  }
  return { message: String(err) };
}

/**
 * Asserts that a database operation rejects with a specific PostgreSQL SQLSTATE code
 * (e.g. '23514' CHECK, '23505' UNIQUE, '23503' FK) and optional constraint name.
 */
export async function expectPgError(
  operation: Promise<unknown>,
  expectedCode: string,
  expectedConstraint?: string
): Promise<PgErrorDetails> {
  let caught: unknown;
  try {
    await operation;
  } catch (err) {
    caught = err;
  }

  expect(caught).toBeDefined();
  const details = extractPgError(caught);
  expect(details.code).toBe(expectedCode);
  if (expectedConstraint) {
    expect(details.constraint).toBe(expectedConstraint);
  }
  return details;
}

export async function expectOpError(
  operation: Promise<unknown>,
  expectedCode: DbOperationErrorCode
): Promise<DbOperationError> {
  let caught: unknown;
  try {
    await operation;
  } catch (err) {
    caught = err;
  }

  expect(caught).toBeInstanceOf(DbOperationError);
  const opError = caught as DbOperationError;
  expect(opError.code).toBe(expectedCode);
  return opError;
}

export async function resetAndSeed(referenceNow?: Date): Promise<SeedResult> {
  return seedDatabase(referenceNow);
}
