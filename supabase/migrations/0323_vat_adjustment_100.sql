-- 0323 · VAT adjustment (customs VAT) is 100% VAT
--
-- The ADJ code is used for the Customs VAT line (CU-02): the whole amount is
-- VAT, as on the quotation (a 100% VAT line). Until now ADJ was 0%, so the
-- amount landed in the invoice's Subtotal and the VAT total left it out.
--
-- A line at 100% or more is VAT only: line_net = 0, line_vat = the whole
-- amount (qty x unit price). Other lines are unchanged:
--   line_net = round(quantity x unit_price, 2)
--   line_vat = round(line_net x vat_rate / 100, 2)
--
-- Draft lines already on ADJ move to 100% and are summed again. Finalised
-- documents are not touched (they stay as issued).

update public.vat_codes set rate = 100 where code = 'ADJ';

create or replace function public.ar_lines_guard()
returns trigger language plpgsql as $$
declare
  st text;
  amt numeric;
begin
  select status into st from public.ar_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if st is not null and st <> 'DRAFT' and not public.ar_system() then
    raise exception 'This document is finalised; its lines cannot be changed.';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  amt := round(coalesce(new.quantity, 0) * coalesce(new.unit_price, 0), 2);
  if coalesce(new.vat_rate, 0) >= 100 then
    -- VAT-only line (customs VAT): the whole amount is VAT.
    new.line_net := 0;
    new.line_vat := amt;
  else
    new.line_net := amt;
    new.line_vat := round(amt * coalesce(new.vat_rate, 0) / 100, 2);
  end if;
  new.line_total := new.line_net + new.line_vat;
  return new;
end;
$$;

update public.ar_document_lines l
   set vat_rate = 100
  from public.ar_documents d
 where d.id = l.document_id
   and d.status = 'DRAFT'
   and l.vat_code = 'ADJ'
   and l.vat_rate < 100;
