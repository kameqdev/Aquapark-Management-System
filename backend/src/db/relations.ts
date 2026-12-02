import { defineRelations } from 'drizzle-orm';
import * as schema from './schema';

export const relations = defineRelations(schema, (r) => ({
  zones: {
    ticketTypes: r.many.ticketTypes({
      from: r.zones.id.through(r.ticketTypeZones.zoneId),
      to: r.ticketTypes.id.through(r.ticketTypeZones.ticketTypeId),
    }),
    passageEvents: r.many.passageEvents({
      from: r.zones.id,
      to: r.passageEvents.zoneId,
    }),
  },

  ticketTypes: {
    zones: r.many.zones({
      from: r.ticketTypes.id.through(r.ticketTypeZones.ticketTypeId),
      to: r.zones.id.through(r.ticketTypeZones.zoneId),
    }),
    tickets: r.many.tickets({
      from: r.ticketTypes.id,
      to: r.tickets.ticketTypeId,
    }),
  },

  employees: {
    assignedVisits: r.many.visits({
      from: r.employees.id,
      to: r.visits.assignedByEmployeeId,
      alias: 'visit_assigned_by',
    }),
    settledVisits: r.many.visits({
      from: r.employees.id,
      to: r.visits.settledByEmployeeId,
      alias: 'visit_settled_by',
    }),
    auditLogs: r.many.auditLogs({
      from: r.employees.id,
      to: r.auditLogs.employeeId,
    }),
  },

  tickets: {
    ticketType: r.one.ticketTypes({
      from: r.tickets.ticketTypeId,
      to: r.ticketTypes.id,
      optional: false,
    }),
    visit: r.one.visits({
      from: r.tickets.ticketCode,
      to: r.visits.ticketCode,
      optional: true,
    }),
  },

  rfidBands: {
    visits: r.many.visits({
      from: r.rfidBands.rfidUid,
      to: r.visits.rfidUid,
    }),
    passageEvents: r.many.passageEvents({
      from: r.rfidBands.rfidUid,
      to: r.passageEvents.rfidUid,
    }),
  },

  visits: {
    ticket: r.one.tickets({
      from: r.visits.ticketCode,
      to: r.tickets.ticketCode,
      optional: false,
    }),
    rfidBand: r.one.rfidBands({
      from: r.visits.rfidUid,
      to: r.rfidBands.rfidUid,
      optional: false,
    }),
    assignedByEmployee: r.one.employees({
      from: r.visits.assignedByEmployeeId,
      to: r.employees.id,
      optional: true,
      alias: 'visit_assigned_by',
    }),
    settledByEmployee: r.one.employees({
      from: r.visits.settledByEmployeeId,
      to: r.employees.id,
      optional: true,
      alias: 'visit_settled_by',
    }),
    passageEvents: r.many.passageEvents({
      from: r.visits.id,
      to: r.passageEvents.visitId,
    }),
  },

  passageEvents: {
    visit: r.one.visits({
      from: r.passageEvents.visitId,
      to: r.visits.id,
      optional: true,
    }),
    rfidBand: r.one.rfidBands({
      from: r.passageEvents.rfidUid,
      to: r.rfidBands.rfidUid,
      optional: false,
    }),
    zone: r.one.zones({
      from: r.passageEvents.zoneId,
      to: r.zones.id,
      optional: false,
    }),
  },

  auditLogs: {
    employee: r.one.employees({
      from: r.auditLogs.employeeId,
      to: r.employees.id,
      optional: true,
    }),
  },
}));
