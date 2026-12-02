# Physical Data Model (PDM — PostgreSQL 18)

```mermaid
erDiagram
    zones {
        integer id PK "GENERATED ALWAYS AS IDENTITY"
        varchar(100) name UK "NOT NULL"
        integer max_capacity "NOT NULL, CHECK > 0"
        integer current_occupancy "NOT NULL, DEFAULT 0, CHECK 0..max"
        numeric(6,2) minute_rate "NOT NULL, DEFAULT 0.00, CHECK >= 0"
        boolean is_active "NOT NULL, DEFAULT true"
    }

    ticket_types {
        integer id PK "GENERATED ALWAYS AS IDENTITY"
        varchar(100) name UK "NOT NULL"
        numeric(8,2) base_price "NOT NULL, CHECK > 0"
        integer time_limit_minutes "NULL, CHECK > 0"
        numeric(6,2) overtime_minute_rate "NOT NULL, DEFAULT 0.00, CHECK >= 0"
        boolean is_active "NOT NULL, DEFAULT true"
        timestamptz updated_at "NOT NULL, DEFAULT now()"
    }

    ticket_type_zones {
        integer ticket_type_id PK,FK "ON DELETE CASCADE"
        integer zone_id PK,FK "ON DELETE RESTRICT"
    }

    employees {
        integer id PK "GENERATED ALWAYS AS IDENTITY"
        varchar(80) first_name "NOT NULL"
        varchar(80) last_name "NOT NULL"
        varchar(255) email UK "NOT NULL"
        varchar(255) password_hash "NOT NULL"
        employee_role role "NOT NULL"
        boolean is_active "NOT NULL, DEFAULT true"
        timestamptz created_at "NOT NULL, DEFAULT now()"
    }

    tickets {
        varchar(64) ticket_code PK "NOT NULL"
        integer ticket_type_id FK "NOT NULL, ON DELETE RESTRICT"
        purchase_channel purchase_channel "NOT NULL"
        numeric(8,2) base_price "NOT NULL, CHECK > 0"
        numeric(6,2) overtime_minute_rate "NOT NULL, CHECK >= 0"
        integer time_limit_minutes "NULL, CHECK > 0"
        boolean is_paid "NOT NULL, DEFAULT false"
        timestamptz purchased_at "NOT NULL, DEFAULT now()"
    }

    rfid_bands {
        varchar(64) rfid_uid PK "NOT NULL"
        rfid_band_status status "NOT NULL, DEFAULT FREE"
    }

    visits {
        integer id PK "GENERATED ALWAYS AS IDENTITY"
        varchar(64) ticket_code FK,UK "NOT NULL, ON DELETE RESTRICT"
        varchar(64) rfid_uid FK "NOT NULL, ON DELETE RESTRICT, partial UK"
        visit_status status "NOT NULL, DEFAULT ACTIVE"
        timestamptz assigned_at "NOT NULL, DEFAULT now()"
        timestamptz entered_at "NULL"
        timestamptz settled_at "NULL"
        timestamptz closed_at "NULL"
        integer overtime_minutes "NOT NULL, DEFAULT 0, CHECK >= 0"
        numeric(8,2) overtime_surcharge "NOT NULL, DEFAULT 0.00, CHECK >= 0"
        numeric(8,2) zone_surcharge "NOT NULL, DEFAULT 0.00, CHECK >= 0"
        integer assigned_by_employee_id FK "NULL, ON DELETE SET NULL"
        integer settled_by_employee_id FK "NULL, ON DELETE SET NULL"
    }

    passage_events {
        integer id PK "GENERATED ALWAYS AS IDENTITY"
        integer visit_id FK "NULL, ON DELETE SET NULL"
        varchar(64) rfid_uid FK "NOT NULL, ON DELETE RESTRICT"
        integer zone_id FK "NOT NULL, ON DELETE RESTRICT"
        passage_event_type event_type "NOT NULL"
        boolean is_accepted "NOT NULL"
        varchar(255) denial_reason "NULL, CHECK paired with is_accepted"
        timestamptz occurred_at "NOT NULL, DEFAULT now()"
    }

    audit_logs {
        integer id PK "GENERATED ALWAYS AS IDENTITY"
        audit_event_type event_type "NOT NULL"
        integer employee_id FK "NULL, ON DELETE SET NULL"
        varchar(50) entity_type "NOT NULL"
        varchar(64) entity_id "NULL"
        jsonb details "NULL"
        timestamptz created_at "NOT NULL, DEFAULT now()"
    }

    ticket_types ||--|{ ticket_type_zones : "fk_ttz_ticket_type"
    zones ||--o{ ticket_type_zones : "fk_ttz_zone"
    ticket_types ||--o{ tickets : "fk_tickets_ticket_type"
    tickets ||--o| visits : "fk_visits_ticket"
    rfid_bands ||--o{ visits : "fk_visits_rfid_band"
    employees |o--o{ visits : "fk_visits_assigned_by"
    employees |o--o{ visits : "fk_visits_settled_by"
    visits |o--o{ passage_events : "fk_passages_visit"
    rfid_bands ||--o{ passage_events : "fk_passages_rfid_band"
    zones ||--o{ passage_events : "fk_passages_zone"
    employees |o--o{ audit_logs : "fk_audit_employee"
```
