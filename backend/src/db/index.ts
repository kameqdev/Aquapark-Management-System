import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../env';
import { relations } from './relations';

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  allowExitOnIdle: true,
});

export const db = drizzle({ client: pool, relations });

export type DbInstance = typeof db;
export type DbTransaction = Parameters<Parameters<DbInstance['transaction']>[0]>[0];
export type DbClient = DbInstance | DbTransaction;
