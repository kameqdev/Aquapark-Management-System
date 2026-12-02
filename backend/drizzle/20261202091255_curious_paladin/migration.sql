CREATE TYPE "audit_event_type" AS ENUM('TICKET_SOLD_ONLINE', 'BAND_ASSIGNED', 'VISIT_SETTLED', 'BAND_RELEASED', 'FINANCIAL_REPORT_GENERATED', 'PRICING_UPDATED');--> statement-breakpoint
CREATE TYPE "employee_role" AS ENUM('CASHIER', 'MANAGER');--> statement-breakpoint
CREATE TYPE "passage_event_type" AS ENUM('ENTRY', 'EXIT');--> statement-breakpoint
CREATE TYPE "purchase_channel" AS ENUM('ONLINE', 'CASH_DESK');--> statement-breakpoint
CREATE TYPE "rfid_band_status" AS ENUM('FREE', 'ACTIVE', 'LOST', 'DAMAGED');--> statement-breakpoint
CREATE TYPE "visit_status" AS ENUM('ACTIVE', 'SETTLED', 'CLOSED');--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"event_type" "audit_event_type" NOT NULL,
	"employee_id" integer,
	"entity_type" varchar(50) NOT NULL,
	"entity_id" varchar(64),
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "employees_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"first_name" varchar(80) NOT NULL,
	"last_name" varchar(80) NOT NULL,
	"email" varchar(255) NOT NULL UNIQUE,
	"password_hash" varchar(255) NOT NULL,
	"role" "employee_role" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "passage_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "passage_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"visit_id" integer,
	"rfid_uid" varchar(64) NOT NULL,
	"zone_id" integer NOT NULL,
	"event_type" "passage_event_type" NOT NULL,
	"is_accepted" boolean NOT NULL,
	"denial_reason" varchar(255),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_passage_denial_reason" CHECK (("is_accepted" = true AND "denial_reason" IS NULL) OR ("is_accepted" = false AND "denial_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "rfid_bands" (
	"rfid_uid" varchar(64) PRIMARY KEY,
	"status" "rfid_band_status" DEFAULT 'FREE'::"rfid_band_status" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_type_zones" (
	"ticket_type_id" integer,
	"zone_id" integer,
	CONSTRAINT "pk_ticket_type_zones" PRIMARY KEY("ticket_type_id","zone_id")
);
--> statement-breakpoint
CREATE TABLE "ticket_types" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_types_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" varchar(100) NOT NULL UNIQUE,
	"base_price" numeric(8,2) NOT NULL,
	"time_limit_minutes" integer,
	"overtime_minute_rate" numeric(6,2) DEFAULT '0.00' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_ticket_type_base_price_positive" CHECK ("base_price" > 0),
	CONSTRAINT "chk_ticket_type_time_limit_positive" CHECK ("time_limit_minutes" IS NULL OR "time_limit_minutes" > 0),
	CONSTRAINT "chk_ticket_type_overtime_rate_non_negative" CHECK ("overtime_minute_rate" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"ticket_code" varchar(64) PRIMARY KEY,
	"ticket_type_id" integer NOT NULL,
	"purchase_channel" "purchase_channel" NOT NULL,
	"base_price" numeric(8,2) NOT NULL,
	"overtime_minute_rate" numeric(6,2) NOT NULL,
	"time_limit_minutes" integer,
	"is_paid" boolean DEFAULT false NOT NULL,
	"purchased_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_ticket_base_price_positive" CHECK ("base_price" > 0),
	CONSTRAINT "chk_ticket_overtime_rate_non_negative" CHECK ("overtime_minute_rate" >= 0),
	CONSTRAINT "chk_ticket_time_limit_positive" CHECK ("time_limit_minutes" IS NULL OR "time_limit_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "visits" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "visits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"ticket_code" varchar(64) NOT NULL UNIQUE,
	"rfid_uid" varchar(64) NOT NULL,
	"status" "visit_status" DEFAULT 'ACTIVE'::"visit_status" NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"entered_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"overtime_minutes" integer DEFAULT 0 NOT NULL,
	"overtime_surcharge" numeric(8,2) DEFAULT '0.00' NOT NULL,
	"zone_surcharge" numeric(8,2) DEFAULT '0.00' NOT NULL,
	"assigned_by_employee_id" integer,
	"settled_by_employee_id" integer,
	CONSTRAINT "chk_visit_overtime_minutes_non_negative" CHECK ("overtime_minutes" >= 0),
	CONSTRAINT "chk_visit_overtime_surcharge_non_negative" CHECK ("overtime_surcharge" >= 0),
	CONSTRAINT "chk_visit_zone_surcharge_non_negative" CHECK ("zone_surcharge" >= 0),
	CONSTRAINT "chk_visit_settled_timestamp" CHECK ("status" = 'ACTIVE' OR "settled_at" IS NOT NULL),
	CONSTRAINT "chk_visit_closed_timestamp" CHECK ("status" <> 'CLOSED' OR "closed_at" IS NOT NULL),
	CONSTRAINT "chk_visit_chronology" CHECK (("settled_at" IS NULL OR "settled_at" >= "assigned_at") AND ("closed_at" IS NULL OR ("settled_at" IS NOT NULL AND "closed_at" >= "settled_at")))
);
--> statement-breakpoint
CREATE INDEX "idx_audit_logs_event_created" ON "audit_logs" ("event_type","created_at");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_employee_id" ON "audit_logs" ("employee_id");--> statement-breakpoint
CREATE INDEX "idx_passage_events_visit_occurred" ON "passage_events" ("visit_id","occurred_at");--> statement-breakpoint
CREATE INDEX "idx_passage_events_zone_occurred" ON "passage_events" ("zone_id","occurred_at");--> statement-breakpoint
CREATE INDEX "idx_passage_events_band_occurred" ON "passage_events" ("rfid_uid","occurred_at");--> statement-breakpoint
CREATE INDEX "idx_ticket_type_zones_zone_id" ON "ticket_type_zones" ("zone_id");--> statement-breakpoint
CREATE INDEX "idx_tickets_purchased_at" ON "tickets" ("purchased_at");--> statement-breakpoint
CREATE INDEX "idx_tickets_ticket_type_id" ON "tickets" ("ticket_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_visits_active_band" ON "visits" ("rfid_uid") WHERE "status" <> 'CLOSED';--> statement-breakpoint
CREATE INDEX "idx_visits_status" ON "visits" ("status");--> statement-breakpoint
CREATE INDEX "idx_visits_settled_at" ON "visits" ("settled_at");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_employee_id_employees_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "passage_events" ADD CONSTRAINT "passage_events_visit_id_visits_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "passage_events" ADD CONSTRAINT "passage_events_rfid_uid_rfid_bands_rfid_uid_fkey" FOREIGN KEY ("rfid_uid") REFERENCES "rfid_bands"("rfid_uid") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "passage_events" ADD CONSTRAINT "passage_events_zone_id_zones_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "zones"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "ticket_type_zones" ADD CONSTRAINT "ticket_type_zones_ticket_type_id_ticket_types_id_fkey" FOREIGN KEY ("ticket_type_id") REFERENCES "ticket_types"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ticket_type_zones" ADD CONSTRAINT "ticket_type_zones_zone_id_zones_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "zones"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_ticket_type_id_ticket_types_id_fkey" FOREIGN KEY ("ticket_type_id") REFERENCES "ticket_types"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_ticket_code_tickets_ticket_code_fkey" FOREIGN KEY ("ticket_code") REFERENCES "tickets"("ticket_code") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_rfid_uid_rfid_bands_rfid_uid_fkey" FOREIGN KEY ("rfid_uid") REFERENCES "rfid_bands"("rfid_uid") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_assigned_by_employee_id_employees_id_fkey" FOREIGN KEY ("assigned_by_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_settled_by_employee_id_employees_id_fkey" FOREIGN KEY ("settled_by_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE VIEW "v_active_visits" AS (select "visits"."id" as "visit_id", "visits"."rfid_uid", "visits"."ticket_code", "ticket_types"."name" as "ticket_type_name", "visits"."status" as "visit_status", "visits"."assigned_at", "visits"."entered_at", "tickets"."time_limit_minutes", "tickets"."overtime_minute_rate", "visits"."overtime_minutes", "visits"."overtime_surcharge", "visits"."zone_surcharge" from "visits" inner join "tickets" on "visits"."ticket_code" = "tickets"."ticket_code" inner join "ticket_types" on "tickets"."ticket_type_id" = "ticket_types"."id" where "visits"."status" <> 'CLOSED');