import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../index';
import {
  assignTicketToRfidBand,
  buildRfidUid,
  createCashDeskTicket,
  generateFinancialReport,
  getFacilityOccupancySummary,
  getTicketByCode,
  getZoneOccupancy,
  listActiveVisits,
  purchaseTicketOnline,
  readRfidBand,
  registerZoneEntry,
  registerZoneExit,
  releaseRfidBand,
  settleCustomerVisit,
  updateTicketTypePricing,
  updateZoneMinuteRate,
  verifyRfidUidChecksum,
} from '../operations';
import {
  auditLogs,
  passageEvents,
  rfidBands,
  tickets,
  visits,
  zones,
} from '../schema';
import { type SeedResult } from '../seed';
import { expectOpError, resetAndSeed } from './test-helpers';

describe('Use-Case Database Operations (PU01–PU12)', () => {
  const BASE_NOW = new Date('2026-12-02T12:00:00.000Z');
  let seeded: SeedResult;

  beforeEach(async () => {
    seeded = await resetAndSeed(BASE_NOW);
  });

  afterAll(async () => {
    await resetAndSeed();
  });

  // ==========================================================================
  // PU10: Odczytanie identyfikatora opaski RFID
  // ==========================================================================
  describe('PU10: Reading RFID Band Identifier', () => {
    test('validates checksum and reads a registered band by natural PK rfid_uid', async () => {
      const uid = seeded.bands.free[0]!;
      expect(verifyRfidUidChecksum(uid)).toBe(true);

      const band = await readRfidBand(uid);
      expect(band.rfidUid).toBe(uid);
      expect(band.status).toBe('FREE');
    });

    test('rejects corrupted RFID frames with invalid checksum (PU10 step 4.1)', async () => {
      const validUid = seeded.bands.free[0]!;
      const lastChar = validUid.at(-1)!;
      const corruptedLastChar = lastChar === '0' ? '1' : '0';
      const corruptedUid = `${validUid.slice(0, -1)}${corruptedLastChar}`;

      expect(verifyRfidUidChecksum(corruptedUid)).toBe(false);
      await expectOpError(readRfidBand(corruptedUid), 'INVALID_RFID_CHECKSUM');
    });

    test('rejects a well-formed but unregistered RFID UID', async () => {
      const unknownUid = buildRfidUid('RFID-8888');
      await expectOpError(readRfidBand(unknownUid), 'NOT_FOUND');
    });
  });

  // ==========================================================================
  // PU11: Zakup biletu przez Internet
  // ==========================================================================
  describe('PU11: Online Ticket Purchase', () => {
    test('creates anonymous paid tickets with snapshots and audit log on authorized payment', async () => {
      const result = await purchaseTicketOnline({
        ticketTypeId: seeded.ticketTypes.standard2h.id,
        quantity: 2,
        paymentAuthorizer: async (amount) => {
          expect(amount).toBe('110.00');
          return true;
        },
        purchasedAt: BASE_NOW,
      });

      expect(result.totalAmount).toBe('110.00');
      expect(result.tickets).toHaveLength(2);
      expect(result.tickets[0]!.ticketCode).not.toBe(
        result.tickets[1]!.ticketCode
      );
      for (const ticket of result.tickets) {
        expect(ticket.isPaid).toBe(true);
        expect(ticket.purchaseChannel).toBe('ONLINE');
        expect(ticket.basePrice).toBe('55.00');
        expect(ticket.timeLimitMinutes).toBe(120);
        expect(ticket.overtimeMinuteRate).toBe('1.00');
      }

      const logs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.eventType, 'TICKET_SOLD_ONLINE'))
        .orderBy(desc(auditLogs.id));

      expect(logs[0]!.employeeId).toBeNull();
      expect(logs[0]!.entityType).toBe('ticket');
      expect(logs[0]!.details).toEqual({
        ticketCodes: expect.arrayContaining(
          result.tickets.map((t) => t.ticketCode)
        ),
        ticketTypeId: seeded.ticketTypes.standard2h.id,
        ticketTypeName: 'Standard 2h',
        quantity: 2,
        totalAmount: '110.00',
      });
    });

    test('generates unique ticket codes across separate online purchases', async () => {
      const first = await purchaseTicketOnline({
        ticketTypeId: seeded.ticketTypes.standard1h.id,
      });
      const second = await purchaseTicketOnline({
        ticketTypeId: seeded.ticketTypes.allDay.id,
      });

      expect(first.tickets[0]!.ticketCode).not.toBe(
        second.tickets[0]!.ticketCode
      );
      expect(first.tickets[0]!.isPaid).toBe(true);
      expect(second.tickets[0]!.isPaid).toBe(true);
    });

    test('rolls back tickets and audit log when online payment fails (PU11 step 6.2)', async () => {
      const beforeTickets = await db.select().from(tickets);
      const beforeLogs = await db.select().from(auditLogs);

      await expectOpError(
        purchaseTicketOnline({
          ticketTypeId: seeded.ticketTypes.vipSauna2h.id,
          quantity: 2,
          paymentAuthorizer: () => false,
        }),
        'PAYMENT_FAILED'
      );

      expect((await db.select().from(tickets)).length).toBe(
        beforeTickets.length
      );
      expect((await db.select().from(auditLogs)).length).toBe(
        beforeLogs.length
      );
    });
  });

  // ==========================================================================
  // PU12: Przeglądanie bieżącego obłożenia stref
  // ==========================================================================
  describe('PU12: Real-Time Zone Occupancy Monitoring', () => {
    test('returns accurate per-zone and facility-wide occupancy from v_zone_occupancy', async () => {
      const rows = await getZoneOccupancy();
      expect(rows).toHaveLength(3);

      const pools = rows.find((z) => z.name === 'Recreational Pools')!;
      const sauna = rows.find((z) => z.name === 'Sauna Zone')!;
      const slides = rows.find((z) => z.name === 'Water Slides')!;

      expect(pools.currentOccupancy).toBe(2);
      expect(pools.availableSpots).toBe(448);
      expect(pools.gateStatus).toBe('AVAILABLE');

      expect(sauna.currentOccupancy).toBe(1);
      expect(sauna.maxCapacity).toBe(50);
      expect(sauna.occupancyPercentage).toBe('2.0');

      expect(slides.currentOccupancy).toBe(0);

      const summary = await getFacilityOccupancySummary();
      expect(summary.totalOccupancy).toBe(3);
      expect(summary.totalCapacity).toBe(600);
      expect(summary.totalAvailableSpots).toBe(597);
      expect(summary.occupancyPercentage).toBe(0.5);
    });
  });

  // ==========================================================================
  // PU03: Przypisanie biletu do opaski RFID
  // ==========================================================================
  describe('PU03: Assigning Ticket to RFID Band', () => {
    test('assigns a paid ticket to a FREE band, activates both, and logs BAND_ASSIGNED', async () => {
      const ticketCode = seeded.unusedOnlineTicketCodes[0]!;
      const freeBandUid = seeded.bands.free[0]!;

      const visit = await assignTicketToRfidBand({
        cashierId: seeded.employees.cashier1.id,
        ticketCode,
        rfidUid: freeBandUid,
        assignedAt: BASE_NOW,
      });

      expect(visit.status).toBe('ACTIVE');
      expect(visit.ticketCode).toBe(ticketCode);
      expect(visit.rfidUid).toBe(freeBandUid);
      expect(visit.enteredAt).toBeNull();

      const band = await readRfidBand(freeBandUid);
      expect(band.status).toBe('ACTIVE');

      const activeList = await listActiveVisits();
      expect(activeList.some((v) => v.visitId === visit.id)).toBe(true);

      const logs = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.eventType, 'BAND_ASSIGNED'),
            eq(auditLogs.entityId, String(visit.id))
          )
        );
      expect(logs).toHaveLength(1);
    });

    test('allows MANAGER to perform cashier band assignment (actor generalization)', async () => {
      const visit = await assignTicketToRfidBand({
        cashierId: seeded.employees.manager.id,
        ticketCode: seeded.unusedOnlineTicketCodes[1]!,
        rfidUid: seeded.bands.free[1]!,
        assignedAt: BASE_NOW,
      });

      expect(visit.assignedByEmployeeId).toBe(seeded.employees.manager.id);
    });

    test('rejects assignment to an occupied, lost, or damaged RFID band (PU03 step 4.1)', async () => {
      const ticketCode = seeded.unusedOnlineTicketCodes[0]!;

      await expectOpError(
        assignTicketToRfidBand({
          cashierId: seeded.employees.cashier1.id,
          ticketCode,
          rfidUid: seeded.bands.active[0]!,
        }),
        'BAND_NOT_FREE'
      );

      await expectOpError(
        assignTicketToRfidBand({
          cashierId: seeded.employees.cashier1.id,
          ticketCode,
          rfidUid: seeded.bands.lost,
        }),
        'BAND_NOT_FREE'
      );

      await expectOpError(
        assignTicketToRfidBand({
          cashierId: seeded.employees.cashier1.id,
          ticketCode,
          rfidUid: seeded.bands.damaged,
        }),
        'BAND_NOT_FREE'
      );
    });

    test('rejects unpaid tickets and already redeemed tickets', async () => {
      const unpaid = await createCashDeskTicket({
        ticketTypeId: seeded.ticketTypes.standard1h.id,
        isPaid: false,
      });

      await expectOpError(
        assignTicketToRfidBand({
          cashierId: seeded.employees.cashier1.id,
          ticketCode: unpaid.ticketCode,
          rfidUid: seeded.bands.free[0]!,
        }),
        'TICKET_UNPAID'
      );

      await expectOpError(
        assignTicketToRfidBand({
          cashierId: seeded.employees.cashier1.id,
          ticketCode: 'AQP-HIST-0001',
          rfidUid: seeded.bands.free[0]!,
        }),
        'TICKET_ALREADY_USED'
      );
    });
  });

  // ==========================================================================
  // PU07, PU08 & PU09: Bramki RFID — wejścia, wyjścia i blokady przejścia
  // ==========================================================================
  describe('PU07, PU08 & PU09: RFID Gate Entry, Exit & Blocking', () => {
    test('PU07: accepts permitted zone entry, increments occupancy, and sets first entered_at', async () => {
      const freeBandUid = seeded.bands.free[0]!;
      const visit = await assignTicketToRfidBand({
        cashierId: seeded.employees.cashier1.id,
        ticketCode: seeded.unusedOnlineTicketCodes[0]!,
        rfidUid: freeBandUid,
        assignedAt: BASE_NOW,
      });
      expect(visit.enteredAt).toBeNull();

      const entryTime = new Date(BASE_NOW.getTime() + 2 * 60_000);
      const entry = await registerZoneEntry({
        rfidUid: freeBandUid,
        zoneId: seeded.zones.pools.id,
        occurredAt: entryTime,
      });

      expect(entry.accepted).toBe(true);
      expect(entry.denialReason).toBeNull();
      expect(entry.zone.currentOccupancy).toBe(3); // was 2
      expect(entry.passageEvent.eventType).toBe('ENTRY');
      expect(entry.passageEvent.isAccepted).toBe(true);

      const [updatedVisit] = await db
        .select()
        .from(visits)
        .where(eq(visits.id, visit.id));
      expect(updatedVisit!.enteredAt?.getTime()).toBe(entryTime.getTime());
    });

    test('PU09: blocks entry on missing zone permissions without changing occupancy', async () => {
      // active[0] has Standard 2h (no Sauna Zone access)
      const standardBandUid = seeded.bands.active[0]!;
      const beforeSaunaOccupancy = seeded.zones.sauna.currentOccupancy;

      const result = await registerZoneEntry({
        rfidUid: standardBandUid,
        zoneId: seeded.zones.sauna.id,
        occurredAt: BASE_NOW,
      });

      expect(result.accepted).toBe(false);
      expect(result.denialReason).toBe(
        'Ticket does not grant access to this zone'
      );
      expect(result.zone.currentOccupancy).toBe(beforeSaunaOccupancy);
      expect(result.passageEvent.isAccepted).toBe(false);
      expect(result.passageEvent.denialReason).toBe(result.denialReason);

      const [persistedEvent] = await db
        .select()
        .from(passageEvents)
        .where(eq(passageEvents.id, result.passageEvent.id));
      expect(persistedEvent).toBeDefined();
      expect(persistedEvent!.isAccepted).toBe(false);
    });

    test('PU09: blocks entry when zone capacity limit is reached (BHP limit)', async () => {
      // Fill Sauna Zone to 50/50
      await db
        .update(zones)
        .set({ currentOccupancy: 50 })
        .where(eq(zones.id, seeded.zones.sauna.id));

      // active[2] holds VIP + Sauna 2h (has permission, but zone is full!)
      const vipBandUid = seeded.bands.active[2]!;
      const result = await registerZoneEntry({
        rfidUid: vipBandUid,
        zoneId: seeded.zones.sauna.id,
        occurredAt: BASE_NOW,
      });

      expect(result.accepted).toBe(false);
      expect(result.denialReason).toBe('Zone capacity limit reached');
      expect(result.zone.currentOccupancy).toBe(50);
    });

    test('PU09: blocks entry for an unassigned FREE RFID band and records null visit_id', async () => {
      const result = await registerZoneEntry({
        rfidUid: seeded.bands.free[5]!,
        zoneId: seeded.zones.pools.id,
        occurredAt: BASE_NOW,
      });

      expect(result.accepted).toBe(false);
      expect(result.denialReason).toBe('No active visit assigned to RFID band');
      expect(result.passageEvent.visitId).toBeNull();
    });

    test('N03 concurrency: serializes two simultaneous entries competing for the last free spot', async () => {
      // Leave exactly 1 spot in Water Slides (99/100)
      await db
        .update(zones)
        .set({ currentOccupancy: 99 })
        .where(eq(zones.id, seeded.zones.slides.id));

      const [resA, resB] = await Promise.all([
        registerZoneEntry({
          rfidUid: seeded.bands.active[0]!,
          zoneId: seeded.zones.slides.id,
          occurredAt: BASE_NOW,
        }),
        registerZoneEntry({
          rfidUid: seeded.bands.active[1]!,
          zoneId: seeded.zones.slides.id,
          occurredAt: BASE_NOW,
        }),
      ]);

      const acceptedCount = [resA, resB].filter((r) => r.accepted).length;
      const deniedCount = [resA, resB].filter((r) => !r.accepted).length;

      expect(acceptedCount).toBe(1);
      expect(deniedCount).toBe(1);

      const denied = resA.accepted ? resB : resA;
      expect(denied.denialReason).toBe('Zone capacity limit reached');

      const [slidesRow] = await db
        .select()
        .from(zones)
        .where(eq(zones.id, seeded.zones.slides.id));
      expect(slidesRow!.currentOccupancy).toBe(100);
    });

    test('PU08: registers zone exit, decrements occupancy, and guards against underflow', async () => {
      // active[0] exits Recreational Pools (2 -> 1)
      const exit = await registerZoneExit({
        rfidUid: seeded.bands.active[0]!,
        zoneId: seeded.zones.pools.id,
        occurredAt: BASE_NOW,
      });

      expect(exit.zone.currentOccupancy).toBe(1);
      expect(exit.passageEvent.eventType).toBe('EXIT');
      expect(exit.passageEvent.isAccepted).toBe(true);

      // Water Slides has occupancy 0 -> exit must fail with underflow error
      await expectOpError(
        registerZoneExit({
          rfidUid: seeded.bands.active[0]!,
          zoneId: seeded.zones.slides.id,
          occurredAt: BASE_NOW,
        }),
        'ZONE_OCCUPANCY_UNDERFLOW'
      );
    });
  });

  // ==========================================================================
  // PU01, PU02 & PU04: Rozliczenie pobytu, dopłaty i zwolnienie opaski
  // ==========================================================================
  describe('PU01, PU02 & PU04: Settlement, Surcharges & Band Release', () => {
    test('PU01 (no overtime): settles a stay within limit with 0.00 surcharge', async () => {
      // active[0] has Standard 2h (limit 120 min), entered 40 min before BASE_NOW
      const settlement = await settleCustomerVisit({
        cashierId: seeded.employees.cashier1.id,
        rfidUid: seeded.bands.active[0]!,
        settledAt: BASE_NOW,
      });

      expect(settlement.stayMinutes).toBe(40);
      expect(settlement.overtimeTriggered).toBe(false);
      expect(settlement.overtimeMinutes).toBe(0);
      expect(settlement.overtimeSurcharge).toBe('0.00');
      expect(settlement.zoneSurcharge).toBe('0.00');
      expect(settlement.totalSurcharge).toBe('0.00');
      expect(settlement.visit.status).toBe('SETTLED');
    });

    test('PU01 + PU02 (overtime): computes and persists overtime surcharge when limit is exceeded', async () => {
      // active[1] has Standard 1h (limit 60 min, rate 1.00/min), entered 75 min before BASE_NOW -> 15 min overtime
      const settlement = await settleCustomerVisit({
        cashierId: seeded.employees.cashier2.id,
        rfidUid: seeded.bands.active[1]!,
        settledAt: BASE_NOW,
      });

      expect(settlement.stayMinutes).toBe(75);
      expect(settlement.overtimeTriggered).toBe(true);
      expect(settlement.overtimeMinutes).toBe(15);
      expect(settlement.overtimeSurcharge).toBe('15.00');
      expect(settlement.zoneSurcharge).toBe('0.00');
      expect(settlement.totalSurcharge).toBe('15.00');
      expect(settlement.visit.overtimeMinutes).toBe(15);
      expect(settlement.visit.overtimeSurcharge).toBe('15.00');
    });

    test('PU01 + PU02 (paid Sauna Zone surcharge): bills minutes spent inside Sauna Zone', async () => {
      // active[2] has VIP + Sauna 2h (limit 120 min), entered Pools 50 min ago, entered Sauna 20 min ago
      const settlement = await settleCustomerVisit({
        cashierId: seeded.employees.cashier1.id,
        rfidUid: seeded.bands.active[2]!,
        settledAt: BASE_NOW,
      });

      expect(settlement.stayMinutes).toBe(50);
      expect(settlement.overtimeTriggered).toBe(false);
      expect(settlement.overtimeSurcharge).toBe('0.00');
      // 20 min in Sauna Zone * 1.20 = 24.00
      expect(settlement.zoneSurcharge).toBe('24.00');
      expect(settlement.totalSurcharge).toBe('24.00');
    });

    test('PU01 (All-Day Pass): incurs zero overtime even after an 8-hour stay', async () => {
      const bandUid = seeded.bands.free[0]!;
      const allDayTicketCode = seeded.unusedOnlineTicketCodes[1]!; // All-Day Pass (limit = null)

      await assignTicketToRfidBand({
        cashierId: seeded.employees.cashier1.id,
        ticketCode: allDayTicketCode,
        rfidUid: bandUid,
        assignedAt: BASE_NOW,
      });

      await registerZoneEntry({
        rfidUid: bandUid,
        zoneId: seeded.zones.pools.id,
        occurredAt: new Date(BASE_NOW.getTime() + 60_000),
      });

      const eightHoursLater = new Date(BASE_NOW.getTime() + 481 * 60_000);
      const settlement = await settleCustomerVisit({
        cashierId: seeded.employees.cashier1.id,
        rfidUid: bandUid,
        settledAt: eightHoursLater,
      });

      expect(settlement.stayMinutes).toBe(480);
      expect(settlement.overtimeTriggered).toBe(false);
      expect(settlement.overtimeSurcharge).toBe('0.00');
      expect(settlement.totalSurcharge).toBe('0.00');
    });

    test('PU04: blocks releasing an unsettled visit (F11), then frees band after settlement for reuse', async () => {
      const bandUid = seeded.bands.active[0]!;

      // Cannot release while still ACTIVE
      await expectOpError(
        releaseRfidBand({
          cashierId: seeded.employees.cashier1.id,
          rfidUid: bandUid,
          closedAt: BASE_NOW,
        }),
        'VISIT_NOT_SETTLED'
      );

      // Settle first (PU01)
      await settleCustomerVisit({
        cashierId: seeded.employees.cashier1.id,
        rfidUid: bandUid,
        settledAt: BASE_NOW,
      });

      // Now release (PU04)
      const released = await releaseRfidBand({
        cashierId: seeded.employees.cashier1.id,
        rfidUid: bandUid,
        closedAt: new Date(BASE_NOW.getTime() + 60_000),
      });

      expect(released.visit.status).toBe('CLOSED');
      expect(released.band.status).toBe('FREE');

      // Freed band can immediately be reassigned to a new ticket (PU03)
      const reusedVisit = await assignTicketToRfidBand({
        cashierId: seeded.employees.cashier1.id,
        ticketCode: seeded.unusedOnlineTicketCodes[0]!,
        rfidUid: bandUid,
        assignedAt: new Date(BASE_NOW.getTime() + 120_000),
      });
      expect(reusedVisit.status).toBe('ACTIVE');
    });
  });

  // ==========================================================================
  // PU05: Generowanie raportu finansowego
  // ==========================================================================
  describe('PU05: Financial Report Generation', () => {
    test('aggregates paid tickets by tariff and settled surcharges in range, excluding unpaid tickets', async () => {
      // Insert an unpaid ticket in range — must be excluded from revenue!
      await createCashDeskTicket({
        ticketTypeId: seeded.ticketTypes.vipSauna2h.id,
        isPaid: false,
        purchasedAt: BASE_NOW,
      });

      const from = new Date(BASE_NOW.getTime() - 360 * 60_000);
      const to = new Date(BASE_NOW.getTime() + 60_000);

      const report = await generateFinancialReport({
        managerId: seeded.employees.manager.id,
        from,
        to,
      });

      // Seeded paid tickets:
      // Standard 1h: 3 * 35.00 = 105.00
      // Standard 2h: 2 * 55.00 = 110.00
      // All-Day Pass: 1 * 95.00 = 95.00
      // VIP + Sauna 2h: 2 * 120.00 = 240.00
      // Total tickets = 8, ticket revenue = 550.00
      expect(report.totalTicketsSold).toBe(8);
      expect(report.totalTicketRevenue).toBe('550.00');

      const byName = new Map(
        report.ticketCategories.map((c) => [c.ticketTypeName, c])
      );
      expect(byName.get('Standard 1h')).toMatchObject({
        ticketsSold: 3,
        revenue: '105.00',
      });
      expect(byName.get('VIP + Sauna 2h')).toMatchObject({
        ticketsSold: 2,
        revenue: '240.00',
      });

      // Seeded settled visits:
      // Hist #1: 0.00, Hist #2: 15.00 overtime, Hist #3: 15.00 overtime + 30.00 zone
      expect(report.settledVisitsCount).toBe(3);
      expect(report.totalOvertimeMinutes).toBe(25);
      expect(report.overtimeSurchargeRevenue).toBe('30.00');
      expect(report.zoneSurchargeRevenue).toBe('30.00');
      expect(report.totalSurchargeRevenue).toBe('60.00');
      expect(report.grandTotalRevenue).toBe('610.00');

      const logs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.eventType, 'FINANCIAL_REPORT_GENERATED'));
      expect(logs).toHaveLength(1);
      expect(logs[0]!.employeeId).toBe(seeded.employees.manager.id);
    });

    test('enforces MANAGER-only access (N07) and rejects invalid date intervals', async () => {
      await expectOpError(
        generateFinancialReport({
          managerId: seeded.employees.cashier1.id,
          from: new Date(BASE_NOW.getTime() - 60_000),
          to: BASE_NOW,
        }),
        'UNAUTHORIZED_ROLE'
      );

      await expectOpError(
        generateFinancialReport({
          managerId: seeded.employees.manager.id,
          from: BASE_NOW,
          to: new Date(BASE_NOW.getTime() - 60_000),
        }),
        'INVALID_INPUT'
      );
    });
  });

  // ==========================================================================
  // PU06: Modyfikacja cennika biletów i stawek dopłat
  // ==========================================================================
  describe('PU06: Price List & Surcharge Rate Modification', () => {
    test('updates tariff and zone rates while preserving historical snapshots on sold tickets', async () => {
      const updatedTariff = await updateTicketTypePricing({
        managerId: seeded.employees.manager.id,
        ticketTypeId: seeded.ticketTypes.standard1h.id,
        basePrice: 42.5,
        overtimeMinuteRate: 1.4,
      });

      expect(updatedTariff.basePrice).toBe('42.50');
      expect(updatedTariff.overtimeMinuteRate).toBe('1.40');

      // Already sold ticket retains original 35.00 / 1.00 snapshot
      const oldTicket = await getTicketByCode('AQP-HIST-0001');
      expect(oldTicket!.basePrice).toBe('35.00');
      expect(oldTicket!.overtimeMinuteRate).toBe('1.00');

      // Newly sold ticket captures updated 42.50 / 1.40 snapshot
      const newTicket = await createCashDeskTicket({
        ticketTypeId: seeded.ticketTypes.standard1h.id,
      });
      expect(newTicket.basePrice).toBe('42.50');
      expect(newTicket.overtimeMinuteRate).toBe('1.40');

      // Update Sauna Zone minute surcharge rate
      const updatedSauna = await updateZoneMinuteRate({
        managerId: seeded.employees.manager.id,
        zoneId: seeded.zones.sauna.id,
        minuteRate: 1.8,
      });
      expect(updatedSauna.minuteRate).toBe('1.80');

      const pricingLogs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.eventType, 'PRICING_UPDATED'));
      expect(pricingLogs).toHaveLength(2);
    });

    test('rejects non-positive rates (PU06 step 5.1) and blocks CASHIER role (N07)', async () => {
      await expectOpError(
        updateTicketTypePricing({
          managerId: seeded.employees.manager.id,
          ticketTypeId: seeded.ticketTypes.standard1h.id,
          basePrice: 0,
        }),
        'INVALID_INPUT'
      );

      await expectOpError(
        updateZoneMinuteRate({
          managerId: seeded.employees.manager.id,
          zoneId: seeded.zones.sauna.id,
          minuteRate: -2.5,
        }),
        'INVALID_INPUT'
      );

      await expectOpError(
        updateTicketTypePricing({
          managerId: seeded.employees.cashier1.id,
          ticketTypeId: seeded.ticketTypes.standard1h.id,
          basePrice: 45,
        }),
        'UNAUTHORIZED_ROLE'
      );
    });
  });

  // ==========================================================================
  // End-to-End Customer Visit Lifecycle (PU11 -> PU03 -> PU07 -> PU12 -> PU08 -> PU01/02 -> PU04 -> PU05)
  // ==========================================================================
  describe('End-to-End Customer Visit Lifecycle', () => {
    test('executes full workflow from online purchase through gate passages to settlement and financial report', async () => {
      const t0 = new Date(BASE_NOW.getTime() + 10 * 60_000);
      const bandUid = seeded.bands.free[10]!;

      // 1. PU11: Buy VIP + Sauna 2h online (120.00, 120 min limit, 1.50/min overtime)
      const purchase = await purchaseTicketOnline({
        ticketTypeId: seeded.ticketTypes.vipSauna2h.id,
        purchasedAt: t0,
      });
      const ticketCode = purchase.tickets[0]!.ticketCode;

      // 2. PU03: Cashier assigns ticket to a free RFID band
      await assignTicketToRfidBand({
        cashierId: seeded.employees.cashier1.id,
        ticketCode,
        rfidUid: bandUid,
        assignedAt: new Date(t0.getTime() + 5 * 60_000),
      });

      // 3. PU07: Enter Pools -> Exit Pools -> Enter Sauna for 15 min -> Exit Sauna
      const tEnterPools = new Date(t0.getTime() + 10 * 60_000);
      expect(
        (
          await registerZoneEntry({
            rfidUid: bandUid,
            zoneId: seeded.zones.pools.id,
            occurredAt: tEnterPools,
          })
        ).accepted
      ).toBe(true);

      // 4. PU12: Check occupancy increased in Pools (2 -> 3)
      const occ = await getZoneOccupancy();
      expect(occ.find((z) => z.name === 'Recreational Pools')!.currentOccupancy).toBe(3);

      await registerZoneExit({
        rfidUid: bandUid,
        zoneId: seeded.zones.pools.id,
        occurredAt: new Date(tEnterPools.getTime() + 60 * 60_000),
      });

      expect(
        (
          await registerZoneEntry({
            rfidUid: bandUid,
            zoneId: seeded.zones.sauna.id,
            occurredAt: new Date(tEnterPools.getTime() + 65 * 60_000),
          })
        ).accepted
      ).toBe(true);

      await registerZoneExit({
        rfidUid: bandUid,
        zoneId: seeded.zones.sauna.id,
        occurredAt: new Date(tEnterPools.getTime() + 80 * 60_000), // 15 min in Sauna -> 18.00
      });

      // 5. PU01 + PU02: Settle 130 min after entry (10 min overtime * 1.50 = 15.00; Sauna = 18.00; total = 33.00)
      const tSettle = new Date(tEnterPools.getTime() + 130 * 60_000);
      const settlement = await settleCustomerVisit({
        cashierId: seeded.employees.cashier2.id,
        rfidUid: bandUid,
        settledAt: tSettle,
      });

      expect(settlement.overtimeMinutes).toBe(10);
      expect(settlement.overtimeSurcharge).toBe('15.00');
      expect(settlement.zoneSurcharge).toBe('18.00');
      expect(settlement.totalSurcharge).toBe('33.00');

      // 6. PU04: Release RFID band
      const released = await releaseRfidBand({
        cashierId: seeded.employees.cashier2.id,
        rfidUid: bandUid,
        closedAt: new Date(tSettle.getTime() + 60_000),
      });
      expect(released.band.status).toBe('FREE');
      expect(released.visit.status).toBe('CLOSED');

      // 7. PU05: Manager generates financial report solely for this visit window [t0, tSettle]
      const report = await generateFinancialReport({
        managerId: seeded.employees.manager.id,
        from: t0,
        to: tSettle,
      });

      expect(report.totalTicketsSold).toBe(1);
      expect(report.totalTicketRevenue).toBe('120.00');
      expect(report.overtimeSurchargeRevenue).toBe('15.00');
      expect(report.zoneSurchargeRevenue).toBe('18.00');
      expect(report.totalSurchargeRevenue).toBe('33.00');
      expect(report.grandTotalRevenue).toBe('153.00');
    });
  });
});
