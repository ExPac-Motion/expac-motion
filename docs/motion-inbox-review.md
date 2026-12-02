# Motion Inbox: review and build plan (02/12/2026)

The target is to run the working day in Motion, without switching to Outlook. The Inbox becomes **Motion Inbox**, its own module rather than a tab inside Sales CRM.

## Where it stands today

**Live data:**
- 1 mailbox (support@), with two-way sync to Outlook switched on.
- 10,460 emails stored.
- 1,018 emails received in the last 30 days, 262 of them (26%) linked to a shipment automatically.

| Area | Today |
|---|---|
| Location | Sales CRM › Inbox tab, one 3,500-line screen (InboxTab.tsx) |
| Mailboxes | Each login can connect its own mailbox (0227), but only support@ is connected. There are no **shared** mailboxes: a mailbox belongs to one login. |
| Sync | IMAP every minute, all folders, 365 days. Read, flag, archive, delete and move write back to Outlook. Sent mail is copied to the server. |
| Folders and views | Sorted by sender relationship: Customers, Leads, Suppliers & Agents, Internal, Other. Smart views: Unread, Needs reply, Today, Flagged, Linked to a shipment. Also Drafts, Sent, Archive, Snoozed, Trash and Spam, plus your own Outlook folders. |
| Compose | Rich editor, signature, attachments, Reply all, Cc/Bcc, templates, autosaved drafts, Forward, Alt+S to send. Support@ is CC'd on external mail. |
| Linking | Shipments only (`job_id`), found from a reference, container number, AWB or the thread. Customers, leads and suppliers are matched by sender address but not stored. Quotations are not linked. |
| On records | Customer, lead and supplier records show mail history by address (0191). The shipment page doesn't list its linked emails. |
| Team | None: no assignment, owner, internal notes or "who is handling this". |
| Follow-up | Snooze and Needs reply only. No "remind me if no reply", no scheduled send. |
| Rules | None. |
| Search | Subject, sender and snippet in the list. Server search exists, but bodies aren't indexed, so unopened mail text is hard to find. |
| Motion AI | Summary and draft reply, on request for one email. No automatic sorting, priority or extraction. |
| Attachments | Save to a shipment by hand. Extraction only via Motion AI's "Lead + quote from a document", outside the Inbox. |

**Why it feels hard to use:**
- It's buried in a CRM tab.
- The folders sort by *who sent it*, not by *what needs doing*.
- One person's mailbox stands in for the team.
- There is no notion of an email being "handled", or by whom.
- Links stop at shipments, and the AI waits to be asked.

## Gaps against the spec

| Spec item | Status |
|---|---|
| Multiple and shared departmental inboxes | **Missing** (personal mailboxes only) |
| Individual accounts and signatures | Partly (signatures exist, only support@ connected) |
| Auto-link to shipments, quotations, customers, suppliers | Partly (shipments only) |
| Threading and full history | Mostly (threads exist, records don't show everything) |
| Assignment, internal notes, collaboration | **Missing** |
| Follow-up reminders, snooze, scheduled send | Partly (snooze only) |
| Advanced search, folders, rules, filters | Partly (folders yes; no rules, weak search) |
| AI classification, summary, reply drafting | Partly (summary and draft on request) |
| Extraction from attachments | **Missing in the Inbox** (the engine exists in Motion AI) |
| Unanswered emails and outstanding requests | Partly (Needs reply view only) |

## Proposed build, one PR each

1. **Motion Inbox module and new layout.**
   - Own sidebar item and route `/inbox`, renamed Motion Inbox. Sales CRM no longer hosts it, and old links redirect.
   - Three panes:
     - **Left rail:** mailboxes, then smart views (Assigned to me, Unassigned, Needs reply, Follow-up due, Flagged), then folders.
     - **List:** clearer rows with linked-record chips and status.
     - **Reader:** a **context panel** for the linked shipment, quote or customer, with key facts and quick actions.
   - The 3,500-line screen is split into parts. Frontend only.
2. **Shared mailboxes and team work.**
   - Shared mailboxes with members (for example support@, accounts@, ops@). Each staff member connects their own.
   - Each conversation has an owner, a status (Open, Waiting, Done) and internal notes with @mentions.
   - Assignment sends a Motion notification.
3. **Linking everything.**
   - Conversations store customer, supplier, quotation and shipment links, matched automatically (quote numbers too) and editable by hand.
   - A Mail tab on the shipment and quote pages lists every linked conversation.
4. **Follow-up and scheduling.**
   - "Remind me if no reply in N days."
   - Follow-up due view and reminders through the notifications system.
   - Scheduled send, which reuses the Outbox cron.
5. **Search, rules and filters.**
   - Bodies are indexed at sync (full-text search).
   - Search filters: from, to, date, has attachment, linked record, mailbox, status.
   - Rules: when the sender, subject or body matches, then move, assign, link, label, mark done or auto-acknowledge. This includes the quote-request auto-acknowledgement you asked for earlier.
6. **Motion AI on arrival.**
   - Each incoming email is classified: quote request, booking instruction, shipment update, invoice or statement, rate sheet, query or complaint, marketing or spam.
   - Each email also gets a priority and a one-line summary, shown in the list.
   - An **Outstanding requests** view lists unanswered emails and asks still open, and it feeds the daily briefing.
   - Runs server-side with the same prompt-injection guard as the Operations bot.
7. **Attachment extraction.**
   - Commercial invoices, packing lists, shipment instructions and supplier rate sheets are read with the existing document engine.
   - Motion AI proposes approval cards: update shipment cargo and packing, create a lead and quote, or load agent rates (RFQ "Use these rates").
   - Nothing changes without approval.

Order: 1 first, since it fixes how the Inbox feels day to day. Then 2 and 3, which make it a team tool. Then 4 and 5, then 6 and 7, the AI layer.

## Decisions (02/12/2026)
- Motion Inbox gets its own sidebar item at `/inbox`; the old Sales CRM link redirects.
- support@ becomes a shared team mailbox, and staff can connect their own. More departmental addresses can be added later.
- Motion AI classifies and summarises every external email on arrival (internal, bulk and spam mail is skipped).
- Build order as above, starting with PR 1.
