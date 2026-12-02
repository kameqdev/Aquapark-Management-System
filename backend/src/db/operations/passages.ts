import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '../index';
import {
  passageEvents,
  tickets,
  ticketTypeZones,
  visits,
  zones,
  type PassageEvent,
  type Zone,
} from '../schema';
import { DbOperationError } from './errors';
import { readRfidBand } from './rfid';

export interface RegisterZoneEntryInput {
  rfidUid: string;
  zoneId: number;
  occurredAt?: Date;
}

export interface RegisterZoneEntryResult {
  accepted: boolean;
  denialReason: string | null;
  passageEvent: PassageEvent;
  zone: Zone;
}

/**
 * PU07: Rejestracja wejścia do strefy (F08, F12, F13, F14, N01, N03)
 * + <<Include>> PU10 (Odczytanie identyfikatora opaski RFID)
 * + <<Extend>> PU09 (Zablokowanie przejścia przez bramkę).
 *
 * Uses SELECT ... FOR UPDATE on the target zone to serialize concurrent entries.
 * On denial (PU09), commits a rejected passage event with `denialReason` and leaves occupancy unchanged.
 */
export async function registerZoneEntry(
  input: RegisterZoneEntryInput
): Promise<RegisterZoneEntryResult> {
  return db.transaction(async (tx) => {
    // PU10: verify RFID checksum and ensure band exists
    const band = await readRfidBand(input.rfidUid, tx);

    // Lock target zone row to enforce BHP capacity atomically under concurrency (N03)
    const [zone] = await tx
      .select()
      .from(zones)
      .where(eq(zones.id, input.zoneId))
      .for('update');

    if (!zone) {
      throw new DbOperationError('NOT_FOUND', `Zone #${input.zoneId} not found`);
    }

    if (!zone.isActive) {
      throw new DbOperationError(
        'ZONE_INACTIVE',
        `Zone "${zone.name}" is inactive`
      );
    }

    const occurredAt = input.occurredAt ?? new Date();

    const [activeVisit] = await tx
      .select({
        visitId: visits.id,
        enteredAt: visits.enteredAt,
        ticketTypeId: tickets.ticketTypeId,
      })
      .from(visits)
      .innerJoin(tickets, eq(visits.ticketCode, tickets.ticketCode))
      .where(and(eq(visits.rfidUid, band.rfidUid), eq(visits.status, 'ACTIVE')));

    // Helper for PU09 denial logging (committed inside transaction!)
    const recordDenial = async (
      visitId: number | null,
      denialReason: string
    ): Promise<RegisterZoneEntryResult> => {
      const [passageEvent] = await tx
        .insert(passageEvents)
        .values({
          visitId,
          rfidUid: band.rfidUid,
          zoneId: zone.id,
          eventType: 'ENTRY',
          isAccepted: false,
          denialReason,
          occurredAt,
        })
        .returning();

      if (!passageEvent) {
        throw new DbOperationError(
          'INVALID_INPUT',
          'Failed to record denied passage event'
        );
      }

      return {
        accepted: false,
        denialReason,
        passageEvent,
        zone,
      };
    };

    if (!activeVisit) {
      return recordDenial(null, 'No active visit assigned to RFID band');
    }

    // Verify zone permissions (F12 / PU07 step 2)
    const [permission] = await tx
      .select()
      .from(ticketTypeZones)
      .where(
        and(
          eq(ticketTypeZones.ticketTypeId, activeVisit.ticketTypeId),
          eq(ticketTypeZones.zoneId, zone.id)
        )
      );

    if (!permission) {
      return recordDenial(
        activeVisit.visitId,
        'Ticket does not grant access to this zone'
      );
    }

    // Verify BHP capacity limit (F08 / PU07 step 3)
    if (zone.currentOccupancy >= zone.maxCapacity) {
      return recordDenial(activeVisit.visitId, 'Zone capacity limit reached');
    }

    // PU07 step 4: accept entry, increment occupancy, record first entry timestamp
    const [updatedZone] = await tx
      .update(zones)
      .set({ currentOccupancy: sql`${zones.currentOccupancy} + 1` })
      .where(eq(zones.id, zone.id))
      .returning();

    if (activeVisit.enteredAt === null) {
      await tx
        .update(visits)
        .set({ enteredAt: occurredAt })
        .where(eq(visits.id, activeVisit.visitId));
    }

    const [passageEvent] = await tx
      .insert(passageEvents)
      .values({
        visitId: activeVisit.visitId,
        rfidUid: band.rfidUid,
        zoneId: zone.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt,
      })
      .returning();

    if (!updatedZone || !passageEvent) {
      throw new DbOperationError(
        'INVALID_INPUT',
        'Failed to register zone entry'
      );
    }

    return {
      accepted: true,
      denialReason: null,
      passageEvent,
      zone: updatedZone,
    };
  });
}

export interface RegisterZoneExitInput {
  rfidUid: string;
  zoneId: number;
  occurredAt?: Date;
}

export interface RegisterZoneExitResult {
  passageEvent: PassageEvent;
  zone: Zone;
}

/**
 * PU08: Rejestracja wyjścia ze strefy (F15, N01) + <<Include>> PU10.
 * Atomically decrements zone occupancy (guarded against underflow) and logs EXIT passage.
 */
export async function registerZoneExit(
  input: RegisterZoneExitInput
): Promise<RegisterZoneExitResult> {
  return db.transaction(async (tx) => {
    // PU10: verify RFID checksum and read band
    const band = await readRfidBand(input.rfidUid, tx);

    const [zone] = await tx
      .select()
      .from(zones)
      .where(eq(zones.id, input.zoneId))
      .for('update');

    if (!zone) {
      throw new DbOperationError('NOT_FOUND', `Zone #${input.zoneId} not found`);
    }

    if (zone.currentOccupancy <= 0) {
      throw new DbOperationError(
        'ZONE_OCCUPANCY_UNDERFLOW',
        `Zone "${zone.name}" occupancy is already 0 and cannot be decremented`
      );
    }

    const [openVisit] = await tx
      .select({ id: visits.id })
      .from(visits)
      .where(
        and(eq(visits.rfidUid, band.rfidUid), ne(visits.status, 'CLOSED'))
      );

    const occurredAt = input.occurredAt ?? new Date();

    const [updatedZone] = await tx
      .update(zones)
      .set({ currentOccupancy: sql`${zones.currentOccupancy} - 1` })
      .where(eq(zones.id, zone.id))
      .returning();

    const [passageEvent] = await tx
      .insert(passageEvents)
      .values({
        visitId: openVisit?.id ?? null,
        rfidUid: band.rfidUid,
        zoneId: zone.id,
        eventType: 'EXIT',
        isAccepted: true,
        denialReason: null,
        occurredAt,
      })
      .returning();

    if (!updatedZone || !passageEvent) {
      throw new DbOperationError(
        'INVALID_INPUT',
        'Failed to register zone exit'
      );
    }

    return {
      passageEvent,
      zone: updatedZone,
    };
  });
}
