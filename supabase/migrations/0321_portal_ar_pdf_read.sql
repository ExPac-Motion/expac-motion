-- 0321 · Customer portal: open invoice PDFs, also in "View portal as…"
--
-- The portal's PDF button failed with "Object not found" while an Admin
-- previewed a customer: in a preview the Admin has no staff permissions
-- (has_perm is false, 0169), and the customer rule (0261) only resolves the
-- previewed customer on GET requests, while opening a file is a storage
-- POST. Its check on ar_documents also ran under the caller's own RLS.
--
-- can_read_ar_pdf() decides it in one place, as the owner: the PDF of a
-- finalised document is readable by that document's customer (a client login
-- with Invoices on the portal) or by an Admin previewing that customer. It
-- only feeds a SELECT policy, so a preview still cannot write anything.
-- Staff with Accounting keep their own read policy (0259).

create or replace function public.can_read_ar_pdf(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.ar_documents d
     where d.pdf_path = p_name
       and d.status <> 'DRAFT'
       and d.customer_id = coalesce(
             (select p.client_id from public.profiles p
               where p.id = auth.uid() and p.role = 'client'
                 and coalesce(p.portal_permissions ->> 'invoices', 'true') <> 'false'),
             public.portal_preview_client()));
$$;
revoke execute on function public.can_read_ar_pdf(text) from public, anon;
grant execute on function public.can_read_ar_pdf(text) to authenticated;

drop policy if exists "ar documents customer read" on storage.objects;
create policy "ar documents customer read" on storage.objects
  for select to authenticated
  using (bucket_id = 'ar-documents' and public.can_read_ar_pdf(name));
