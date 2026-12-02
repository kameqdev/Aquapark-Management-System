import { eq, inArray } from 'drizzle-orm';
import { db, type DbClient } from '../index';
import {
  auditLogs,
  tickets,
  ticketTypes,
  type Ticket,
} from '../schema';
import { DbOperationError, formatMoney } from './errors';

export function generateTicketCode(): string {
  const token = crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
  return `AQP-${token}`;
}

export interface PurchaseTicketOnlineInput {
  ticketTypeId: number;
  quantity?: number;
  /**
   * Simulates / delegates to an external payment gateway (PU11 steps 3–6).
   * Returning `false` triggers transaction rollback (PU11 step 6.2).
   */
  paymentAuthorizer?: (totalAmount: string) => Promise<boolean> | boolean;
  purchasedAt?: Date;
}

export interface PurchaseTicketOnlineResult {
  tickets: Ticket[];
  totalAmount: string;
}

/**
 * PU11: Zakup biletu przez Internet (F01, F06).
 * Inserts anonymous online ticket(s) with price/rate/limit snapshots inside a transaction
 * and logs TICKET_SOLD_ONLINE. Customer billing/email details are handled outside the database.
 * If payment authorization fails, the entire transaction rolls back cleanly.
 */
export async function purchaseTicketOnline(
  input: PurchaseTicketOnlineInput
): Promise<PurchaseTicketOnlineResult> {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new DbOperationError(
      'INVALID_INPUT',
      'Ticket quantity must be a positive integer'
    );
  }

  return db.transaction(async (tx) => {
    const [ticketType] = await tx
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, input.ticketTypeId));

    if (!ticketType || !ticketType.isActive) {
      throw new DbOperationError(
        'NOT_FOUND',
        `Active ticket type #${input.ticketTypeId} not found`
      );
    }

    const totalAmount = formatMoney(Number(ticketType.basePrice) * quantity);

    const purchasedAt = input.purchasedAt ?? new Date();
    const pendingTickets = await tx
      .insert(tickets)
      .values(
        Array.from({ length: quantity }, () => ({
          ticketCode: generateTicketCode(),
          ticketTypeId: ticketType.id,
          purchaseChannel: 'ONLINE' as const,
          basePrice: ticketType.basePrice,
          overtimeMinuteRate: ticketType.overtimeMinuteRate,
          timeLimitMinutes: ticketType.timeLimitMinutes,
          isPaid: false,
          purchasedAt,
        }))
      )
      .returning();

    const authorized = input.paymentAuthorizer
      ? await input.paymentAuthorizer(totalAmount)
      : true;

    if (!authorized) {
      throw new DbOperationError(
        'PAYMENT_FAILED',
        `Online payment authorization failed for amount ${totalAmount}`
      );
    }

    const ticketCodes = pendingTickets.map((t) => t.ticketCode);
    const paidTickets = await tx
      .update(tickets)
      .set({ isPaid: true })
      .where(inArray(tickets.ticketCode, ticketCodes))
      .returning();

    await tx.insert(auditLogs).values({
      eventType: 'TICKET_SOLD_ONLINE',
      employeeId: null,
      entityType: 'ticket',
      entityId: ticketCodes[0] ?? null,
      details: {
        ticketCodes,
        ticketTypeId: ticketType.id,
        ticketTypeName: ticketType.name,
        quantity,
        totalAmount,
      },
    });

    return {
      tickets: paidTickets,
      totalAmount,
    };
  });
}

export interface CreateCashDeskTicketInput {
  ticketTypeId: number;
  isPaid?: boolean;
  purchasedAt?: Date;
}

/**
 * Helper for walk-in cash-desk ticket sale (F01, F07) before PU03 band assignment.
 */
export async function createCashDeskTicket(
  input: CreateCashDeskTicketInput,
  client: DbClient = db
): Promise<Ticket> {
  const [ticketType] = await client
    .select()
    .from(ticketTypes)
    .where(eq(ticketTypes.id, input.ticketTypeId));

  if (!ticketType || !ticketType.isActive) {
    throw new DbOperationError(
      'NOT_FOUND',
      `Active ticket type #${input.ticketTypeId} not found`
    );
  }

  const [created] = await client
    .insert(tickets)
    .values({
      ticketCode: generateTicketCode(),
      ticketTypeId: ticketType.id,
      purchaseChannel: 'CASH_DESK',
      basePrice: ticketType.basePrice,
      overtimeMinuteRate: ticketType.overtimeMinuteRate,
      timeLimitMinutes: ticketType.timeLimitMinutes,
      isPaid: input.isPaid ?? true,
      purchasedAt: input.purchasedAt ?? new Date(),
    })
    .returning();

  if (!created) {
    throw new DbOperationError('INVALID_INPUT', 'Failed to create cash-desk ticket');
  }

  return created;
}

export async function getTicketByCode(
  ticketCode: string,
  client: DbClient = db
): Promise<Ticket | null> {
  const [ticket] = await client
    .select()
    .from(tickets)
    .where(eq(tickets.ticketCode, ticketCode));
  return ticket ?? null;
}
