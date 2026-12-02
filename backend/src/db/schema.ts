import { eq, ne, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';

// ============================================================================
// PostgreSQL ENUM types
// ============================================================================

export const employeeRoleEnum = pgEnum('employee_role', ['CASHIER', 'MANAGER']);

export const purchaseChannelEnum = pgEnum('purchase_channel', [
  'ONLINE',
  'CASH_DESK',
]);

export const rfidBandStatusEnum = pgEnum('rfid_band_status', [
  'FREE',
  'ACTIVE',
  'LOST',
  'DAMAGED',
]);

export const visitStatusEnum = pgEnum('visit_status', [
  'ACTIVE',
  'SETTLED',
  'CLOSED',
]);

export const passageEventTypeEnum = pgEnum('passage_event_type', [
  'ENTRY',
  'EXIT',
]);

export const auditEventTypeEnum = pgEnum('audit_event_type', [
  'TICKET_SOLD_ONLINE',
  'BAND_ASSIGNED',
  'VISIT_SETTLED',
  'BAND_RELEASED',
  'FINANCIAL_REPORT_GENERATED',
  'PRICING_UPDATED',
]);

// ============================================================================
// Tables (3NF Physical Data Model)
// ============================================================================

export const zones = pgTable(
  'zones',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: varchar('name', { length: 100 }).notNull().unique(),
    maxCapacity: integer('max_capacity').notNull(),
    currentOccupancy: integer('current_occupancy').notNull().default(0),
    minuteRate: numeric('minute_rate', { precision: 6, scale: 2 })
      .notNull()
      .default('0.00'),
    isActive: boolean('is_active').notNull().default(true),
  },
  (table) => [
    check('chk_max_capacity_positive', sql`${table.maxCapacity} > 0`),
    check('chk_minute_rate_non_negative', sql`${table.minuteRate} >= 0`),
    check(
      'chk_occupancy_bounds',
      sql`${table.currentOccupancy} >= 0 AND ${table.currentOccupancy} <= ${table.maxCapacity}`
    ),
  ]
);

export const ticketTypes = pgTable(
  'ticket_types',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: varchar('name', { length: 100 }).notNull().unique(),
    basePrice: numeric('base_price', { precision: 8, scale: 2 }).notNull(),
    timeLimitMinutes: integer('time_limit_minutes'),
    overtimeMinuteRate: numeric('overtime_minute_rate', {
      precision: 6,
      scale: 2,
    })
      .notNull()
      .default('0.00'),
    isActive: boolean('is_active').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('chk_ticket_type_base_price_positive', sql`${table.basePrice} > 0`),
    check(
      'chk_ticket_type_time_limit_positive',
      sql`${table.timeLimitMinutes} IS NULL OR ${table.timeLimitMinutes} > 0`
    ),
    check(
      'chk_ticket_type_overtime_rate_non_negative',
      sql`${table.overtimeMinuteRate} >= 0`
    ),
  ]
);

export const ticketTypeZones = pgTable(
  'ticket_type_zones',
  {
    ticketTypeId: integer('ticket_type_id')
      .notNull()
      .references(() => ticketTypes.id, { onDelete: 'cascade' }),
    zoneId: integer('zone_id')
      .notNull()
      .references(() => zones.id, { onDelete: 'restrict' }),
  },
  (table) => [
    primaryKey({
      name: 'pk_ticket_type_zones',
      columns: [table.ticketTypeId, table.zoneId],
    }),
    index('idx_ticket_type_zones_zone_id').on(table.zoneId),
  ]
);

export const employees = pgTable('employees', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  firstName: varchar('first_name', { length: 80 }).notNull(),
  lastName: varchar('last_name', { length: 80 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  role: employeeRoleEnum('role').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const tickets = pgTable(
  'tickets',
  {
    ticketCode: varchar('ticket_code', { length: 64 }).primaryKey(),
    ticketTypeId: integer('ticket_type_id')
      .notNull()
      .references(() => ticketTypes.id, { onDelete: 'restrict' }),
    purchaseChannel: purchaseChannelEnum('purchase_channel').notNull(),
    basePrice: numeric('base_price', { precision: 8, scale: 2 }).notNull(),
    overtimeMinuteRate: numeric('overtime_minute_rate', {
      precision: 6,
      scale: 2,
    }).notNull(),
    timeLimitMinutes: integer('time_limit_minutes'),
    isPaid: boolean('is_paid').notNull().default(false),
    purchasedAt: timestamp('purchased_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('chk_ticket_base_price_positive', sql`${table.basePrice} > 0`),
    check(
      'chk_ticket_overtime_rate_non_negative',
      sql`${table.overtimeMinuteRate} >= 0`
    ),
    check(
      'chk_ticket_time_limit_positive',
      sql`${table.timeLimitMinutes} IS NULL OR ${table.timeLimitMinutes} > 0`
    ),
    index('idx_tickets_purchased_at').on(table.purchasedAt),
    index('idx_tickets_ticket_type_id').on(table.ticketTypeId),
  ]
);

export const rfidBands = pgTable('rfid_bands', {
  rfidUid: varchar('rfid_uid', { length: 64 }).primaryKey(),
  status: rfidBandStatusEnum('status').notNull().default('FREE'),
});

export const visits = pgTable(
  'visits',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    ticketCode: varchar('ticket_code', { length: 64 })
      .notNull()
      .unique()
      .references(() => tickets.ticketCode, { onDelete: 'restrict' }),
    rfidUid: varchar('rfid_uid', { length: 64 })
      .notNull()
      .references(() => rfidBands.rfidUid, { onDelete: 'restrict' }),
    status: visitStatusEnum('status').notNull().default('ACTIVE'),
    assignedAt: timestamp('assigned_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    enteredAt: timestamp('entered_at', { withTimezone: true }),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    overtimeMinutes: integer('overtime_minutes').notNull().default(0),
    overtimeSurcharge: numeric('overtime_surcharge', {
      precision: 8,
      scale: 2,
    })
      .notNull()
      .default('0.00'),
    zoneSurcharge: numeric('zone_surcharge', { precision: 8, scale: 2 })
      .notNull()
      .default('0.00'),
    assignedByEmployeeId: integer('assigned_by_employee_id').references(
      () => employees.id,
      { onDelete: 'set null' }
    ),
    settledByEmployeeId: integer('settled_by_employee_id').references(
      () => employees.id,
      { onDelete: 'set null' }
    ),
  },
  (table) => [
    check(
      'chk_visit_overtime_minutes_non_negative',
      sql`${table.overtimeMinutes} >= 0`
    ),
    check(
      'chk_visit_overtime_surcharge_non_negative',
      sql`${table.overtimeSurcharge} >= 0`
    ),
    check(
      'chk_visit_zone_surcharge_non_negative',
      sql`${table.zoneSurcharge} >= 0`
    ),
    check(
      'chk_visit_settled_timestamp',
      sql`${table.status} = 'ACTIVE' OR ${table.settledAt} IS NOT NULL`
    ),
    check(
      'chk_visit_closed_timestamp',
      sql`${table.status} <> 'CLOSED' OR ${table.closedAt} IS NOT NULL`
    ),
    check(
      'chk_visit_chronology',
      sql`(${table.settledAt} IS NULL OR ${table.settledAt} >= ${table.assignedAt}) AND (${table.closedAt} IS NULL OR (${table.settledAt} IS NOT NULL AND ${table.closedAt} >= ${table.settledAt}))`
    ),
    uniqueIndex('uq_visits_active_band')
      .on(table.rfidUid)
      .where(sql`${table.status} <> 'CLOSED'`),
    index('idx_visits_status').on(table.status),
    index('idx_visits_settled_at').on(table.settledAt),
  ]
);

export const passageEvents = pgTable(
  'passage_events',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    visitId: integer('visit_id').references(() => visits.id, {
      onDelete: 'set null',
    }),
    rfidUid: varchar('rfid_uid', { length: 64 })
      .notNull()
      .references(() => rfidBands.rfidUid, { onDelete: 'restrict' }),
    zoneId: integer('zone_id')
      .notNull()
      .references(() => zones.id, { onDelete: 'restrict' }),
    eventType: passageEventTypeEnum('event_type').notNull(),
    isAccepted: boolean('is_accepted').notNull(),
    denialReason: varchar('denial_reason', { length: 255 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'chk_passage_denial_reason',
      sql`(${table.isAccepted} = true AND ${table.denialReason} IS NULL) OR (${table.isAccepted} = false AND ${table.denialReason} IS NOT NULL)`
    ),
    index('idx_passage_events_visit_occurred').on(
      table.visitId,
      table.occurredAt
    ),
    index('idx_passage_events_zone_occurred').on(
      table.zoneId,
      table.occurredAt
    ),
    index('idx_passage_events_band_occurred').on(
      table.rfidUid,
      table.occurredAt
    ),
  ]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    eventType: auditEventTypeEnum('event_type').notNull(),
    employeeId: integer('employee_id').references(() => employees.id, {
      onDelete: 'set null',
    }),
    entityType: varchar('entity_type', { length: 50 }).notNull(),
    entityId: varchar('entity_id', { length: 64 }),
    details: jsonb('details').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('idx_audit_logs_event_created').on(table.eventType, table.createdAt),
    index('idx_audit_logs_employee_id').on(table.employeeId),
  ]
);

// ============================================================================
// Views
// ============================================================================

export const vZoneOccupancy = pgView('v_zone_occupancy').as((qb) =>
  qb
    .select({
      id: zones.id,
      name: zones.name,
      currentOccupancy: zones.currentOccupancy,
      maxCapacity: zones.maxCapacity,
      availableSpots:
        sql<number>`(${zones.maxCapacity} - ${zones.currentOccupancy})`.as(
          'available_spots'
        ),
      occupancyPercentage:
        sql<string>`ROUND((${zones.currentOccupancy}::NUMERIC / ${zones.maxCapacity}) * 100, 1)`.as(
          'occupancy_percentage'
        ),
      gateStatus:
        sql<string>`CASE WHEN ${zones.currentOccupancy} >= ${zones.maxCapacity} THEN 'FULL (LOCKED)' ELSE 'AVAILABLE' END`.as(
          'gate_status'
        ),
    })
    .from(zones)
    .where(eq(zones.isActive, true))
);

export const vActiveVisits = pgView('v_active_visits').as((qb) =>
  qb
    .select({
      visitId: sql<number>`${visits.id}`.as('visit_id'),
      rfidUid: visits.rfidUid,
      ticketCode: visits.ticketCode,
      ticketTypeName: sql<string>`${ticketTypes.name}`.as('ticket_type_name'),
      visitStatus: sql<VisitStatus>`${visits.status}`.as('visit_status'),
      assignedAt: visits.assignedAt,
      enteredAt: visits.enteredAt,
      timeLimitMinutes: tickets.timeLimitMinutes,
      overtimeMinuteRate: tickets.overtimeMinuteRate,
      overtimeMinutes: visits.overtimeMinutes,
      overtimeSurcharge: visits.overtimeSurcharge,
      zoneSurcharge: visits.zoneSurcharge,
    })
    .from(visits)
    .innerJoin(tickets, eq(visits.ticketCode, tickets.ticketCode))
    .innerJoin(ticketTypes, eq(tickets.ticketTypeId, ticketTypes.id))
    .where(ne(visits.status, 'CLOSED'))
);

// ============================================================================
// Inferred TypeScript Types
// ============================================================================

export type EmployeeRole = (typeof employeeRoleEnum.enumValues)[number];
export type PurchaseChannel = (typeof purchaseChannelEnum.enumValues)[number];
export type RfidBandStatus = (typeof rfidBandStatusEnum.enumValues)[number];
export type VisitStatus = (typeof visitStatusEnum.enumValues)[number];
export type PassageEventType = (typeof passageEventTypeEnum.enumValues)[number];
export type AuditEventType = (typeof auditEventTypeEnum.enumValues)[number];

export type Zone = typeof zones.$inferSelect;
export type NewZone = typeof zones.$inferInsert;
export type TicketType = typeof ticketTypes.$inferSelect;
export type NewTicketType = typeof ticketTypes.$inferInsert;
export type Employee = typeof employees.$inferSelect;
export type NewEmployee = typeof employees.$inferInsert;
export type Ticket = typeof tickets.$inferSelect;
export type NewTicket = typeof tickets.$inferInsert;
export type RfidBand = typeof rfidBands.$inferSelect;
export type NewRfidBand = typeof rfidBands.$inferInsert;
export type Visit = typeof visits.$inferSelect;
export type NewVisit = typeof visits.$inferInsert;
export type PassageEvent = typeof passageEvents.$inferSelect;
export type NewPassageEvent = typeof passageEvents.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;
