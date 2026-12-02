# Workflows, triggers and mail to customers and suppliers: design

Status: draft for review (02/12/2026). Part 2 of 2. Builds on part 1 (docs/tasks-notes-notifications-design.md): every trigger here is a `motion_events` row the database already writes, or a new one added the same way.

## 1. Goals

1. Customers and suppliers hear about the moments that matter **without anyone remembering to send it**.
2. Every mail looks like ExPac: one house layout, the milestone bar, clear facts, one button.
3. Nothing goes out by surprise: each trigger is **Off**, **Draft for approval** or **Send automatically**, set by an Admin.
4. Every mail sent is on the record (shipment Comms history), and replies land in the Inbox.

## 2. Today

### Customers

| Mail | How it goes | Trigger |
|---|---|---|
| Shipment update (milestone bar, live tracking button) | **Manual**, Shipment Comms panel; template per freight group (Settings › Shipment Comms) | Staff click Send; status change only opens the panel |
| Quotation | **Manual**, Quotation Comms | Staff |
| Motion WMS stages (received, checked, preparing, shipped) | **Automatic** from the browser | Warehouse action; per-customer switch (clients.wms_notify) |
| Invoices, statements | **Manual**, Accounting | Staff |
| Portal invitation / approval | Manual / on approval | Staff |
| Website enquiry | Team email only (no acknowledgement to the sender) | Web form |
| Lead follow-ups, campaigns | Automatic sequences (Sales CRM) | Lead workflow / schedule |

### Suppliers

| Mail | How it goes | Trigger |
|---|---|---|
| New shipment for you to accept | **Automatic** (0250), every 5 minutes | Shipment created with suppliers / supplier set |
| ETD / ETA / delivery date changed | **Paused since 0246** | Date change |
| Agent RFQ | Manual | Staff |
| Messages, invoice queries | In the Supplier Portal only | Staff |

## 3. Building blocks

### 3.1 Mail workflows (one row per trigger)

New table `mail_workflows`:

| Column | Meaning |
|---|---|
| `key` | e.g. `customer.departed`, `supplier.eta_changed` |
| `audience` | `customer`, `agent`, `transporter`, `clearing_agent`, `destination_agent` |
| `event_type` + `condition` | The `motion_events` type, plus a condition (e.g. status = Departed; ETA moved by 1 day or more) |
| `mode` | `off`, `draft` (goes to the Outbox for one-click approval), `auto` |
| `delay_minutes` | Wait before sending (e.g. 10), so a quick correction cancels it |
| `modes` | Freight modes it applies to (Air, Sea LCL, Sea FCL, Road, Courier) |
| `template_key` | Which template (section 3.3) |
| `attach` | Documents to attach (e.g. POD on Delivered, invoice PDF on invoice issued) |

### 3.2 The Outbox (Control Tower › Outbox)

Every triggered mail first becomes an **outbox item**: recipient(s), subject, rendered body, attachments, the shipment it's about, and status (`waiting`, `approved`, `sent`, `cancelled`, `failed`).

- `draft` workflows wait for a person: **Send**, **Edit then send**, or **Cancel**; bulk approve.
- `auto` workflows send after the delay unless someone cancels.
- The shipment owner gets a notification for drafts waiting (part 1).
- Sent mails appear in the shipment's Comms history; replies thread into the Inbox as today.

### 3.3 Templates

One template per workflow (and per freight group where wording differs), edited like Shipment Comms today, with the same `{{ merge.codes }}`. One shared layout:

1. ExPac logo (cdn.expac.co.za), Aptos 11pt.
2. **Milestone bar** (the signed-off Shipment Comms bar, Outlook-safe).
3. Short message ("Your shipment SEA160984 has departed Shanghai.").
4. **Facts table**: shipment no., your reference (PO), route, vessel / flight, ETD, ETA, containers / pieces, next step.
5. One button: **ExPac Live Tracking** (customer) or **Open in Supplier Portal** (supplier).
6. Signature of the **shipment owner** (part 1), reply-to their address.

Suppliers never see the customer's name or PO, as today.

### 3.4 Recipients

- **Customer:** the customer's main email, plus contacts ticked for "Shipment updates" or "Accounts" (new tick boxes on Customer › Contacts). A per-customer switch per group (Shipment updates, Warehouse, Accounts), like `wms_notify` today.
- **Supplier:** the supplier's email plus active Supplier Portal logins (as 0250 does).
- **Copy:** support@ in BCC, as today.

## 4. Trigger catalogue (proposed defaults)

### Customers

| Workflow | Trigger | Default |
|---|---|---|
| Booking confirmed | Status Booked / Vessel Booked / Flight Booked | Draft |
| Collected | Status Collected | Off |
| Received at Origin CFS | Status Received | Off |
| Departed | Status Departed (with vessel / flight, ETD, ETA) | Draft |
| ETA changed | ETA moves by 1 day or more after departure | Draft |
| Arrived | Status Arrived | Draft |
| Documents needed | Shipment missing commercial invoice / packing list, 3 days before ETD | Draft |
| Customs released | Status Released | Draft |
| Out for delivery | Status On-Delivery | Off |
| Delivered | Status Delivered, POD attached | Draft |
| Warehouse stages | Existing Motion WMS mails, moved onto workflows | Auto (as today) |
| Quotation updated | Any change to a quotation already sent; updated PDF attached | Draft |
| Quote expiring | 3 days before valid-until, quote still Sent | Draft |
| Invoice issued | Tax invoice finalised, PDF attached | Draft |
| Payment overdue | Invoice 7 days past due | Draft |
| Website enquiry received | Web form submitted (acknowledgement to the sender) | Auto |

### Suppliers

| Workflow | Audience | Trigger | Default |
|---|---|---|---|
| New shipment to accept | All | Assigned (existing 0250) | Auto (as today) |
| Reminder to accept | All | Still pending after 24 h | Auto |
| Booking details missing | Agent | No MBL / ETD 2 days after acceptance | Draft |
| Dates changed | All | ETD / ETA / delivery changed by ExPac | Draft |
| Documents needed | Agent | HBL / packing list missing 2 days before ETD | Draft |
| POD needed | Transporter, destination agent | Delivered without POD after 24 h | Auto |
| Invoice approved / queried / paid | All | Supplier invoice status change | Auto |
| RFQ reply reminder | Agent | No reply 1 day before the reply-by date | Auto |

## 5. Screens

1. **Settings › Workflows:** the catalogue as a table: on / draft / auto, delay, modes, attachments, edit template (with live preview on a real shipment).
2. **Control Tower › Outbox:** waiting drafts (approve, edit, cancel, bulk approve) and the sent log with delivery status.
3. **Customer › Contacts:** "Shipment updates" and "Accounts" ticks; customer switches per group.
4. **Shipment › Comms:** automatic mails listed with the manual ones.

## 6. Build order (one PR each)

1. **Engine:** `mail_workflows`, outbox table, the sender (database, Resend, house layout), Outbox screen, Settings › Workflows; first workflows: Departed, Arrived, Delivered.
2. **Customer catalogue:** the remaining customer workflows, contact ticks, customer switches; Motion WMS mails moved onto workflows.
3. **Supplier catalogue:** reminders, dates changed (replaces the paused 0246 alert), documents / POD needed, invoice status mails.
4. **Accounts mails:** invoice issued, payment overdue, quote expiring; website acknowledgement.

## 7. Decisions (agreed 02/12/2026)

1. **Customer mails start as Draft for approval**; each workflow can be switched to Auto once trusted.
2. **Sender:** the shipment owner's name, replies to them.
3. **Supplier date-change alerts** come back as Draft.
4. **Delay before an automatic send:** 10 minutes.
5. **Every quotation change** sends the customer the updated quotation (Draft, PDF attached): any change to a quotation already sent (route, mode, incoterm, cargo, dates, validity, routing / transit time, currency, price). One waiting draft per quotation; further changes refresh it.
