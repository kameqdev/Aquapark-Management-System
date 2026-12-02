import { asc, eq } from 'drizzle-orm';
import { db, type DbClient } from '../index';
import {
  auditLogs,
  employees,
  ticketTypes,
  ticketTypeZones,
  zones,
  type Employee,
  type TicketType,
  type Zone,
} from '../schema';
import { DbOperationError, parsePositiveAmount } from './errors';

export interface TicketTypeWithZones extends TicketType {
  allowedZones: Zone[];
}

export async function requireActiveEmployee(
  employeeId: number,
  client: DbClient,
  requiredRole?: 'MANAGER'
): Promise<Employee> {
  const [employee] = await client
    .select()
    .from(employees)
    .where(eq(employees.id, employeeId));

  if (!employee || !employee.isActive) {
    throw new DbOperationError(
      'NOT_FOUND',
      `Active employee #${employeeId} not found`
    );
  }

  if (requiredRole && employee.role !== requiredRole) {
    throw new DbOperationError(
      'UNAUTHORIZED_ROLE',
      `Operation requires role ${requiredRole}, but employee #${employeeId} has role ${employee.role}`
    );
  }

  return employee;
}

export async function listTicketTypesWithZones(
  options?: { onlyActive?: boolean },
  client: DbClient = db
): Promise<TicketTypeWithZones[]> {
  const types = options?.onlyActive
    ? await client
        .select()
        .from(ticketTypes)
        .where(eq(ticketTypes.isActive, true))
        .orderBy(asc(ticketTypes.id))
    : await client.select().from(ticketTypes).orderBy(asc(ticketTypes.id));

  const mappings = await client
    .select({
      ticketTypeId: ticketTypeZones.ticketTypeId,
      zone: zones,
    })
    .from(ticketTypeZones)
    .innerJoin(zones, eq(ticketTypeZones.zoneId, zones.id))
    .orderBy(asc(zones.id));

  const zonesByTypeId = new Map<number, Zone[]>();
  for (const row of mappings) {
    const list = zonesByTypeId.get(row.ticketTypeId) ?? [];
    list.push(row.zone);
    zonesByTypeId.set(row.ticketTypeId, list);
  }

  return types.map((t) => ({
    ...t,
    allowedZones: zonesByTypeId.get(t.id) ?? [],
  }));
}

export interface UpdateTicketTypePricingInput {
  managerId: number;
  ticketTypeId: number;
  basePrice?: number | string;
  overtimeMinuteRate?: number | string;
}

/**
 * PU06: Modyfikacja cennika biletów i stawek dopłat (F04, N07).
 * Restricted to MANAGER role; validates that updated amounts are > 0;
 * preserves price snapshots on already sold tickets and logs an audit entry.
 */
export async function updateTicketTypePricing(
  input: UpdateTicketTypePricingInput
): Promise<TicketType> {
  if (input.basePrice === undefined && input.overtimeMinuteRate === undefined) {
    throw new DbOperationError(
      'INVALID_INPUT',
      'At least one of basePrice or overtimeMinuteRate must be provided'
    );
  }

  const nextBasePrice =
    input.basePrice !== undefined
      ? parsePositiveAmount(input.basePrice, 'basePrice')
      : undefined;
  const nextOvertimeRate =
    input.overtimeMinuteRate !== undefined
      ? parsePositiveAmount(input.overtimeMinuteRate, 'overtimeMinuteRate')
      : undefined;

  return db.transaction(async (tx) => {
    await requireActiveEmployee(input.managerId, tx, 'MANAGER');

    const [existing] = await tx
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, input.ticketTypeId));

    if (!existing) {
      throw new DbOperationError(
        'NOT_FOUND',
        `Ticket type #${input.ticketTypeId} not found`
      );
    }

    const [updated] = await tx
      .update(ticketTypes)
      .set({
        ...(nextBasePrice !== undefined ? { basePrice: nextBasePrice } : {}),
        ...(nextOvertimeRate !== undefined
          ? { overtimeMinuteRate: nextOvertimeRate }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(ticketTypes.id, input.ticketTypeId))
      .returning();

    if (!updated) {
      throw new DbOperationError(
        'NOT_FOUND',
        `Ticket type #${input.ticketTypeId} could not be updated`
      );
    }

    await tx.insert(auditLogs).values({
      eventType: 'PRICING_UPDATED',
      employeeId: input.managerId,
      entityType: 'ticket_type',
      entityId: String(updated.id),
      details: {
        ticketTypeName: updated.name,
        before: {
          basePrice: existing.basePrice,
          overtimeMinuteRate: existing.overtimeMinuteRate,
        },
        after: {
          basePrice: updated.basePrice,
          overtimeMinuteRate: updated.overtimeMinuteRate,
        },
      },
    });

    return updated;
  });
}

export interface UpdateZoneMinuteRateInput {
  managerId: number;
  zoneId: number;
  minuteRate: number | string;
}

/**
 * PU06: Modyfikacja stawki dopłat dla płatnej strefy (np. Saunarium) przez Kierownika (F04, N07).
 */
export async function updateZoneMinuteRate(
  input: UpdateZoneMinuteRateInput
): Promise<Zone> {
  const nextMinuteRate = parsePositiveAmount(input.minuteRate, 'minuteRate');

  return db.transaction(async (tx) => {
    await requireActiveEmployee(input.managerId, tx, 'MANAGER');

    const [existing] = await tx
      .select()
      .from(zones)
      .where(eq(zones.id, input.zoneId));

    if (!existing) {
      throw new DbOperationError('NOT_FOUND', `Zone #${input.zoneId} not found`);
    }

    const [updated] = await tx
      .update(zones)
      .set({ minuteRate: nextMinuteRate })
      .where(eq(zones.id, input.zoneId))
      .returning();

    if (!updated) {
      throw new DbOperationError(
        'NOT_FOUND',
        `Zone #${input.zoneId} could not be updated`
      );
    }

    await tx.insert(auditLogs).values({
      eventType: 'PRICING_UPDATED',
      employeeId: input.managerId,
      entityType: 'zone',
      entityId: String(updated.id),
      details: {
        zoneName: updated.name,
        before: { minuteRate: existing.minuteRate },
        after: { minuteRate: updated.minuteRate },
      },
    });

    return updated;
  });
}
