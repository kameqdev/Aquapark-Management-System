import { sql } from 'drizzle-orm';
import { db, pool } from './index';
import { buildRfidUid } from './operations/rfid';
import {
  auditLogs,
  employees,
  passageEvents,
  rfidBands,
  tickets,
  ticketTypes,
  ticketTypeZones,
  visits,
  zones,
} from './schema';

export interface SeedResult {
  zones: {
    pools: typeof zones.$inferSelect;
    sauna: typeof zones.$inferSelect;
    slides: typeof zones.$inferSelect;
  };
  ticketTypes: {
    standard1h: typeof ticketTypes.$inferSelect;
    standard2h: typeof ticketTypes.$inferSelect;
    allDay: typeof ticketTypes.$inferSelect;
    vipSauna2h: typeof ticketTypes.$inferSelect;
  };
  employees: {
    manager: typeof employees.$inferSelect;
    cashier1: typeof employees.$inferSelect;
    cashier2: typeof employees.$inferSelect;
  };
  bands: {
    active: string[];
    free: string[];
    lost: string;
    damaged: string;
  };
  unusedOnlineTicketCodes: string[];
}

function minutesAgo(base: Date, minutes: number): Date {
  return new Date(base.getTime() - minutes * 60_000);
}

/**
 * Truncates all domain tables (resetting identity sequences) and seeds a consistent,
 * realistic aquapark dataset aligned with the project specification (600 total capacity,
 * 50 Sauna limit, 4 tariffs, hashed employee passwords, RFID pool, historical & active visits).
 */
export async function seedDatabase(referenceNow: Date = new Date()): Promise<SeedResult> {
  const [managerHash, cashier1Hash, cashier2Hash] = await Promise.all([
    Bun.password.hash('ManagerPass123!'),
    Bun.password.hash('CashierPass123!'),
    Bun.password.hash('CashierPass456!'),
  ]);

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`TRUNCATE TABLE audit_logs, passage_events, visits, rfid_bands, tickets, employees, ticket_type_zones, ticket_types, zones RESTART IDENTITY CASCADE`
    );

    // 1. Zones (3 independent zones, total capacity = 600, Sauna limit = 50)
    const insertedZones = await tx
      .insert(zones)
      .values([
        {
          name: 'Recreational Pools',
          maxCapacity: 450,
          currentOccupancy: 2,
          minuteRate: '0.00',
          isActive: true,
        },
        {
          name: 'Sauna Zone',
          maxCapacity: 50,
          currentOccupancy: 1,
          minuteRate: '1.20',
          isActive: true,
        },
        {
          name: 'Water Slides',
          maxCapacity: 100,
          currentOccupancy: 0,
          minuteRate: '0.50',
          isActive: true,
        },
      ])
      .returning();

    const pools = insertedZones[0]!;
    const sauna = insertedZones[1]!;
    const slides = insertedZones[2]!;

    // 2. Ticket tariffs (price list)
    const insertedTicketTypes = await tx
      .insert(ticketTypes)
      .values([
        {
          name: 'Standard 1h',
          basePrice: '35.00',
          timeLimitMinutes: 60,
          overtimeMinuteRate: '1.00',
          isActive: true,
        },
        {
          name: 'Standard 2h',
          basePrice: '55.00',
          timeLimitMinutes: 120,
          overtimeMinuteRate: '1.00',
          isActive: true,
        },
        {
          name: 'All-Day Pass',
          basePrice: '95.00',
          timeLimitMinutes: null,
          overtimeMinuteRate: '0.00',
          isActive: true,
        },
        {
          name: 'VIP + Sauna 2h',
          basePrice: '120.00',
          timeLimitMinutes: 120,
          overtimeMinuteRate: '1.50',
          isActive: true,
        },
      ])
      .returning();

    const standard1h = insertedTicketTypes[0]!;
    const standard2h = insertedTicketTypes[1]!;
    const allDay = insertedTicketTypes[2]!;
    const vipSauna2h = insertedTicketTypes[3]!;

    // 3. Tariff -> Zone permissions (M:N)
    await tx.insert(ticketTypeZones).values([
      { ticketTypeId: standard1h.id, zoneId: pools.id },
      { ticketTypeId: standard1h.id, zoneId: slides.id },
      { ticketTypeId: standard2h.id, zoneId: pools.id },
      { ticketTypeId: standard2h.id, zoneId: slides.id },
      { ticketTypeId: allDay.id, zoneId: pools.id },
      { ticketTypeId: allDay.id, zoneId: slides.id },
      { ticketTypeId: vipSauna2h.id, zoneId: pools.id },
      { ticketTypeId: vipSauna2h.id, zoneId: slides.id },
      { ticketTypeId: vipSauna2h.id, zoneId: sauna.id },
    ]);

    // 4. Employees (N04 hashed passwords, N07 roles)
    const insertedEmployees = await tx
      .insert(employees)
      .values([
        {
          firstName: 'Anna',
          lastName: 'Kowalska',
          email: 'manager@aquapark.local',
          passwordHash: managerHash,
          role: 'MANAGER',
          isActive: true,
        },
        {
          firstName: 'Piotr',
          lastName: 'Nowak',
          email: 'cashier1@aquapark.local',
          passwordHash: cashier1Hash,
          role: 'CASHIER',
          isActive: true,
        },
        {
          firstName: 'Katarzyna',
          lastName: 'Wiśniewska',
          email: 'cashier2@aquapark.local',
          passwordHash: cashier2Hash,
          role: 'CASHIER',
          isActive: true,
        },
      ])
      .returning();

    const manager = insertedEmployees[0]!;
    const cashier1 = insertedEmployees[1]!;
    const cashier2 = insertedEmployees[2]!;

    // 5. RFID bands pool (20 bands with valid LRC checksums)
    const allBandUids = Array.from({ length: 20 }, (_, i) =>
      buildRfidUid(`RFID-${String(i + 1).padStart(4, '0')}`)
    );

    const activeBandUids = allBandUids.slice(0, 3);
    const freeBandUids = allBandUids.slice(3, 18);
    const lostBandUid = allBandUids[18]!;
    const damagedBandUid = allBandUids[19]!;

    await tx.insert(rfidBands).values([
      ...activeBandUids.map((rfidUid) => ({ rfidUid, status: 'ACTIVE' as const })),
      ...freeBandUids.map((rfidUid) => ({ rfidUid, status: 'FREE' as const })),
      { rfidUid: lostBandUid, status: 'LOST' as const },
      { rfidUid: damagedBandUid, status: 'DAMAGED' as const },
    ]);

    // 6. Tickets (3 historical closed, 3 active in-facility, 2 unused online)
    await tx.insert(tickets).values([
      // Historical visits (completed earlier today)
      {
        ticketCode: 'AQP-HIST-0001',
        ticketTypeId: standard1h.id,
        purchaseChannel: 'CASH_DESK',
        basePrice: standard1h.basePrice,
        overtimeMinuteRate: standard1h.overtimeMinuteRate,
        timeLimitMinutes: standard1h.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 300),
      },
      {
        ticketCode: 'AQP-HIST-0002',
        ticketTypeId: standard1h.id,
        purchaseChannel: 'ONLINE',
        basePrice: standard1h.basePrice,
        overtimeMinuteRate: standard1h.overtimeMinuteRate,
        timeLimitMinutes: standard1h.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 260),
      },
      {
        ticketCode: 'AQP-HIST-0003',
        ticketTypeId: vipSauna2h.id,
        purchaseChannel: 'ONLINE',
        basePrice: vipSauna2h.basePrice,
        overtimeMinuteRate: vipSauna2h.overtimeMinuteRate,
        timeLimitMinutes: vipSauna2h.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 240),
      },
      // Active visits (currently inside aquapark)
      {
        ticketCode: 'AQP-ACTV-0001',
        ticketTypeId: standard2h.id,
        purchaseChannel: 'CASH_DESK',
        basePrice: standard2h.basePrice,
        overtimeMinuteRate: standard2h.overtimeMinuteRate,
        timeLimitMinutes: standard2h.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 45),
      },
      {
        ticketCode: 'AQP-ACTV-0002',
        ticketTypeId: standard1h.id,
        purchaseChannel: 'CASH_DESK',
        basePrice: standard1h.basePrice,
        overtimeMinuteRate: standard1h.overtimeMinuteRate,
        timeLimitMinutes: standard1h.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 80),
      },
      {
        ticketCode: 'AQP-ACTV-0003',
        ticketTypeId: vipSauna2h.id,
        purchaseChannel: 'ONLINE',
        basePrice: vipSauna2h.basePrice,
        overtimeMinuteRate: vipSauna2h.overtimeMinuteRate,
        timeLimitMinutes: vipSauna2h.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 65),
      },
      // Unused paid online tickets (ready for PU03 band assignment)
      {
        ticketCode: 'AQP-OPEN-0001',
        ticketTypeId: standard2h.id,
        purchaseChannel: 'ONLINE',
        basePrice: standard2h.basePrice,
        overtimeMinuteRate: standard2h.overtimeMinuteRate,
        timeLimitMinutes: standard2h.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 15),
      },
      {
        ticketCode: 'AQP-OPEN-0002',
        ticketTypeId: allDay.id,
        purchaseChannel: 'ONLINE',
        basePrice: allDay.basePrice,
        overtimeMinuteRate: allDay.overtimeMinuteRate,
        timeLimitMinutes: allDay.timeLimitMinutes,
        isPaid: true,
        purchasedAt: minutesAgo(referenceNow, 10),
      },
    ]);

    // 7. Visits (3 closed historical + 3 active)
    const insertedVisits = await tx
      .insert(visits)
      .values([
        // Closed #1: Standard 1h, stayed 50 min (within limit)
        {
          ticketCode: 'AQP-HIST-0001',
          rfidUid: freeBandUids[0]!,
          status: 'CLOSED',
          assignedAt: minutesAgo(referenceNow, 298),
          enteredAt: minutesAgo(referenceNow, 295),
          settledAt: minutesAgo(referenceNow, 245),
          closedAt: minutesAgo(referenceNow, 244),
          overtimeMinutes: 0,
          overtimeSurcharge: '0.00',
          zoneSurcharge: '0.00',
          assignedByEmployeeId: cashier1.id,
          settledByEmployeeId: cashier1.id,
        },
        // Closed #2: Standard 1h, stayed 75 min (15 min overtime -> 15.00)
        {
          ticketCode: 'AQP-HIST-0002',
          rfidUid: freeBandUids[1]!,
          status: 'CLOSED',
          assignedAt: minutesAgo(referenceNow, 250),
          enteredAt: minutesAgo(referenceNow, 245),
          settledAt: minutesAgo(referenceNow, 170),
          closedAt: minutesAgo(referenceNow, 169),
          overtimeMinutes: 15,
          overtimeSurcharge: '15.00',
          zoneSurcharge: '0.00',
          assignedByEmployeeId: cashier1.id,
          settledByEmployeeId: cashier2.id,
        },
        // Closed #3: VIP + Sauna 2h, stayed 130 min (10 min overtime -> 15.00) + 25 min Sauna (30.00)
        {
          ticketCode: 'AQP-HIST-0003',
          rfidUid: freeBandUids[2]!,
          status: 'CLOSED',
          assignedAt: minutesAgo(referenceNow, 230),
          enteredAt: minutesAgo(referenceNow, 225),
          settledAt: minutesAgo(referenceNow, 95),
          closedAt: minutesAgo(referenceNow, 94),
          overtimeMinutes: 10,
          overtimeSurcharge: '15.00',
          zoneSurcharge: '30.00',
          assignedByEmployeeId: cashier2.id,
          settledByEmployeeId: cashier2.id,
        },
        // Active #4: Standard 2h, currently inside Recreational Pools
        {
          ticketCode: 'AQP-ACTV-0001',
          rfidUid: activeBandUids[0]!,
          status: 'ACTIVE',
          assignedAt: minutesAgo(referenceNow, 44),
          enteredAt: minutesAgo(referenceNow, 40),
          assignedByEmployeeId: cashier1.id,
        },
        // Active #5: Standard 1h, currently inside Recreational Pools (overtime in progress)
        {
          ticketCode: 'AQP-ACTV-0002',
          rfidUid: activeBandUids[1]!,
          status: 'ACTIVE',
          assignedAt: minutesAgo(referenceNow, 78),
          enteredAt: minutesAgo(referenceNow, 75),
          assignedByEmployeeId: cashier2.id,
        },
        // Active #6: VIP + Sauna 2h, currently inside Sauna Zone
        {
          ticketCode: 'AQP-ACTV-0003',
          rfidUid: activeBandUids[2]!,
          status: 'ACTIVE',
          assignedAt: minutesAgo(referenceNow, 55),
          enteredAt: minutesAgo(referenceNow, 50),
          assignedByEmployeeId: cashier1.id,
        },
      ])
      .returning();

    const visitHist1 = insertedVisits[0]!;
    const visitHist2 = insertedVisits[1]!;
    const visitHist3 = insertedVisits[2]!;
    const visitActv4 = insertedVisits[3]!;
    const visitActv5 = insertedVisits[4]!;
    const visitActv6 = insertedVisits[5]!;

    // 8. Passage events (consistent with zone occupancies: Pools=2, Sauna=1, Slides=0)
    await tx.insert(passageEvents).values([
      // Historical visit #1
      {
        visitId: visitHist1.id,
        rfidUid: freeBandUids[0]!,
        zoneId: pools.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 295),
      },
      {
        visitId: visitHist1.id,
        rfidUid: freeBandUids[0]!,
        zoneId: pools.id,
        eventType: 'EXIT',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 246),
      },
      // Historical visit #2
      {
        visitId: visitHist2.id,
        rfidUid: freeBandUids[1]!,
        zoneId: pools.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 245),
      },
      {
        visitId: visitHist2.id,
        rfidUid: freeBandUids[1]!,
        zoneId: pools.id,
        eventType: 'EXIT',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 171),
      },
      // Historical visit #3 (Pools + 25 min in Sauna)
      {
        visitId: visitHist3.id,
        rfidUid: freeBandUids[2]!,
        zoneId: pools.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 225),
      },
      {
        visitId: visitHist3.id,
        rfidUid: freeBandUids[2]!,
        zoneId: pools.id,
        eventType: 'EXIT',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 180),
      },
      {
        visitId: visitHist3.id,
        rfidUid: freeBandUids[2]!,
        zoneId: sauna.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 175),
      },
      {
        visitId: visitHist3.id,
        rfidUid: freeBandUids[2]!,
        zoneId: sauna.id,
        eventType: 'EXIT',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 150),
      },
      // Active visit #4 (inside Pools, plus 1 denied attempt to enter Sauna)
      {
        visitId: visitActv4.id,
        rfidUid: activeBandUids[0]!,
        zoneId: pools.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 40),
      },
      {
        visitId: visitActv4.id,
        rfidUid: activeBandUids[0]!,
        zoneId: sauna.id,
        eventType: 'ENTRY',
        isAccepted: false,
        denialReason: 'Ticket does not grant access to this zone',
        occurredAt: minutesAgo(referenceNow, 25),
      },
      // Active visit #5 (inside Pools)
      {
        visitId: visitActv5.id,
        rfidUid: activeBandUids[1]!,
        zoneId: pools.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 75),
      },
      // Active visit #6 (moved from Pools to Sauna)
      {
        visitId: visitActv6.id,
        rfidUid: activeBandUids[2]!,
        zoneId: pools.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 50),
      },
      {
        visitId: visitActv6.id,
        rfidUid: activeBandUids[2]!,
        zoneId: pools.id,
        eventType: 'EXIT',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 22),
      },
      {
        visitId: visitActv6.id,
        rfidUid: activeBandUids[2]!,
        zoneId: sauna.id,
        eventType: 'ENTRY',
        isAccepted: true,
        denialReason: null,
        occurredAt: minutesAgo(referenceNow, 20),
      },
    ]);

    // 9. Audit logs reflecting seeded business events
    await tx.insert(auditLogs).values([
      {
        eventType: 'TICKET_SOLD_ONLINE',
        employeeId: null,
        entityType: 'ticket',
        entityId: 'AQP-HIST-0002',
        details: { ticketTypeName: standard1h.name, totalAmount: standard1h.basePrice },
        createdAt: minutesAgo(referenceNow, 260),
      },
      {
        eventType: 'TICKET_SOLD_ONLINE',
        employeeId: null,
        entityType: 'ticket',
        entityId: 'AQP-HIST-0003',
        details: { ticketTypeName: vipSauna2h.name, totalAmount: vipSauna2h.basePrice },
        createdAt: minutesAgo(referenceNow, 240),
      },
      {
        eventType: 'VISIT_SETTLED',
        employeeId: cashier2.id,
        entityType: 'visit',
        entityId: String(visitHist3.id),
        details: {
          overtimeMinutes: 10,
          overtimeSurcharge: '15.00',
          zoneSurcharge: '30.00',
        },
        createdAt: minutesAgo(referenceNow, 95),
      },
      {
        eventType: 'BAND_RELEASED',
        employeeId: cashier2.id,
        entityType: 'rfid_band',
        entityId: freeBandUids[2]!,
        details: { visitId: visitHist3.id },
        createdAt: minutesAgo(referenceNow, 94),
      },
      {
        eventType: 'BAND_ASSIGNED',
        employeeId: cashier1.id,
        entityType: 'visit',
        entityId: String(visitActv4.id),
        details: { ticketCode: 'AQP-ACTV-0001', rfidUid: activeBandUids[0]! },
        createdAt: minutesAgo(referenceNow, 44),
      },
    ]);

    return {
      zones: { pools, sauna, slides },
      ticketTypes: { standard1h, standard2h, allDay, vipSauna2h },
      employees: { manager, cashier1, cashier2 },
      bands: {
        active: activeBandUids,
        free: freeBandUids,
        lost: lostBandUid,
        damaged: damagedBandUid,
      },
      unusedOnlineTicketCodes: ['AQP-OPEN-0001', 'AQP-OPEN-0002'],
    };
  });
}

if (import.meta.main) {
  seedDatabase()
    .then((result) => {
      console.log('Database seeded successfully:');
      console.table([
        { entity: 'zones', count: 3 },
        { entity: 'ticket_types', count: 4 },
        { entity: 'employees', count: 3 },
        { entity: 'rfid_bands', count: 20 },
        { entity: 'tickets', count: 8 },
        { entity: 'visits', count: 6 },
        { entity: 'passage_events', count: 14 },
        { entity: 'audit_logs', count: 5 },
      ]);
      console.log('Unused online tickets ready for PU03:', result.unusedOnlineTicketCodes);
      console.log('Sample free RFID band:', result.bands.free[0]);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    })
    .finally(() => pool.end());
}
