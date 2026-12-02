# Tasks, Notes and Notifications: design

Status: draft for review (02/12/2026). Part 1 of 2. Part 2 (workflows, triggers and mail to customers and suppliers) builds on the event table described here.

## 1. Goals

1. Every event in Motion reaches **the right person**, not the whole team.
2. Every piece of follow-up work is a **task with an owner and a due date**. Nothing is left "for someone".
3. People choose **how** they hear about things: in Motion, by email, as a desktop alert, or in a daily digest.
4. **Notes** live on the record they belong to, and can alert a colleague (@mention) or become a task.
5. It's measurable: what's overdue, who's overloaded, and how fast things get picked up.

## 2. Today (summary)

| Area | Today | Problem |
|---|---|---|
| Tasks | `ops_tasks`, created by hand or by about 25 database triggers | Automatic tasks have no assignee; no reminders; no "My tasks" view |
| Notes | Note type on `ops_tasks`, the shipment Notes column, shipment activity history, plus separate lead, accounting and vault notes | No single timeline per record; no @mentions |
| Notifications | Worked out in the browser from the last 30 days of data | Everyone sees everything; "read" is shared by the whole team; bell only, no email; no preferences |
| Other alerts | System health email, Motion AI briefing, customer milestone mails, Motion WMS mails | Separate mechanisms, not in the bell |

## 3. Building blocks

### 3.1 Events (one log of everything that happens)

New table `motion_events`, written by database triggers and RPCs, never by the browser:

| Column | Meaning |
|---|---|
| `type` | e.g. `quote.won`, `shipment.status_changed`, `task.assigned`, `note.mention`, `supplier.declined` |
| `record_kind`, `record_id` | What it's about (shipment, quote, lead, customer, supplier, invoice, receipt) |
| `job_id`, `client_id`, `actor_id` | For routing and display |
| `data` | Details (old and new status, amount, reason) |
| `created_at` | When |

Part 2 reads the same events to send customer and supplier mails, so there is one trigger point for everything.

### 3.2 Notifications (per person)

New table `notifications`: one row per **person** per event.

| Column | Meaning |
|---|---|
| `user_id` | Who it's for |
| `event_id` | The event behind it |
| `title`, `body`, `link` | What the bell shows and where a click goes |
| `priority` | `low`, `normal`, `high`, `urgent` |
| `read_at`, `archived_at` | **Per person** (replaces today's team-wide read state) |
| `emailed_at`, `pushed_at` | Delivery record |

A routing function decides who gets a row (section 4). The bell and Control Tower › Notifications read this table, live (Supabase Realtime), so a new notification appears without a refresh.

### 3.3 Tasks (existing `ops_tasks`, extended)

| Addition | Why |
|---|---|
| Every automatic task gets `assigned_to` by rule (section 5) | Nothing unowned |
| `department` | Fallback queue when there's no person, e.g. "Accounts" |
| `remind_at` | A reminder at a chosen time |
| `escalated_at` | Overdue escalation sent |
| `rule_key` | Which trigger made it (reporting, de-duplication) |
| `watchers` | People who want updates without owning it |

Task changes (assigned, re-assigned, done, commented, overdue) become events, so the owner and watchers are notified.

### 3.4 Notes (one timeline per record)

New table `record_notes`: note text, record kind and id, author, `mentions` (user ids), pinned flag, created and edited times.

- Every record page (shipment, quote, lead, customer, supplier) gets a **Notes** panel: newest first, pinned notes on top.
- **@name** mentions a colleague: they get a notification (and email, per their settings).
- **Turn into task:** one click creates a task linked to the same record, with the note as details.
- Existing notes (Tasks & Notes notes, shipment Notes column) are shown in the same timeline. Nothing is lost or moved without asking.

### 3.5 Shipment owner (new)

Shipments have no operations owner today. Add `jobs.ops_owner_id`:
- Set when the shipment is created: the person who created or accepted the quote, else the department default (section 5.2).
- Shown and changeable on the shipment header and as a column on Active Shipments.
- Used to route shipment events and tasks.

## 4. Routing: who hears about what

| Event | Goes to | Priority |
|---|---|---|
| New lead (web form, portal sign-up) | Lead's sales person, else Sales department | normal |
| Portal quote request, revision request | Customer's sales person, else Sales | high |
| Quote won / declined on the portal | Quote's sales person | normal |
| Shipment created | Shipment owner | normal |
| Shipment status changed | Shipment owner (watchers too) | low |
| ETA moved, delay reported | Shipment owner | high |
| ETA due within 5 days with clearance or delivery not arranged | Shipment owner | high |
| Customer request, upload or message on a shipment | Shipment owner | high |
| Customer general portal message | Customer's sales person | normal |
| Inbound email reply on a shipment | Shipment owner | normal |
| Supplier accepted | Shipment owner | low |
| Supplier declined | Shipment owner, plus Management | urgent |
| Supplier milestone, document, message | Shipment owner | normal |
| Supplier invoice submitted or queried | Accounts | normal |
| Customer invoice due, draft invoice waiting | Accounts | normal |
| Motion WMS receipt, release, exception | Shipment owner; exception also Management | normal / high |
| Customs file opened, release received | Shipment owner | normal |
| Task assigned to you, re-assigned, commented | Assignee (and watchers) | per task priority |
| Task due today | Assignee | normal |
| Task overdue | Assignee; after the escalation delay, their department's manager | high |
| @mention in a note | The person mentioned | normal |
| System health problem | Admins | urgent |

Rules live in one table (`notification_rules`: event type, who, priority, on/off), editable by an Admin in Settings, so routing changes don't need a code change.

## 5. Automatic tasks: owners and rules

### 5.1 Who owns an automatic task

| Task | Owner |
|---|---|
| Quote won: commercial invoice, book carrier, booking confirmation | Shipment owner |
| Web-form lead or enquiry | Sales person (round robin across the Sales department if none) |
| Revise quotation | Quote's sales person |
| Customer upload or request on a shipment | Shipment owner |
| Release request, pre-advice, service request (Motion WMS) | Warehouse person (department default) |
| Supplier declined, pick another supplier | Shipment owner |
| Supplier invoice, invoice due, draft invoice waiting | Accounts department default |
| Credit application, partner booking | Management / Sales default |

### 5.2 Department defaults

Settings › Notifications gets a **default person per department** (Management, Support, Sales, Accounts, BDR, plus Warehouse). Used whenever a rule has no specific person, and for escalations.

## 6. Delivery

| Channel | How |
|---|---|
| **In Motion (bell)** | Always. Live. Unread count on the bell; per-person read / archive |
| **Email, instant** | For `high` and `urgent` by default. Sent from notifications@send.expac.co.za, Aptos 11pt house style, one button to open the record |
| **Email, daily digest** | 07:00 weekdays: your tasks today, overdue tasks, and unread notifications from yesterday |
| **Desktop alert** | Browser notification while Motion is open (as the Inbox already does) |

### 6.1 Personal settings (Profile › Notifications)

A grid: each notification group (Sales, Shipments, Suppliers, Customers, Accounts, Warehouse, Tasks, Mentions, System) against each channel (Bell, Email now, Daily digest, Desktop). Sensible defaults per department; the bell can't be switched off for `urgent`.

Quiet hours: no instant emails between 18:00 and 07:00 (they roll into the digest), except `urgent`.

### 6.2 Reminders and escalation

- **Due time set:** reminder at that time (bell + desktop, email if the person wants).
- **Due today:** in the 07:00 digest.
- **Overdue:** a high-priority notification the morning after; after **2 working days** (Admin setting) it escalates to the department manager.

## 7. Screens

1. **Bell:** grouped by today / earlier, unread first, filter by group, "Mark all read", and per item: open, mark read, archive, make a task.
2. **Control Tower › Notifications:** full list with filters (group, priority, read state, date) and search.
3. **Control Tower › Tasks & Notes:** new "My tasks" view (default), "My team" for managers, and "Unassigned" queue; overdue counts per person.
4. **Record pages:** Notes panel with @mentions and "Turn into task"; owner and watchers on the shipment header.
5. **Settings › Notifications:** routing rules, department defaults, escalation delay, digest time.
6. **Profile › Notifications:** personal channel grid and quiet hours.

## 8. Build order (one PR each)

1. **Events and per-person notifications:** `motion_events`, `notifications`, routing function and rules table; bell and Notifications tab read the new table; per-person read state. Today's computed feed stays as a fallback until this is live.
2. **Owners:** `jobs.ops_owner_id`, department defaults, and every automatic task gets an assignee; "My tasks" and "Unassigned" views.
3. **Delivery:** instant email, desktop alerts, personal settings, quiet hours.
4. **Reminders, digest and escalation:** 07:00 digest, due-time reminders, overdue escalation (cron).
5. **Notes:** `record_notes`, Notes panel on record pages, @mentions, turn into task.
6. **Part 2:** customer and supplier triggers and mail formats, on the same events.

## 9. Decisions (agreed 02/12/2026)

1. **Shipment owner:** new `jobs.ops_owner_id`, set from whoever accepts the quote (else who created the shipment).
2. **Instant email:** only `high` and `urgent` by default; the rest goes to the bell and the digest.
3. **Digest:** 07:00 weekdays.
4. **Escalation:** after 2 working days, to the department manager. Each department gets a default person and a manager in Settings › Notifications.
5. **Warehouse:** its own department default person.
6. **Old notes:** shown in the new timeline, not moved.
