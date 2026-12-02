import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../index';
import { buildRfidUid } from '../operations/rfid';
import {
  employees,
  passageEvents,
  rfidBands,
  tickets,
  ticketTypes,
  vActiveVisits,
  visits,
  vZoneOccupancy,
  zones,
} from '../schema';
import { type SeedResult } from '../seed';
import { expectPgError, resetAndSeed } from './test-helpers';

describe('Database CRUD & Integrity Constraints', () => {
  let seeded: SeedResult;

  beforeEach(async () => {
    seeded = await resetAndSeed();
  });

  afterAll(async () => {
    await resetAndSeed();
  });

  describe('Zones CRUD & v_zone_occupancy view', () => {
    test('creates, reads, updates, and deletes a standalone zone', async () => {
      // CREATE
      const [created] = await db
        .insert(zones)
        .values({
          name: 'Outdoor Thermal Pool',
          maxCapacity: 80,
          minuteRate: '0.75',
          isActive: false,
        })
        .returning();

      expect(created).toBeDefined();
      expect(created!.currentOccupancy).toBe(0);
      expect(created!.minuteRate).toBe('0.75');
      expect(created!.isActive).toBe(false);

      // READ (active paid zones)
      const paidActiveZones = await db
        .select()
        .from(zones)
        .where(and(eq(zones.isActive, true), gt(zones.minuteRate, '0.00')));

      expect(paidActiveZones.map((z) => z.name).sort()).toEqual([
        'Sauna Zone',
        'Water Slides',
      ]);

      // UPDATE
      const [updated] = await db
        .update(zones)
        .set({ maxCapacity: 90, currentOccupancy: 10 })
        .where(eq(zones.id, created!.id))
        .returning();

      expect(updated!.maxCapacity).toBe(90);
      expect(updated!.currentOccupancy).toBe(10);

      // DELETE
      const [deleted] = await db
        .delete(zones)
        .where(eq(zones.id, created!.id))
        .returning();

      expect(deleted!.id).toBe(created!.id);

      const remaining = await db
        .select()
        .from(zones)
        .where(eq(zones.id, created!.id));
      expect(remaining).toHaveLength(0);
    });

    test('computes real-time occupancy and FULL (LOCKED) status in v_zone_occupancy', async () => {
      // Fill Sauna Zone to exact capacity (50/50)
      await db
        .update(zones)
        .set({ currentOccupancy: 50 })
        .where(eq(zones.id, seeded.zones.sauna.id));

      const fullRows = await db
        .select()
        .from(vZoneOccupancy)
        .where(eq(vZoneOccupancy.id, seeded.zones.sauna.id));

      expect(fullRows).toHaveLength(1);
      expect(fullRows[0]!.availableSpots).toBe(0);
      expect(fullRows[0]!.occupancyPercentage).toBe('100.0');
      expect(fullRows[0]!.gateStatus).toBe('FULL (LOCKED)');

      // Reduce occupancy to 25/50
      await db
        .update(zones)
        .set({ currentOccupancy: 25 })
        .where(eq(zones.id, seeded.zones.sauna.id));

      const availableRows = await db
        .select()
        .from(vZoneOccupancy)
        .where(eq(vZoneOccupancy.id, seeded.zones.sauna.id));

      expect(availableRows[0]!.availableSpots).toBe(25);
      expect(availableRows[0]!.occupancyPercentage).toBe('50.0');
      expect(availableRows[0]!.gateStatus).toBe('AVAILABLE');
    });

    test('enforces zones CHECK constraints (capacity, occupancy bounds, minute_rate)', async () => {
      // Exceed max_capacity
      await expectPgError(
        db
          .update(zones)
          .set({ currentOccupancy: sql`${zones.maxCapacity} + 1` })
          .where(eq(zones.id, seeded.zones.sauna.id)),
        '23514',
        'chk_occupancy_bounds'
      );

      // Negative occupancy
      await expectPgError(
        db
          .update(zones)
          .set({ currentOccupancy: -1 })
          .where(eq(zones.id, seeded.zones.pools.id)),
        '23514',
        'chk_occupancy_bounds'
      );

      // Non-positive max_capacity
      await expectPgError(
        db.insert(zones).values({
          name: 'Invalid Capacity Zone',
          maxCapacity: 0,
        }),
        '23514',
        'chk_max_capacity_positive'
      );

      // Negative minute_rate
      await expectPgError(
        db.insert(zones).values({
          name: 'Negative Rate Zone',
          maxCapacity: 10,
          minuteRate: '-0.50',
        }),
        '23514',
        'chk_minute_rate_non_negative'
      );
    });

    test('prevents deleting a zone referenced by ticket_type_zones (ON DELETE RESTRICT)', async () => {
      await expectPgError(
        db.delete(zones).where(eq(zones.id, seeded.zones.sauna.id)),
        '23001'
      );
    });
  });

  describe('Anonymous Tickets, Natural PKs & Drizzle Relations', () => {
    test('stores anonymous online and cash-desk tickets with price snapshots and natural PK', async () => {
      const [ticket] = await db
        .insert(tickets)
        .values({
          ticketCode: 'AQP-ANON-TEST-01',
          ticketTypeId: seeded.ticketTypes.standard1h.id,
          purchaseChannel: 'ONLINE',
          basePrice: '35.00',
          overtimeMinuteRate: '1.00',
          timeLimitMinutes: 60,
          isPaid: true,
        })
        .returning();

      expect(ticket).toBeDefined();
      expect(ticket!.ticketCode).toBe('AQP-ANON-TEST-01');
      expect(ticket!.purchaseChannel).toBe('ONLINE');
      expect(ticket!.basePrice).toBe('35.00');

      // Duplicate ticket_code natural PK rejected
      await expectPgError(
        db.insert(tickets).values({
          ticketCode: 'AQP-ANON-TEST-01',
          ticketTypeId: seeded.ticketTypes.standard1h.id,
          purchaseChannel: 'CASH_DESK',
          basePrice: '35.00',
          overtimeMinuteRate: '1.00',
          timeLimitMinutes: 60,
          isPaid: true,
        }),
        '23505'
      );

      // Non-positive ticket base_price rejected
      await expectPgError(
        db.insert(tickets).values({
          ticketCode: 'AQP-INVALID-PRICE-01',
          ticketTypeId: seeded.ticketTypes.standard1h.id,
          purchaseChannel: 'ONLINE',
          basePrice: '0.00',
          overtimeMinuteRate: '1.00',
          timeLimitMinutes: 60,
          isPaid: true,
        }),
        '23514',
        'chk_ticket_base_price_positive'
      );

      await db.delete(tickets).where(eq(tickets.ticketCode, 'AQP-ANON-TEST-01'));
    });

    test('supports CRUD using natural primary keys on rfid_bands and tickets', async () => {
      const uid = buildRfidUid('RFID-9999');
      const [band] = await db
        .insert(rfidBands)
        .values({ rfidUid: uid, status: 'FREE' })
        .returning();

      expect(band!.rfidUid).toBe(uid);

      // Duplicate natural PK rejected
      await expectPgError(
        db.insert(rfidBands).values({ rfidUid: uid, status: 'FREE' }),
        '23505'
      );

      await db
        .update(rfidBands)
        .set({ status: 'DAMAGED' })
        .where(eq(rfidBands.rfidUid, uid));

      const [updatedBand] = await db
        .select()
        .from(rfidBands)
        .where(eq(rfidBands.rfidUid, uid));
      expect(updatedBand!.status).toBe('DAMAGED');

      await db.delete(rfidBands).where(eq(rfidBands.rfidUid, uid));
    });

    test('loads relational graphs via Drizzle 1.0 db.query and v_active_visits', async () => {
      const tariffs = await db.query.ticketTypes.findMany({
        with: { zones: true },
      });

      const vip = tariffs.find((t) => t.name === 'VIP + Sauna 2h');
      expect(vip).toBeDefined();
      expect(vip!.zones.map((z) => z.name).sort()).toEqual([
        'Recreational Pools',
        'Sauna Zone',
        'Water Slides',
      ]);

      const activeVisits = await db.select().from(vActiveVisits);
      expect(activeVisits).toHaveLength(3);
    });
  });

  describe('Tariffs, Employees, Visits & Passage Events Constraints', () => {
    test('enforces ticket_types and employees constraints', async () => {
      await expectPgError(
        db.insert(ticketTypes).values({
          name: 'Zero Price Ticket',
          basePrice: '0.00',
          overtimeMinuteRate: '1.00',
        }),
        '23514',
        'chk_ticket_type_base_price_positive'
      );

      await expectPgError(
        db.insert(ticketTypes).values({
          name: 'Invalid Limit Ticket',
          basePrice: '20.00',
          timeLimitMinutes: 0,
        }),
        '23514',
        'chk_ticket_type_time_limit_positive'
      );

      await expectPgError(
        db.insert(employees).values({
          firstName: 'Duplicate',
          lastName: 'Manager',
          email: seeded.employees.manager.email,
          passwordHash: 'hash',
          role: 'MANAGER',
        }),
        '23505'
      );
    });

    test('enforces partial unique index uq_visits_active_band and visit lifecycle checks', async () => {
      const activeBandUid = seeded.bands.active[0]!;
      const unusedTicketCode = seeded.unusedOnlineTicketCodes[0]!;

      // Attempting a second non-closed visit on an already active RFID band fails
      await expectPgError(
        db.insert(visits).values({
          ticketCode: unusedTicketCode,
          rfidUid: activeBandUid,
          status: 'ACTIVE',
        }),
        '23505',
        'uq_visits_active_band'
      );

      // Duplicate ticket_code in visits fails (1 ticket = at most 1 visit)
      await expectPgError(
        db.insert(visits).values({
          ticketCode: 'AQP-HIST-0001',
          rfidUid: seeded.bands.free[5]!,
          status: 'ACTIVE',
        }),
        '23505'
      );

      // SETTLED status without settled_at violates chk_visit_settled_timestamp
      await expectPgError(
        db.insert(visits).values({
          ticketCode: unusedTicketCode,
          rfidUid: seeded.bands.free[5]!,
          status: 'SETTLED',
          settledAt: null,
        }),
        '23514',
        'chk_visit_settled_timestamp'
      );

      // CLOSED status with closed_at < settled_at violates chk_visit_chronology
      const now = new Date();
      await expectPgError(
        db.insert(visits).values({
          ticketCode: unusedTicketCode,
          rfidUid: seeded.bands.free[5]!,
          status: 'CLOSED',
          assignedAt: new Date(now.getTime() - 60_000),
          settledAt: now,
          closedAt: new Date(now.getTime() - 30_000),
        }),
        '23514',
        'chk_visit_chronology'
      );
    });

    test('enforces chk_passage_denial_reason pairing on passage_events', async () => {
      // Denied event without denial_reason -> rejected
      await expectPgError(
        db.insert(passageEvents).values({
          visitId: null,
          rfidUid: seeded.bands.free[0]!,
          zoneId: seeded.zones.pools.id,
          eventType: 'ENTRY',
          isAccepted: false,
          denialReason: null,
        }),
        '23514',
        'chk_passage_denial_reason'
      );

      // Accepted event with denial_reason -> rejected
      await expectPgError(
        db.insert(passageEvents).values({
          visitId: null,
          rfidUid: seeded.bands.free[0]!,
          zoneId: seeded.zones.pools.id,
          eventType: 'ENTRY',
          isAccepted: true,
          denialReason: 'Should not be present on accepted entry',
        }),
        '23514',
        'chk_passage_denial_reason'
      );
    });
  });
});
