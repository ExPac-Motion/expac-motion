-- =====================================================================
-- 0294 Daily briefing in priority order (Operations v2, PR 4)
-- =====================================================================
-- The 05:00 briefing (trigger daily_briefing) now follows the prioritised
-- exception list from build_briefing / get_alerts (PR 3): Critical, High,
-- Normal, Low, each line with reference, customer, issue and the next
-- action. Approval cards only for a Critical item with no open task; the
-- server refuses duplicates (0293). Still editable in Settings › Motion AI.
--
-- Run in the Supabase SQL editor after 0293. Idempotent.
-- =====================================================================

update public.ai_triggers set instruction = $i$Prepare today's operations briefing for the ExPac team. Call build_briefing first; its "exceptions" list is already sorted by priority (critical, high, normal, low).
Lay it out as:
1. One headline line with the count per priority, for example "2 critical, 5 high, 9 normal, 3 low".
2. CRITICAL, then HIGH, then NORMAL, from "exceptions". One line each: shipment or quote number, customer, the issue, and the recommended next action. When many lines share a type, group them on one line (for example "Tracking not updated for 48 hours: SEA123456, AIR654321").
3. LOW as one short line of counts (no owner, unassigned tasks) unless there are only a few.
4. Arrivals in the next 5 days that are not already listed above.
5. Tasks due today.
6. New leads, enquiries and quotes since the last working day.
7. System, only if a check is failing.
Skip empty sections. Dates as dd/mm/yyyy. A possible risk is not a confirmed problem; say "check" rather than stating it as fact.
Create an approval card only for a CRITICAL item that has no open task on that shipment (check list_tasks for the shipment first). The system refuses duplicates. Otherwise just report.$i$,
       updated_at = now()
 where key = 'daily_briefing';

notify pgrst, 'reload schema';
