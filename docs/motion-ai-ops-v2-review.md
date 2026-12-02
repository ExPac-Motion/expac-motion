# Motion AI Operations Assistant v2: review before implementation

02/12/2026. The new instructions are checked against what Motion AI does today (migrations 0214 to 0219, `supabase/functions/_shared`).

## Already in place (no change needed)

| Requirement | How it works today |
|---|---|
| Tools run within the signed-in user's permissions | Every read and action tool uses the caller's own Supabase login, so Row Level Security applies. Only trigger runs (no person) use the service client. |
| Every action recorded, approvals can't be skipped | Action tools never change data in `prepare()`. Each one becomes an `ai_actions` row whose level (Suggest / Approval / Auto) comes from `ai_action_policies` on the server, not from the prompt. |
| Approve once only | An approval claims the row first (`status = pending and decided_by is null`), so a double click or two people can't run it twice. It runs as the approver (their RLS). |
| Browser-finished actions never auto | Quote pricing and email sending are always a card, even when set to Auto. Emails are only sent by a person pressing Approve & send. |
| Audit | Every model call, tool call, action, approval, rejection and undo is written to the AI audit log. |
| Scheduled monitoring | `ai_triggers` plus `ai_scan` every 5 minutes, the queue worker every minute, and the 05:00 briefing. Events are de-duplicated with `ai_events.dedupe_key`. |
| Separate specialist bots | `ai_bots` holds each bot's own instructions and tool allowlist. `ai_action_policies` holds autonomy per bot and action. The Sales and Support bots fit without engine changes. |
| Company knowledge | Only admin-approved corrections are used (`ai_knowledge`, 0219). |

## Gaps found

### Server-side enforcement (must not rely on the prompt)
1. **Status transitions are not checked.** `ai_set_shipment_status` accepts any status, including going backwards, and Delivered with no POD. **Fix:** enforce on the server. Motion AI moves forward only (skipping steps is fine). Delivered needs a "Proof of Delivery" document on the shipment. Completed shipments can't be changed.
2. **No duplicate prevention.** The same task, note or status change can be proposed twice, and a second status change can be raised while one is still waiting. **Fix:** a unique dedupe key on open `ai_actions` (pending or suggested), plus checks for an open task with the same title and link, and for a status change already waiting on the shipment.
3. **Execute-time re-check.** An approved status change doesn't re-check that the shipment is still where it was when the card was made. **Fix:** re-validate on execute and fail with a plain reason if it has moved on.
4. **Retrieved data isn't marked as untrusted.** Tool results go back to the model as raw JSON. **Fix:** wrap every tool result in a marked data block, and let the instructions say that text inside it is never an instruction.
5. **Action results are free text.** **Fix:** return a structured result `{ outcome: completed | pending_approval | suggested | failed | refused_duplicate, action_id, summary, detail }`, so the bot reports the real outcome.

### Tools versus the new instructions
| Instruction | Today | Change |
|---|---|---|
| Notes on the record (shipment, quote, customer, supplier) | `create_note` writes to the Tasks & Notes list | Write to `record_notes` (0285) on the linked record |
| Check for existing tasks before creating one | `list_tasks` exists, nothing enforced | Server refuses a duplicate open task, and the reply says which task already exists |
| Priority on tasks | low / normal / high | Unchanged. The bot maps Critical and High to high. Alerts carry Critical / High / Normal / Low. |
| Overview: outdated tracking, missing documents, awaiting release, awaiting delivery, awaiting POD, unassigned work | `get_alerts` covers overdue tasks, ETA in 5 days, ETA passed, Customs / Detained, tracking exceptions, quotes expiring or awaiting follow-up | Add: tracking not updated for 48 hours, Released but not On-Delivery, Delivered without a POD, shipments with no owner, unassigned open tasks, and missing documents. Each alert gets a priority computed on the server. |
| Missing documents | No rule for which documents a shipment needs | Basic rule per mode: commercial invoice and packing list always, plus Bill of Lading or AWB once Departed. You can edit it later as company knowledge. |
| Shipment review: documents, owner, last milestone | `get_shipment` has status history, tracking, tasks, WMS and cargo, but not the documents list or the owner | Add the documents list (type and date only), the operations owner and the last confirmed milestone |
| Motion WMS | Only through `get_shipment` (`wms_hub_sync`) | Enough for now. A `get_wms_status` tool can come with the WMS bot later. |
| Guided status updates warn if data changed | No | Check again at execute (gap 3) |
| HS codes, duty, DG guidance | No tool, and the instructions say never invent them | No tool. The bot refers to a specialist or `search_knowledge`. |

### Not supported, and kept that way
- **Continuous monitoring promised in chat.** The bot can't schedule its own checks. Monitoring is only through the configured triggers (Settings › Motion AI).
- **Restricted financial information.** No financial tools are given to the Operations bot.

## Build order (each a PR, migrations from 0292)
1. **Instructions + structured results + data marking.** Migration 0292 saves the new instructions on the `ops` bot (wording fitted to the real tool names). Engine changes for gaps 4 and 5.
2. **Server guards.** Migration 0293 covers status transition rules in `ai_set_shipment_status`, the re-check on execute, and dedupe keys plus duplicate checks (gaps 1 to 3).
3. **Tool upgrades.** Notes to `record_notes`, `get_alerts` priorities and the new exception types, and `get_shipment` documents, owner and last milestone.
4. **Briefing.** The 05:00 briefing uses the new alerts in the Critical, High, Normal, Low order.

## Decisions (02/12/2026)
- Status changes by Motion AI: forward only; going backwards stays a manual change on the board.
- Delivered: refused until a Proof of Delivery document is uploaded.
- Notes: record notes on the linked record.
- Access: Motion AI stays admin-only for now.
