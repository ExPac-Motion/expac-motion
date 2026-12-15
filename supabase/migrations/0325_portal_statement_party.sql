-- 0325 · Customer portal: the statement of account's header and footer
--
-- The printed statement (StatementPrintPage) shows the customer's billing
-- details beside the TO block (attention, contact number, email, payment
-- terms, credit limit) and ExPac's banking details in the footer. A portal
-- login can't read public.clients (it has client_me, without billing fields)
-- or accounting_settings (staff only, 0258).
--
-- portal_statement_party() returns just those fields for the customer the
-- portal is showing: the client login with Invoices on the portal, or the
-- customer an Admin is previewing. As can_read_ar_pdf (0321) it resolves
-- the preview directly, since an rpc is a POST and my_invoices_client_id()
-- only resolves a preview on GET requests. Nobody else gets a row. Read only.
--
-- Run in the Supabase SQL editor after 0324. Self-contained & idempotent.

create or replace function public.portal_statement_party()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'id', c.id,
           'company', c.company,
           'bill_to_name', c.bill_to_name,
           'contact', c.contact,
           'phone', c.phone,
           'email', c.email,
           'billing_email', c.billing_email,
           'address', c.address,
           'vat_no', c.vat_no,
           'payment_terms', c.payment_terms,
           'credit_limit', c.credit_limit,
           'billing_currency', c.billing_currency,
           'bank_details', (select s.bank_details from public.accounting_settings s where s.id = 1))
    from public.clients c
   where c.id = coalesce(
           (select p.client_id from public.profiles p
             where p.id = auth.uid() and p.role = 'client'
               and coalesce(p.portal_permissions ->> 'invoices', 'true') <> 'false'),
           public.portal_preview_client());
$$;
revoke execute on function public.portal_statement_party() from public, anon;
grant execute on function public.portal_statement_party() to authenticated;
