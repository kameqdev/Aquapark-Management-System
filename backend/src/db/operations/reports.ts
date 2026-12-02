import { and, asc, count, eq, gte, isNotNull, lte, sql } from 'drizzle-orm';
import { db } from '../index';
import { auditLogs, tickets, ticketTypes, visits } from '../schema';
import { DbOperationError, formatMoney } from './errors';
import { requireActiveEmployee } from './pricing';

export interface GenerateFinancialReportInput {
  managerId: number;
  from: Date;
  to: Date;
}

export interface TicketCategoryRevenue {
  ticketTypeId: number;
  ticketTypeName: string;
  ticketsSold: number;
  revenue: string;
}

export interface FinancialReport {
  from: Date;
  to: Date;
  ticketCategories: TicketCategoryRevenue[];
  totalTicketsSold: number;
  totalTicketRevenue: string;
  settledVisitsCount: number;
  totalOvertimeMinutes: number;
  overtimeSurchargeRevenue: string;
  zoneSurchargeRevenue: string;
  totalSurchargeRevenue: string;
  grandTotalRevenue: string;
}

/**
 * PU05: Generowanie raportu finansowego (F03, N02, N07).
 * Restricted to MANAGER role. Aggregates paid ticket sales grouped by tariff category
 * and collected overtime / paid-zone surcharges in [from, to], then writes an audit entry.
 */
export async function generateFinancialReport(
  input: GenerateFinancialReportInput
): Promise<FinancialReport> {
  if (input.from.getTime() > input.to.getTime()) {
    throw new DbOperationError(
      'INVALID_INPUT',
      'Report start date (from) must be earlier than or equal to end date (to)'
    );
  }

  return db.transaction(async (tx) => {
    await requireActiveEmployee(input.managerId, tx, 'MANAGER');

    const rawCategories = await tx
      .select({
        ticketTypeId: ticketTypes.id,
        ticketTypeName: ticketTypes.name,
        ticketsSold: count(tickets.ticketCode),
        revenue: sql<string>`COALESCE(SUM(${tickets.basePrice}), 0)`,
      })
      .from(tickets)
      .innerJoin(ticketTypes, eq(tickets.ticketTypeId, ticketTypes.id))
      .where(
        and(
          eq(tickets.isPaid, true),
          gte(tickets.purchasedAt, input.from),
          lte(tickets.purchasedAt, input.to)
        )
      )
      .groupBy(ticketTypes.id, ticketTypes.name)
      .orderBy(asc(ticketTypes.id));

    const ticketCategories: TicketCategoryRevenue[] = rawCategories.map((row) => ({
      ticketTypeId: row.ticketTypeId,
      ticketTypeName: row.ticketTypeName,
      ticketsSold: Number(row.ticketsSold),
      revenue: formatMoney(Number(row.revenue)),
    }));

    const totalTicketsSold = ticketCategories.reduce(
      (sum, c) => sum + c.ticketsSold,
      0
    );
    const totalTicketRevenueNum = ticketCategories.reduce(
      (sum, c) => sum + Number(c.revenue),
      0
    );

    const [surchargeSummary] = await tx
      .select({
        settledVisitsCount: count(visits.id),
        totalOvertimeMinutes: sql<number>`COALESCE(SUM(${visits.overtimeMinutes}), 0)::int`,
        overtimeSurchargeRevenue: sql<string>`COALESCE(SUM(${visits.overtimeSurcharge}), 0)`,
        zoneSurchargeRevenue: sql<string>`COALESCE(SUM(${visits.zoneSurcharge}), 0)`,
      })
      .from(visits)
      .where(
        and(
          isNotNull(visits.settledAt),
          gte(visits.settledAt, input.from),
          lte(visits.settledAt, input.to)
        )
      );

    const settledVisitsCount = Number(surchargeSummary?.settledVisitsCount ?? 0);
    const totalOvertimeMinutes = Number(
      surchargeSummary?.totalOvertimeMinutes ?? 0
    );
    const overtimeSurchargeNum = Number(
      surchargeSummary?.overtimeSurchargeRevenue ?? 0
    );
    const zoneSurchargeNum = Number(
      surchargeSummary?.zoneSurchargeRevenue ?? 0
    );
    const totalSurchargeNum = overtimeSurchargeNum + zoneSurchargeNum;

    const totalTicketRevenue = formatMoney(totalTicketRevenueNum);
    const overtimeSurchargeRevenue = formatMoney(overtimeSurchargeNum);
    const zoneSurchargeRevenue = formatMoney(zoneSurchargeNum);
    const totalSurchargeRevenue = formatMoney(totalSurchargeNum);
    const grandTotalRevenue = formatMoney(
      totalTicketRevenueNum + totalSurchargeNum
    );

    await tx.insert(auditLogs).values({
      eventType: 'FINANCIAL_REPORT_GENERATED',
      employeeId: input.managerId,
      entityType: 'financial_report',
      entityId: null,
      details: {
        from: input.from.toISOString(),
        to: input.to.toISOString(),
        totalTicketsSold,
        totalTicketRevenue,
        totalSurchargeRevenue,
        grandTotalRevenue,
      },
    });

    return {
      from: input.from,
      to: input.to,
      ticketCategories,
      totalTicketsSold,
      totalTicketRevenue,
      settledVisitsCount,
      totalOvertimeMinutes,
      overtimeSurchargeRevenue,
      zoneSurchargeRevenue,
      totalSurchargeRevenue,
      grandTotalRevenue,
    };
  });
}
