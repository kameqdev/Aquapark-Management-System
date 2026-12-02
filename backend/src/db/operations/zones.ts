import { asc, eq } from 'drizzle-orm';
import { db, type DbClient } from '../index';
import { vZoneOccupancy, zones, type Zone } from '../schema';

export type ZoneOccupancyRow = typeof vZoneOccupancy.$inferSelect;

export interface FacilityOccupancySummary {
  totalOccupancy: number;
  totalCapacity: number;
  totalAvailableSpots: number;
  occupancyPercentage: number;
  zones: ZoneOccupancyRow[];
}

export async function getZoneById(
  zoneId: number,
  client: DbClient = db
): Promise<Zone | null> {
  const [zone] = await client.select().from(zones).where(eq(zones.id, zoneId));
  return zone ?? null;
}

export async function getZoneByName(
  name: string,
  client: DbClient = db
): Promise<Zone | null> {
  const [zone] = await client.select().from(zones).where(eq(zones.name, name));
  return zone ?? null;
}

export async function listZones(
  options?: { onlyActive?: boolean },
  client: DbClient = db
): Promise<Zone[]> {
  if (options?.onlyActive) {
    return client
      .select()
      .from(zones)
      .where(eq(zones.isActive, true))
      .orderBy(asc(zones.id));
  }
  return client.select().from(zones).orderBy(asc(zones.id));
}

/**
 * PU12: Przeglądanie bieżącego obłożenia stref (F09).
 * Reads real-time occupancy metrics from the `v_zone_occupancy` view.
 */
export async function getZoneOccupancy(
  client: DbClient = db
): Promise<ZoneOccupancyRow[]> {
  return client.select().from(vZoneOccupancy).orderBy(asc(vZoneOccupancy.id));
}

/**
 * PU12 + F08: Aggregated facility-wide and per-zone real-time occupancy.
 */
export async function getFacilityOccupancySummary(
  client: DbClient = db
): Promise<FacilityOccupancySummary> {
  const zoneRows = await getZoneOccupancy(client);
  const totalOccupancy = zoneRows.reduce((sum, z) => sum + z.currentOccupancy, 0);
  const totalCapacity = zoneRows.reduce((sum, z) => sum + z.maxCapacity, 0);
  const totalAvailableSpots = Math.max(0, totalCapacity - totalOccupancy);
  const occupancyPercentage =
    totalCapacity > 0
      ? Math.round((totalOccupancy / totalCapacity) * 1000) / 10
      : 0;

  return {
    totalOccupancy,
    totalCapacity,
    totalAvailableSpots,
    occupancyPercentage,
    zones: zoneRows,
  };
}
