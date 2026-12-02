# Projekt i modele bazy danych — System Obsługi Aquaparku (AMS)

Dokument przedstawia trzy poziomy modelowania relacyjnej bazy danych dla Systemu Obsługi Aquaparku: **konceptualny (CDM)**, **logiczny (LDM)** oraz **fizyczny (PDM)** dla silnika **PostgreSQL 18** (implementowany w **Drizzle ORM**).

Projekt jest w pełni spójny z:
* wymaganiami funkcjonalnymi (`F01`–`F15`) i niefunkcjonalnymi (`N01`–`N07`),
* diagramem i opisem przypadków użycia (`PU01`–`PU12`),
* architekturą warstwy `Model` / `IDAO` z diagramu klas UML.

> Źródłowe pliki diagramów z podglądem Mermaid znajdują się obok tego dokumentu: [`conceptual.md`](./conceptual.md), [`logical.md`](./logical.md) oraz [`physical.md`](./physical.md).

---

## 1. Założenia projektowe i decyzje architektoniczne

1. **Rozdzielenie cennika (`ticket_types`) od sprzedanych biletów (`tickets`) ze snapshotem warunków cenowych:**
   * Kierownik może modyfikować cennik biletów oraz stawki dopłat (`PU06`, `F04`).
   * W momencie zakupu biletu jego `base_price`, `overtime_minute_rate` oraz `time_limit_minutes` są kopiowane z `ticket_types` do `tickets`. Dzięki temu późniejsze zmiany cennika nie zniekształcają historycznych raportów finansowych (`PU05`) ani rozliczeń trwających wizyt (`PU01`, `PU02`).
2. **Normalizacja uprawnień strefowych (`ticket_type_zones`):**
   * W diagramie klas UML klasa `Bilet` przechowuje uproszczony atrybut tekstowy `dozwoloneStrefy : string`. W relacyjnej bazie danych wielowartościowy ciąg naruszałby **1NF**, dlatego relację wiele-do-wielu między taryfami (`ticket_types`) a strefami (`zones`) rozbito na tabelę łączącą `ticket_type_zones`.
3. **Klucze naturalne dla niezmiennych identyfikatorów domenowych (`rfid_uid`, `ticket_code`):**
   * Numer seryjny transpondera `rfid_bands.rfid_uid` oraz wygenerowany unikalny kod biletu `tickets.ticket_code` są niezmienne i z natury unikalne (odpowiedniki `identyfikatorRFID` i `identyfikatorBiletu` w UML). Z tego powodu używane są jako klucze główne (`PK`).
4. **Rozdzielenie puli fizycznych opasek (`rfid_bands`) od pobytów (`visits`):**
   * Pula 1200 fizycznych opasek RFID jest wielokrotnie używana przez kolejnych klientów. Przechowywanie informacji o pobycie bezpośrednio w `rfid_bands` powodowałoby utratę historii po zwolnieniu opaski (`PU04`).
   * Encja `visits` łączy pojedynczy sprzedany bilet (`ticket_code` `UNIQUE`) z fizyczną opaską (`rfid_uid`), przechowuje cykl życia wizyty (`ACTIVE` -> `SETTLED` -> `CLOSED`), czasy pobytu oraz wyliczone dopłaty (`overtime_minutes`, `overtime_surcharge`, `zone_surcharge`).
   * Częściowy indeks unikalny (`uq_visits_active_band` dla `status <> 'CLOSED'`) wymusza na poziomie bazy danych, że zajęta opaska nie może zostać przypisana do kolejnej wizyty przed jej zamknięciem (`PU03`, `PU04`).
5. **Minimalizacja danych osobowych (RODO) oraz bezpieczeństwo dostępu (`N04`, `N07`):**
   * Przy zakupie biletu online, dane klientów nie są zapisywane w bazie danych. Dane klienta są potrzebne wyłącznie do wystawienia faktury i wysłania jej wraz z zakupionym biletem na email.
   * Sprzedaż stacjonarna przy kasie (`CASH_DESK`) również odbywa się całkowicie anonimowo — do wydania opaski RFID i obsługi pobytu wystarcza wyłącznie unikalny kod biletu (`ticket_code`).
   * Tabela `employees` rozróżnia role `CASHIER` i `MANAGER` (`N07`) oraz przechowuje wyłącznie bezpieczny skrót hasła w `password_hash` (`N04`).
6. **Rejestr zdarzeń (`passage_events` oraz `audit_logs`):**
   * Przejścia fizyczne (zaakceptowane i odrzucone wraz z przyczyną odmowy) zapisywane są w `passage_events` (`PU07`, `PU08`, `PU09`).
   * Zdarzenia biznesowe i administracyjne wymagane przez scenariusze (`PU01`, `PU03`, `PU04`, `PU05`, `PU06`, `PU11` — w szczególności historia modyfikacji cennika i generowania raportów finansowych) trafiają do tabeli `audit_logs`.

---

## 2. Model konceptualny (CDM)

Model konceptualny przedstawia **8 encji biznesowych** oraz łączące je relacje i liczności na wysokim poziomie abstrakcji — bez kluczy technicznych (`PK`/`FK`), bez tabel łączących (relacja `M:N` pomiędzy `TICKET_TYPE` a `ZONE` pozostaje jawna) i bez typów specyficznych dla silnika bazy danych.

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

### Encje biznesowe i mapowanie na diagram klas UML

| Encja CDM | Odpowiednik w specyfikacji UML / PDF | Opis biznesowy |
| :--- | :--- | :--- |
| `ZONE` | `Strefa` (UML) | Wydzielona strefa aquaparku z limitem BHP i bieżącym licznikiem osób (Strefa Basenowa, Saunarium, Strefa Zjeżdżalni). |
| `TICKET_TYPE` | Pozycja cennika (`PU06`, `aktualizacjaCennika`) | Definicja taryfy biletowej z ceną bazową, limitem czasu i stawką dopłaty za przekroczenie czasu. |
| `EMPLOYEE` | Aktorzy `Kasjer` i `Kierownik` (`N04`, `N07`) | Pracownik obsługujący stanowisko kasowe lub operacje zarządcze. |
| `TICKET` | `Bilet` (UML) | Konkretny sprzedany bilet wstępu (online lub przy kasie) z unikalnym kodem. |
| `RFID_BAND` | `OpaskaRFID` (UML) | Fizyczna silikonowa opaska zbliżeniowa z pasywnym chipem RFID. |
| `VISIT` | Pobyt / `RozliczeniePobytu` (UML), `PU01`–`PU04` | Realizacja biletu na obiekcie za pomocą przypisanej opaski wraz z saldem dopłat. |
| `PASSAGE_EVENT` | `ZdarzeniePrzejscia` (UML), `PU07`–`PU09` | Zdarzenie wejścia, wyjścia lub odmowy przejścia zarejestrowane przez bramkę RFID. |
| `AUDIT_LOG` | Zdarzenia systemowe z kroków końcowych `PU01`, `PU03`–`PU06`, `PU11` | Dziennik zdarzeń rozliczeń, operacji na opaskach, zmian cennika, sprzedaży i raportów. |

---

## 3. Model logiczny (LDM)

Model logiczny przekształca model konceptualny w **9 encji w 3. postaci normalnej (3NF)**. Zdefiniowano klucze główne (`PK`), obce (`FK`), unikalności (`UK`), logiczne typy danych (niezależne od konkretnego DBMS) oraz rozbito relację `M:N` na encję asocjacyjną `TICKET_TYPE_ZONE`.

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

### Weryfikacja normalizacji (1NF -> 2NF -> 3NF)

* **1NF (atomowość atrybutów):** wszystkie kolumny przyjmują wartości atomowe; lista dozwolonych stref taryfy została przeniesiona do relacji `TICKET_TYPE_ZONE`.
* **2NF (brak zależności częściowych od klucza złożonego):** jedyną tabelą z kluczem złożonym jest `TICKET_TYPE_ZONE(ticket_type_id, zone_id)`, która nie posiada atrybutów niekluczowych. Pozostałe encje mają pojedynczy klucz główny (`id`, `ticket_code` lub `rfid_uid`).
* **3NF (brak zależności przechodnich):**
  * dane pracownika (`role`, `email`, `password_hash`) są w `EMPLOYEE`,
  * definicja cennika jest w `TICKET_TYPE`; pola `base_price`, `overtime_minute_rate` i `time_limit_minutes` w `TICKET` stanowią **świadomy, biznesowo wymagany snapshot historyczny** z chwili sprzedaży (nie zależą funkcjonalnie od bieżącego stanu `TICKET_TYPE`, ponieważ mogą się różnić po aktualizacji cennika w `PU06`).
  * `zones.current_occupancy` to **kontrolowana denormalizacja wydajnościowa** podyktowana wymaganiami `N01` (< 1 s autoryzacji bramki), `N03` (do 30 równoległych żądań/s) oraz `F08` (atomowy `CHECK` limitu osób na poziomie bazy danych).

---

## 4. Model fizyczny (PDM — PostgreSQL 18 / Drizzle ORM)

Model fizyczny definiuje docelową strukturę w **PostgreSQL 18**: nazwy tabel w `snake_case`, precyzyjne typy kolumn (`integer GENERATED ALWAYS AS IDENTITY`, `varchar(N)`, `numeric(p,s)`, `timestamptz`, typy `ENUM`, `jsonb`), reguły integralności referencyjnej (`ON DELETE`), ograniczenia `CHECK`, indeksy oraz widoki.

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

### 4.1. Typy wyliczeniowe (`ENUM`)

| Typ PostgreSQL | Dozwolone wartości | Zastosowanie |
| :--- | :--- | :--- |
| `employee_role` | `CASHIER`, `MANAGER` | Autoryzacja operacji pracowniczych (`N07`). |
| `purchase_channel` | `ONLINE`, `CASH_DESK` | Kanał sprzedaży biletu (`PU03`, `PU11`). |
| `rfid_band_status` | `FREE`, `ACTIVE`, `LOST`, `DAMAGED` | Cykl życia fizycznej opaski RFID (`PU03`, `PU04`). |
| `visit_status` | `ACTIVE`, `SETTLED`, `CLOSED` | Cykl życia wizyty klienta (`PU01`, `PU03`, `PU04`). |
| `passage_event_type` | `ENTRY`, `EXIT` | Kierunek przejścia przez bramkę (`PU07`, `PU08`, `PU09`). |
| `audit_event_type` | `TICKET_SOLD_ONLINE`, `BAND_ASSIGNED`, `VISIT_SETTLED`, `BAND_RELEASED`, `FINANCIAL_REPORT_GENERATED`, `PRICING_UPDATED` | Rejestr zdarzeń z kroków końcowych `PU01`, `PU03`–`PU06`, `PU11`. |

### 4.2. Ograniczenia integralności (`CHECK`)

| Tabela | Nazwa ograniczenia | Warunek SQL |
| :--- | :--- | :--- |
| `zones` | `chk_max_capacity_positive` | `max_capacity > 0` |
| `zones` | `chk_minute_rate_non_negative` | `minute_rate >= 0` |
| `zones` | `chk_occupancy_bounds` | `current_occupancy >= 0 AND current_occupancy <= max_capacity` |
| `ticket_types` | `chk_ticket_type_base_price_positive` | `base_price > 0` |
| `ticket_types` | `chk_ticket_type_time_limit_positive` | `time_limit_minutes IS NULL OR time_limit_minutes > 0` |
| `ticket_types` | `chk_ticket_type_overtime_rate_non_negative` | `overtime_minute_rate >= 0` |
| `tickets` | `chk_ticket_base_price_positive` | `base_price > 0` |
| `tickets` | `chk_ticket_overtime_rate_non_negative` | `overtime_minute_rate >= 0` |
| `tickets` | `chk_ticket_time_limit_positive` | `time_limit_minutes IS NULL OR time_limit_minutes > 0` |
| `visits` | `chk_visit_overtime_minutes_non_negative` | `overtime_minutes >= 0` |
| `visits` | `chk_visit_overtime_surcharge_non_negative` | `overtime_surcharge >= 0` |
| `visits` | `chk_visit_zone_surcharge_non_negative` | `zone_surcharge >= 0` |
| `visits` | `chk_visit_settled_timestamp` | `status = 'ACTIVE' OR settled_at IS NOT NULL` |
| `visits` | `chk_visit_closed_timestamp` | `status <> 'CLOSED' OR closed_at IS NOT NULL` |
| `visits` | `chk_visit_chronology` | `(settled_at IS NULL OR settled_at >= assigned_at) AND (closed_at IS NULL OR (settled_at IS NOT NULL AND closed_at >= settled_at))` |
| `passage_events` | `chk_passage_denial_reason` | `(is_accepted = true AND denial_reason IS NULL) OR (is_accepted = false AND denial_reason IS NOT NULL)` |

### 4.3. Indeksy wydajnościowe i unikalności

| Indeks | Tabela i kolumny | Cel |
| :--- | :--- | :--- |
| `uq_visits_active_band` | `visits (rfid_uid) WHERE status <> 'CLOSED'` | **Partial unique index** — gwarantuje co najwyżej jedną otwartą wizytę na opaskę RFID (`PU03`, `PU04`). |
| `idx_ticket_type_zones_zone_id` | `ticket_type_zones (zone_id)` | Szybkie zapytania od strony strefy. |
| `idx_tickets_purchased_at` | `tickets (purchased_at)` | Szybka agregacja sprzedaży biletów w przedziale czasu (`PU05`, `N02`). |
| `idx_tickets_ticket_type_id` | `tickets (ticket_type_id)` | Grupowanie przychodów po kategoriach biletów (`PU05`). |
| `idx_visits_status` | `visits (status)` | Szybkie odczyty aktywnych wizyt (`N02`). |
| `idx_visits_settled_at` | `visits (settled_at)` | Szybka agregacja dopłat w raporcie finansowym (`PU05`, `N02`). |
| `idx_passage_events_visit_occurred` | `passage_events (visit_id, occurred_at)` | Historia przejść i wyliczanie czasu pobytu podczas rozliczenia (`PU01`, `PU02`). |
| `idx_passage_events_zone_occurred` | `passage_events (zone_id, occurred_at)` | Analiza ruchu w strefach. |
| `idx_passage_events_band_occurred` | `passage_events (rfid_uid, occurred_at)` | Autoryzacja i diagnostyka przejść dla opaski (`N01`). |
| `idx_audit_logs_event_created` | `audit_logs (event_type, created_at)` | Filtrowanie dziennika zdarzeń po typie i czasie. |
| `idx_audit_logs_employee_id` | `audit_logs (employee_id)` | Śledzenie operacji pracownika (`N07`). |

### 4.4. Widoki (`VIEW`)

1. **`v_zone_occupancy`** — bieżący stan obłożenia aktywnych stref dla klienta i nadzoru (`PU12`, `F09`):
   * `id`, `name`, `current_occupancy`, `max_capacity`, `available_spots`, `occupancy_percentage`, `gate_status` (`AVAILABLE` / `FULL (LOCKED)`).
2. **`v_active_visits`** — aktywne i oczekujące na zwrot opaski wizyty dla stanowisk kasowych (`PU01`, `PU04`):
   * złączenie `visits`, `tickets` oraz `ticket_types` dla `visits.status <> 'CLOSED'` (z bezpośrednim `visits.rfid_uid`).

---

## 5. Macierz pokrycia przypadków użycia (`PU01`–`PU12`)

| Przypadek użycia | Aktor | Główne tabele / widoki | Operacje bazodanowe |
| :--- | :--- | :--- | :--- |
| **PU01** Rozliczenie pobytu klienta | Kasjer / Kierownik | `rfid_bands`, `visits`, `tickets`, `passage_events`, `audit_logs` | Odczyt aktywnej wizyty i czasu wejścia po `rfid_uid`, aktualizacja `visits.status = 'SETTLED'`, zapis `audit_logs` (`VISIT_SETTLED`). |
| **PU02** Naliczenie dopłaty za przekroczenie czasu | Wewnętrzny (`<<Extend>>` PU01) | `visits`, `tickets`, `zones`, `passage_events` | Obliczenie `overtime_minutes`, `overtime_surcharge` i `zone_surcharge` na podstawie snapshotu stawek i zapis w `visits`. |
| **PU03** Przypisanie biletu do opaski RFID | Kasjer / Kierownik | `rfid_bands`, `tickets`, `ticket_types`, `visits`, `audit_logs` | Weryfikacja `rfid_bands.status = 'FREE'`, transakcyjne utworzenie `visits`, zmiana statusu opaski na `ACTIVE`, zapis `audit_logs` (`BAND_ASSIGNED`). |
| **PU04** Zmiana statusu opaski na wolną | Kasjer / Kierownik | `rfid_bands`, `visits`, `audit_logs` | Weryfikacja rozliczenia (`visits.status = 'SETTLED'`), zamknięcie wizyty (`CLOSED`), zwolnienie opaski (`FREE`), zapis `audit_logs` (`BAND_RELEASED`). |
| **PU05** Generowanie raportu finansowego | Kierownik | `employees`, `tickets`, `ticket_types`, `visits`, `audit_logs` | Weryfikacja roli `MANAGER`, agregacja przychodów z biletów wg taryf oraz dopłat z przedziału `[from, to]`, zapis `audit_logs` (`FINANCIAL_REPORT_GENERATED`). |
| **PU06** Modyfikacja cennika biletów i stawek dopłat | Kierownik | `employees`, `ticket_types`, `zones`, `audit_logs` | Weryfikacja roli `MANAGER` i kwoty `> 0`, aktualizacja `ticket_types` / `zones.minute_rate`, zapis `audit_logs` (`PRICING_UPDATED`). |
| **PU07** Rejestracja wejścia do strefy | Bramka RFID | `rfid_bands`, `visits`, `tickets`, `ticket_type_zones`, `zones`, `passage_events` | Blokada wiersza `zones` (`FOR UPDATE`), sprawdzenie uprawnień i `current_occupancy < max_capacity`, inkrementacja licznika, ustawienie `visits.entered_at`, wpis `passage_events` (`ENTRY`, `is_accepted = true`). |
| **PU08** Rejestracja wyjścia ze strefy | Bramka RFID | `rfid_bands`, `visits`, `zones`, `passage_events` | Dekrementacja `zones.current_occupancy` (chroniona `CHECK >= 0`), wpis `passage_events` (`EXIT`, `is_accepted = true`). |
| **PU09** Zablokowanie przejścia przez bramkę | Wewnętrzny (`<<Extend>>` PU07) | `passage_events`, `zones` | Brak zmiany licznika w `zones`, zapis `passage_events` (`ENTRY`, `is_accepted = false`, `denial_reason`). |
| **PU10** Odczytanie identyfikatora opaski RFID | Wewnętrzny (`<<Include>>` PU03/07/08) | `rfid_bands` | Walidacja formatu/sumy kontrolnej UID i wyszukanie opaski bezpośrednio po PK `rfid_uid`. |
| **PU11** Zakup biletu przez Internet | Klient | `ticket_types`, `tickets`, `audit_logs` | Transakcyjny zapis anonimowego biletu z unikalnym `ticket_code` i snapshotem cen (`ONLINE`), rollback przy odrzuceniu płatności, zapis `audit_logs` (`TICKET_SOLD_ONLINE`); dane do faktury i e-maila przetwarzane wyłącznie poza bazą. |
| **PU12** Przeglądanie bieżącego obłożenia stref | Klient | `v_zone_occupancy` (`zones`) | Odczyt bieżącej liczby osób, limitu, wolnych miejsc, procentowego zajętości i statusu dostępności stref. |

---

## 6. Generowanie interaktywnego diagramu ERD (Liam)

Interaktywny diagram fizyczny (HTML/JS/CSS) generowany jest bezpośrednio ze schematu Drizzle (`backend/src/db/schema.ts`) przy użyciu narzędzia **Liam ERD** (`@liam-hq/cli`). Wygenerowane pliki trafiają do ignorowanego przez Git katalogu `backend/dist/erd`.

```bash
# 1. Wygeneruj interaktywny diagram ERD ze schematu Drizzle
bun run db:erd

# 2. Uruchom lokalny serwer HTTP, aby otworzyć diagram w przeglądarce
bun run db:erd:serve
```

> Wygenerowany katalog `backend/dist/erd` należy otwierać przez lokalny serwer HTTP (nie bezpośrednio przez `file://`).

