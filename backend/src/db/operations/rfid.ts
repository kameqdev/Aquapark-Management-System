import { eq } from 'drizzle-orm';
import { db, type DbClient } from '../index';
import { rfidBands, type RfidBand } from '../schema';
import { DbOperationError } from './errors';

const RFID_UID_PATTERN = /^([A-Z0-9]+(?:-[A-Z0-9]+)*)-([0-9A-F]{2})$/;

/**
 * Computes a 1-byte XOR (LRC) checksum over an RFID payload as two uppercase hex characters.
 */
export function computeRfidChecksum(payload: string): string {
  let xor = 0;
  for (let i = 0; i < payload.length; i++) {
    xor ^= payload.charCodeAt(i);
  }
  return xor.toString(16).toUpperCase().padStart(2, '0');
}

/**
 * Builds a valid RFID UID with appended checksum (e.g. "RFID-0001" -> "RFID-0001-4C").
 */
export function buildRfidUid(serial: string): string {
  const normalized = serial.trim().toUpperCase();
  if (!normalized || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(normalized)) {
    throw new DbOperationError(
      'INVALID_INPUT',
      `Invalid RFID serial format: "${serial}"`
    );
  }
  return `${normalized}-${computeRfidChecksum(normalized)}`;
}

/**
 * PU10 (step 2): Verifies the data frame checksum of an RFID UID read from the chip.
 */
export function verifyRfidUidChecksum(rawUid: string): boolean {
  const match = RFID_UID_PATTERN.exec(rawUid.trim().toUpperCase());
  if (!match) {
    return false;
  }
  const payload = match[1];
  const providedChecksum = match[2];
  if (!payload || !providedChecksum) {
    return false;
  }
  return computeRfidChecksum(payload) === providedChecksum;
}

/**
 * PU10: Odczytanie identyfikatora opaski RFID.
 * Validates the transponder frame checksum and fetches the physical band by PK `rfid_uid`.
 */
export async function readRfidBand(
  rawUid: string,
  client: DbClient = db
): Promise<RfidBand> {
  const normalized = rawUid.trim().toUpperCase();
  if (!verifyRfidUidChecksum(normalized)) {
    throw new DbOperationError(
      'INVALID_RFID_CHECKSUM',
      `RFID transmission error: invalid checksum for "${rawUid}"`
    );
  }

  const [band] = await client
    .select()
    .from(rfidBands)
    .where(eq(rfidBands.rfidUid, normalized));

  if (!band) {
    throw new DbOperationError(
      'NOT_FOUND',
      `RFID band "${normalized}" is not registered in the system`
    );
  }

  return band;
}
