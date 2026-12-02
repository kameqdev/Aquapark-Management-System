import { and, asc, eq, ne } from 'drizzle-orm';
import { db, type DbClient } from '../index';
import {
  auditLogs,
  passageEvents,
  rfidBands,
  tickets,
  vActiveVisits,
  visits,
  zones,
  type RfidBand,
  type Visit,
} from '../schema';
import { DbOperationError, formatMoney } from './errors';
import { requireActiveEmployee } from './pricing';
import { readRfidBand } from './rfid';

export type ActiveVisitRow = typeof vActiveVisits.$inferSelect;

export interface AssignTicketToRfidBandInput {
  cashierId: number;
  ticketCode: string;
  rfidUid: string;
  assignedAt?: Date;
}

/**
 * PU03: Przypisanie biletu do opaski RFID (F05, F07) + <<Include>> PU10.
 * Verifies RFID checksum and FREE status, binds the ticket to a new ACTIVE visit,
 * switches band status to ACTIVE, and writes an audit log entry.
 */
export async function assignTicketToRfidBand(
  input: AssignTicketToRfidBandInput
): Promise<Visit> {
  return db.transaction(async (tx) => {
    await requireActiveEmployee(input.cashierId, tx);

    // PU10: validate RFID frame checksum and read band
    const validatedBand = await readRfidBand(input.rfidUid, tx);

    const [lockedBand] = await tx
      .select()
      .from(rfidBands)
      .where(eq(rfidBands.rfidUid, validatedBand.rfidUid))
      .for('update');

    if (!lockedBand || lockedBand.status !== 'FREE') {
      throw new DbOperationError(
        'BAND_NOT_FREE',
        `Cannot assign ticket to RFID band "${validatedBand.rfidUid}" because its status is ${lockedBand?.status ?? 'UNKNOWN'}`
      );
    }

    const [ticket] = await tx
      .select()
      .from(tickets)
      .where(eq(tickets.ticketCode, input.ticketCode))
      .for('update');

    if (!ticket) {
      throw new DbOperationError(
        'NOT_FOUND',
        `Ticket "${input.ticketCode}" not found`
      );
    }

    if (!ticket.isPaid) {
      throw new DbOperationError(
        'TICKET_UNPAID',
        `Ticket "${input.ticketCode}" has not been paid`
      );
    }

    const [existingVisit] = await tx
      .select()
      .from(visits)
      .where(eq(visits.ticketCode, ticket.ticketCode));

    if (existingVisit) {
      throw new DbOperationError(
        'TICKET_ALREADY_USED',
        `Ticket "${ticket.ticketCode}" is already assigned to visit #${existingVisit.id}`
      );
    }

    const assignedAt = input.assignedAt ?? new Date();
    const [visit] = await tx
      .insert(visits)
      .values({
        ticketCode: ticket.ticketCode,
        rfidUid: lockedBand.rfidUid,
        status: 'ACTIVE',
        assignedAt,
        assignedByEmployeeId: input.cashierId,
      })
      .returning();

    if (!visit) {
      throw new DbOperationError('INVALID_INPUT', 'Failed to create visit record');
    }

    await tx
      .update(rfidBands)
      .set({ status: 'ACTIVE' })
      .where(eq(rfidBands.rfidUid, lockedBand.rfidUid));

    await tx.insert(auditLogs).values({
      eventType: 'BAND_ASSIGNED',
      employeeId: input.cashierId,
      entityType: 'visit',
      entityId: String(visit.id),
      details: {
        ticketCode: ticket.ticketCode,
        rfidUid: lockedBand.rfidUid,
      },
    });

    return visit;
  });
}

export interface StaySurchargeCalculation {
  stayMinutes: number;
  overtimeTriggered: boolean;
  overtimeMinutes: number;
  overtimeSurcharge: string;
  zoneSurcharge: string;
  totalSurcharge: string;
}

export interface PaidZonePassageRecord {
  zoneId: number;
  minuteRate: string;
  eventType: 'ENTRY' | 'EXIT';
  occurredAt: Date;
}

/**
 * PU02: Naliczenie dopłaty za przekroczenie czasu (F10) + dopłata za strefy płatne (np. Saunarium).
 * Pure calculation helper executed during PU01 settlement.
 */
export function calculateStaySurcharges(params: {
  startTime: Date;
  settledAt: Date;
  timeLimitMinutes: number | null;
  overtimeMinuteRate: string;
  acceptedPassages: PaidZonePassageRecord[];
}): StaySurchargeCalculation {
  const stayMs = Math.max(0, params.settledAt.getTime() - params.startTime.getTime());
  const stayMinutes = Math.ceil(stayMs / 60_000);

  const overtimeMinutes =
    params.timeLimitMinutes !== null
      ? Math.max(0, stayMinutes - params.timeLimitMinutes)
      : 0;
  const overtimeTriggered = overtimeMinutes > 0;
  const overtimeSurchargeNum = overtimeMinutes * Number(params.overtimeMinuteRate);

  // Pair ENTRY/EXIT intervals per paid zone (minuteRate > 0)
  const openEntryByZone = new Map<number, { enteredAt: Date; minuteRate: number }>();
  let zoneSurchargeNum = 0;

  for (const ev of params.acceptedPassages) {
    const rate = Number(ev.minuteRate);
    if (rate <= 0) continue;

    if (ev.eventType === 'ENTRY') {
      if (!openEntryByZone.has(ev.zoneId)) {
        openEntryByZone.set(ev.zoneId, {
          enteredAt: ev.occurredAt,
          minuteRate: rate,
        });
      }
    } else {
      const open = openEntryByZone.get(ev.zoneId);
      if (open) {
        const mins = Math.max(
          0,
          Math.ceil((ev.occurredAt.getTime() - open.enteredAt.getTime()) / 60_000)
        );
        zoneSurchargeNum += mins * open.minuteRate;
        openEntryByZone.delete(ev.zoneId);
      }
    }
  }

  // Close any unexited paid-zone session at settlement timestamp
  for (const open of openEntryByZone.values()) {
    const mins = Math.max(
      0,
      Math.ceil((params.settledAt.getTime() - open.enteredAt.getTime()) / 60_000)
    );
    zoneSurchargeNum += mins * open.minuteRate;
  }

  const overtimeSurcharge = formatMoney(overtimeSurchargeNum);
  const zoneSurcharge = formatMoney(zoneSurchargeNum);
  const totalSurcharge = formatMoney(Number(overtimeSurcharge) + Number(zoneSurcharge));

  return {
    stayMinutes,
    overtimeTriggered,
    overtimeMinutes,
    overtimeSurcharge,
    zoneSurcharge,
    totalSurcharge,
  };
}

export interface SettleCustomerVisitInput {
  cashierId: number;
  rfidUid: string;
  settledAt?: Date;
}

export interface SettleCustomerVisitResult extends StaySurchargeCalculation {
  visit: Visit;
}

/**
 * PU01: Rozliczenie pobytu klienta (F02) + optional <<Extend>> PU02 (F10).
 * Computes stay duration, overtime surcharge, and paid-zone surcharges,
 * transitions visit status ACTIVE -> SETTLED, and records an audit event.
 */
export async function settleCustomerVisit(
  input: SettleCustomerVisitInput
): Promise<SettleCustomerVisitResult> {
  return db.transaction(async (tx) => {
    await requireActiveEmployee(input.cashierId, tx);

    const band = await readRfidBand(input.rfidUid, tx);

    const [visit] = await tx
      .select()
      .from(visits)
      .where(and(eq(visits.rfidUid, band.rfidUid), eq(visits.status, 'ACTIVE')))
      .for('update');

    if (!visit) {
      throw new DbOperationError(
        'VISIT_NOT_ACTIVE',
        `No active visit found for RFID band "${band.rfidUid}"`
      );
    }

    const settledAt = input.settledAt ?? new Date();
    if (settledAt.getTime() < visit.assignedAt.getTime()) {
      throw new DbOperationError(
        'INVALID_INPUT',
        'settledAt cannot be earlier than visit assignedAt'
      );
    }

    const [ticket] = await tx
      .select()
      .from(tickets)
      .where(eq(tickets.ticketCode, visit.ticketCode));

    if (!ticket) {
      throw new DbOperationError(
        'NOT_FOUND',
        `Ticket "${visit.ticketCode}" linked to visit #${visit.id} not found`
      );
    }

    const acceptedPassages = await tx
      .select({
        zoneId: passageEvents.zoneId,
        minuteRate: zones.minuteRate,
        eventType: passageEvents.eventType,
        occurredAt: passageEvents.occurredAt,
      })
      .from(passageEvents)
      .innerJoin(zones, eq(passageEvents.zoneId, zones.id))
      .where(
        and(
          eq(passageEvents.visitId, visit.id),
          eq(passageEvents.isAccepted, true)
        )
      )
      .orderBy(asc(passageEvents.occurredAt));

    const startTime = visit.enteredAt ?? visit.assignedAt;
    const surcharges = calculateStaySurcharges({
      startTime,
      settledAt,
      timeLimitMinutes: ticket.timeLimitMinutes,
      overtimeMinuteRate: ticket.overtimeMinuteRate,
      acceptedPassages,
    });

    const [settledVisit] = await tx
      .update(visits)
      .set({
        status: 'SETTLED',
        settledAt,
        overtimeMinutes: surcharges.overtimeMinutes,
        overtimeSurcharge: surcharges.overtimeSurcharge,
        zoneSurcharge: surcharges.zoneSurcharge,
        settledByEmployeeId: input.cashierId,
      })
      .where(eq(visits.id, visit.id))
      .returning();

    if (!settledVisit) {
      throw new DbOperationError(
        'INVALID_INPUT',
        `Failed to settle visit #${visit.id}`
      );
    }

    await tx.insert(auditLogs).values({
      eventType: 'VISIT_SETTLED',
      employeeId: input.cashierId,
      entityType: 'visit',
      entityId: String(settledVisit.id),
      details: {
        rfidUid: band.rfidUid,
        ticketCode: visit.ticketCode,
        ...surcharges,
      },
    });

    return {
      visit: settledVisit,
      ...surcharges,
    };
  });
}

export interface ReleaseRfidBandInput {
  cashierId: number;
  rfidUid: string;
  closedAt?: Date;
}

export interface ReleaseRfidBandResult {
  visit: Visit;
  band: RfidBand;
}

/**
 * PU04: Zmiana statusu opaski na wolną (F11).
 * Requires the associated visit to already be SETTLED (payment confirmed),
 * closes the visit (SETTLED -> CLOSED), frees the RFID band (ACTIVE -> FREE),
 * and logs an audit entry.
 */
export async function releaseRfidBand(
  input: ReleaseRfidBandInput
): Promise<ReleaseRfidBandResult> {
  return db.transaction(async (tx) => {
    await requireActiveEmployee(input.cashierId, tx);

    const validatedBand = await readRfidBand(input.rfidUid, tx);

    const [lockedBand] = await tx
      .select()
      .from(rfidBands)
      .where(eq(rfidBands.rfidUid, validatedBand.rfidUid))
      .for('update');

    if (!lockedBand) {
      throw new DbOperationError(
        'NOT_FOUND',
        `RFID band "${validatedBand.rfidUid}" not found`
      );
    }

    const [openVisit] = await tx
      .select()
      .from(visits)
      .where(
        and(
          eq(visits.rfidUid, lockedBand.rfidUid),
          ne(visits.status, 'CLOSED')
        )
      )
      .for('update');

    if (!openVisit) {
      throw new DbOperationError(
        'NOT_FOUND',
        `No open visit found for RFID band "${lockedBand.rfidUid}"`
      );
    }

    if (openVisit.status !== 'SETTLED' || !openVisit.settledAt) {
      throw new DbOperationError(
        'VISIT_NOT_SETTLED',
        `Visit #${openVisit.id} must be settled before releasing RFID band "${lockedBand.rfidUid}"`
      );
    }

    const closedAt = input.closedAt ?? new Date();
    if (closedAt.getTime() < openVisit.settledAt.getTime()) {
      throw new DbOperationError(
        'INVALID_INPUT',
        'closedAt cannot be earlier than visit settledAt'
      );
    }

    const [closedVisit] = await tx
      .update(visits)
      .set({
        status: 'CLOSED',
        closedAt,
      })
      .where(eq(visits.id, openVisit.id))
      .returning();

    const [freedBand] = await tx
      .update(rfidBands)
      .set({ status: 'FREE' })
      .where(eq(rfidBands.rfidUid, lockedBand.rfidUid))
      .returning();

    if (!closedVisit || !freedBand) {
      throw new DbOperationError(
        'INVALID_INPUT',
        `Failed to release RFID band "${lockedBand.rfidUid}"`
      );
    }

    await tx.insert(auditLogs).values({
      eventType: 'BAND_RELEASED',
      employeeId: input.cashierId,
      entityType: 'rfid_band',
      entityId: freedBand.rfidUid,
      details: {
        visitId: closedVisit.id,
        ticketCode: closedVisit.ticketCode,
      },
    });

    return {
      visit: closedVisit,
      band: freedBand,
    };
  });
}

export async function listActiveVisits(
  client: DbClient = db
): Promise<ActiveVisitRow[]> {
  return client.select().from(vActiveVisits).orderBy(asc(vActiveVisits.visitId));
}
