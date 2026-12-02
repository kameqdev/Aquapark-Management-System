# Conceptual Data Model (CDM)

```mermaid
erDiagram
    TICKET_TYPE }|--o{ ZONE : "grants access to"
    TICKET_TYPE ||--o{ TICKET : "defines tariff for"
    TICKET ||--o| VISIT : "redeemed as"
    RFID_BAND ||--o{ VISIT : "assigned during"
    EMPLOYEE |o--o{ VISIT : "handles"
    VISIT |o--o{ PASSAGE_EVENT : "records"
    RFID_BAND ||--o{ PASSAGE_EVENT : "scanned in"
    ZONE ||--o{ PASSAGE_EVENT : "logged at"
    EMPLOYEE |o--o{ AUDIT_LOG : "triggers"
```
