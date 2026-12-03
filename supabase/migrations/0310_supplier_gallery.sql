-- 0310: Supplier Gallery. The Supplier Portal's Gallery (under Information
-- Hub) shows the images in Sales CRM › Media › Supplier Gallery, newest
-- first, so suppliers can see what ExPac does. Same pattern as 0144: the
-- images sit in the public mail-assets bucket, so only the list needs a
-- supplier-readable view. Not behind the compliance gate (marketing only).
-- Also corrects the Information Hub size labels after the 2026-12 updates.
--
-- Run in the Supabase SQL editor after 0309. Self-contained & idempotent.

create or replace view public.partner_gallery
with (security_barrier = true) as
select a.id, a.name, a.url, a.created_at
from public.media_assets a
where lower(trim(a.folder)) = 'supplier gallery'
  and (public.my_partner_kind() is not null or public.is_staff());
grant select on public.partner_gallery to authenticated;

-- Make sure the folder exists in Media (an empty folder survives a reload).
insert into public.media_folders (name)
select 'Supplier Gallery'
where not exists (select 1 from public.media_folders where lower(name) = 'supplier gallery');

update public.hub_items set meta = 'PDF · 17 pages · 9.7 MB'
 where file_url = '/hub/expac-motion-presentation.pdf';
update public.hub_items set meta = 'PDF · 24 pages · 7.8 MB'
 where file_url = '/hub/expac-motion-partner-portal-manual.pdf';

notify pgrst, 'reload schema';
