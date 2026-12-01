-- =====================================================================
-- 0264 Customer Network Group: "Partner" -> "Supplier Network"
-- =====================================================================
-- Follows the Supplier wording (0263): the customer record's Network Group
-- option "Partner" is now "Supplier Network". Existing customers that had
-- "Partner" are moved to the new value so they still show in the list.
--
-- Run in the Supabase SQL editor after 0263. Safe to re-run.
-- =====================================================================
update public.clients set network_group = 'Supplier Network' where network_group = 'Partner';
