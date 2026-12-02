# Logical Data Model (LDM)

```mermaid
erDiagram
    ZONE {
        int id PK
        string name UK
        int max_capacity
        int current_occupancy
        decimal minute_rate
        boolean is_active
    }

    TICKET_TYPE {
        int id PK
        string name UK
        decimal base_price
        int time_limit_minutes "nullable (all-day)"
        decimal overtime_minute_rate
        boolean is_active
        datetime updated_at
    }

    TICKET_TYPE_ZONE {
        int ticket_type_id PK,FK
        int zone_id PK,FK
    }

    EMPLOYEE {
        int id PK
        string first_name
        string last_name
        string email UK
        string password_hash
        enum role "CASHIER | MANAGER"
        boolean is_active
        datetime created_at
    }

    TICKET {
        string ticket_code PK
        int ticket_type_id FK
        enum purchase_channel "ONLINE | CASH_DESK"
        decimal base_price "price snapshot"
        decimal overtime_minute_rate "rate snapshot"
        int time_limit_minutes "limit snapshot, nullable"
        boolean is_paid
        datetime purchased_at
    }

    RFID_BAND {
        string rfid_uid PK
        enum status "FREE | ACTIVE | LOST | DAMAGED"
    }

    VISIT {
        int id PK
        string ticket_code FK,UK
        string rfid_uid FK
        enum status "ACTIVE | SETTLED | CLOSED"
        datetime assigned_at
        datetime entered_at "nullable"
        datetime settled_at "nullable"
        datetime closed_at "nullable"
        int overtime_minutes
        decimal overtime_surcharge
        decimal zone_surcharge
        int assigned_by_employee_id FK "nullable"
        int settled_by_employee_id FK "nullable"
    }

    PASSAGE_EVENT {
        int id PK
        int visit_id FK "nullable"
        string rfid_uid FK
        int zone_id FK
        enum event_type "ENTRY | EXIT"
        boolean is_accepted
        string denial_reason "nullable"
        datetime occurred_at
    }

    AUDIT_LOG {
        int id PK
        enum event_type
        int employee_id FK "nullable"
        string entity_type
        string entity_id "nullable"
        json details "nullable"
        datetime created_at
    }

    TICKET_TYPE ||--|{ TICKET_TYPE_ZONE : "includes"
    ZONE ||--o{ TICKET_TYPE_ZONE : "accessible via"
    TICKET_TYPE ||--o{ TICKET : "defines tariff for"
    TICKET ||--o| VISIT : "redeemed as"
    RFID_BAND ||--o{ VISIT : "assigned during"
    EMPLOYEE |o--o{ VISIT : "assigns"
    EMPLOYEE |o--o{ VISIT : "settles"
    VISIT |o--o{ PASSAGE_EVENT : "records"
    RFID_BAND ||--o{ PASSAGE_EVENT : "scanned in"
    ZONE ||--o{ PASSAGE_EVENT : "logged at"
    EMPLOYEE |o--o{ AUDIT_LOG : "triggers"
```
