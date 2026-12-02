-- =====================================================================
-- 0291 Quotation mails send automatically
-- =====================================================================
-- The Outbox sender (functions/api/outbox-send) now sends quotation mails
-- without the PDF, with a "View your quotation" portal button. Switch the
-- two customer quotation workflows (Quotation updated, Quotation expiring)
-- from Draft to Auto. Quotes for a lead (no portal) still wait in the
-- Outbox for a manual send with the PDF.
--
-- Run in the Supabase SQL editor after 0290. Idempotent.
-- =====================================================================

update public.mail_workflows set mode = 'auto', updated_at = now()
 where key in ('customer.quote_changed', 'customer.quote_expiring') and mode <> 'auto';

notify pgrst, 'reload schema';
