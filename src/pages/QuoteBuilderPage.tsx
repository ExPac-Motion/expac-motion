import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuoteRevisions } from "../lib/portal";
import DateInput from "../components/DateInput";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import Modal from "../components/Modal";
import { ErrorNote, Loading, PageHeader } from "../components/common";
import { useToast } from "../components/Toast";
import {
  useAgents,
  useClearingAgents,
  useClients,
  useDestinationAgents,
  useCompanySettings,
  useLeads,
  useProfiles,
  usePartnerRateSheets,
  useQuote,
  useRateSheet,
  useTariffSheets,
  useTierMargins,
  useCan,
  useSaveQuote,
  useConfirmQuoteMode,
  useFinalizeCopiedQuote,
  useSaveSupplier,
  useSuppliers,
  useTransporters,
} from "../lib/hooks";
import { useCustomerConsignees } from "../lib/customers";
import { useQueryClient } from "@tanstack/react-query";
import { applyRfqRates, rfqSections } from "../lib/rfq";
import { getRfqRecipient, markRfqReplyUsed } from "../lib/rfqDb";
import { getInboxExtraction, markInboxExtraction } from "../lib/db";
import {
  autoQty,
  buyRate,
  chargeTotals,
  convertZar,
  groupByCategory,
  impliedMargin,
  insuranceAmount,
  CUSTOMS_DUTY_CODE,
  CUSTOMS_VAT_CODE,
  SERVICE_FEE_CODES,
  isLegacyClearanceFee,
  serviceFeePrefillZar,
  USD_TOTAL_CATEGORIES,
  usdTotals,
  lineTotal,
  lineBuyTotal,
  lineSellTotal,
  packingRow,
  packingTotals,
  resolveLines,
  sellFromBuy,
  sellInCur,
  volumetricFactor,
  type FxRates,
} from "../lib/calc";
import { catalogForCategory, catalogItem, itemCur } from "../lib/chargeCatalog";
import { carrierLabel, usesSeaLayout } from "../lib/docTemplates";
import { fetchZarRates } from "../lib/fx";
import { useAccountingSettings } from "../lib/accounting";
import {
  PARTNER_KINDS,
  PARTNER_LABEL,
  PARTNER_SECTIONS,
  codeSource,
  isSellOnlyCode,
  partnerIdKey,
  partnerRate,
  transportBands,
  transportCost,
  transportLabel,
  partnerSectionsForIncoterm,
  sectionsForIncoterm,
  sheetIdKey,
  worksheetGroups,
} from "../lib/tariff";
import { TierDot } from "./rates/TierSheetsPage";
import { LeadEditModal } from "./crm/LeadsPage";
import { useWmsReceipts } from "../lib/wms";
import { currencySymbol,
  AUTO_REFERENCE,
  formatDate,
  money,
  moneyCur,
  referencePrefix,
} from "../lib/format";
import PortCodeInput, { PortCodeList } from "../components/PortCodeInput";
import {
  CHARGE_CATEGORIES,
  CHARGE_UNITS,
  COMMODITIES,
  INCOTERM_CODES,
  INCOTERMS_ANY_MODE,
  INCOTERMS_SEA,
  LINE_CURRENCIES,
  QUOTE_MODES,
  PACKAGE_TYPES,
  packageTypeOf,
  RATE_TIERS,
  rateTier,
  STATUS_LABEL,
  STATUS_ORDER,
  WON_QUOTE_STATUSES,
  type ChargeCategory,
  type Commodity,
  type LineCurrency,
  type PackageType,
  type PackingItem,
  type Quote,
  type QuoteDraft,
  type QuoteLine,
  type PartnerKind,
  type PartnerRateSheet,
  type RateSheetItem,
  type RateTierId,
} from "../lib/types";
import { blankDraft, buildTierLines, newLine, newPackingItem } from "../lib/tierQuote";

function draftFromQuote(q: Quote): QuoteDraft {
  return {
    id: q.id,
    reference: q.reference,
    customer_reference: q.customer_reference ?? "",
    client_id: q.client_id ?? "",
    lead_id: q.lead_id ?? "",
    sales_person_id: q.sales_person_id ?? "",
    supplier_id: q.supplier_id ?? "",
    consignee_id: q.consignee_id ?? "",
    consignee_lead_id: q.consignee_lead_id ?? "",
    client_consignee_id: q.client_consignee_id ?? "",
    agent_id: q.agent_id ?? "",
    transporter_id: q.transporter_id ?? "",
    clearing_agent_id: q.clearing_agent_id ?? "",
    destination_agent_id: q.destination_agent_id ?? "",
    mode: q.mode,
    commodity: q.commodity ?? "",
    origin: q.origin ?? "",
    destination: q.destination ?? "",
    delivery_terms: q.delivery_terms ?? "",
    valid_until: q.valid_until ?? "",
    status: q.status,
    commercial_value: q.commercial_value != null ? String(q.commercial_value) : "",
    insurance_amount: q.insurance_amount != null ? String(q.insurance_amount) : "",
    vessel_name: q.vessel_name ?? "",
    voyage_no: q.voyage_no ?? "",
    package_type: q.package_type ?? "CTNS",
    routing: q.routing ?? "",
    transit_time: q.transit_time ?? "",
    mbl_no: q.mbl_no ?? "",
    hbl_no: q.hbl_no ?? "",
    container_no: q.container_no ?? "",
    seal_no: q.seal_no ?? "",
    container_type: q.container_type ?? "",
    etd: q.etd ?? "",
    eta: q.eta ?? "",
    provisional_delivery_date: q.provisional_delivery_date ?? "",
    incoterms: q.incoterms ?? "",
    mawb_no: q.mawb_no ?? "",
    hawb_no: q.hawb_no ?? "",
    flight_no: q.flight_no ?? "",
    flight_date: q.flight_date ?? "",
    carrier_name: q.carrier_name ?? "",
    shipping_line: q.shipping_line ?? "",
    fx_usd_zar: q.fx_usd_zar != null ? String(q.fx_usd_zar) : "0",
    fx_cny_zar: q.fx_cny_zar != null ? String(q.fx_cny_zar) : "0",
    fx_eur_zar: q.fx_eur_zar != null ? String(q.fx_eur_zar) : "0",
    fx_gbp_zar: q.fx_gbp_zar != null ? String(q.fx_gbp_zar) : "0",
    sell_currency: q.sell_currency ?? "",
    value_currency: q.value_currency ?? "ZAR",
    rate_tier: q.rate_tier ?? "silver",
    tariff_sheet_id: q.tariff_sheet_id ?? "",
    packing: (q.packing_list_items ?? []).map((p, i) => ({
      position: i,
      length_cm: p.length_cm ?? 0,
      width_cm: p.width_cm ?? 0,
      height_cm: p.height_cm ?? 0,
      actual_kg: p.actual_kg ?? 0,
      qty_pcs: p.qty_pcs ?? 0,
      qty_ctns: p.qty_ctns ?? 0,
      cbm: p.cbm ?? "",
    })),
    lines: q.quote_lines.map((l, i) => {
      const fx: FxRates = {
        usd: Number(q.fx_usd_zar) || 0,
        cny: Number(q.fx_cny_zar) || 0,
        eur: Number(q.fx_eur_zar) || 0,
        gbp: Number(q.fx_gbp_zar) || 0,
      };
      const cur = (l.cur as QuoteLine["cur"]) ?? "USD";
      let buy = Number(l.buy) || 0;
      const storedSell = Number(l.sell) || 0;
      const rate = buyRate(cur, fx);
      // Legacy sell-only line (no buy): treat the stored sell as the buy basis.
      if (buy <= 0 && storedSell > 0 && rate > 0) buy = storedSell / rate;
      const margin =
        Number(l.margin) || impliedMargin(buy, storedSell, cur, fx);
      // Heal legacy formula-style units on catalog-coded lines (e.g. an old
      // "1% on Total International Charges + R350" -> the code's standard unit).
      const storedUnit = l.unit ?? "";
      const catUnit = catalogItem(l.code ?? "", q.mode)?.unit;
      const unit =
        storedUnit && !CHARGE_UNITS.includes(storedUnit) && catUnit
          ? catUnit
          : storedUnit;
      // Sell-only service fees (IN-01 / FW-01 / DIS-01, and a CU-05 saved
      // while it was still sell-only, no buy, a typed sell): the stored
      // sell (R) is the source of truth. Buy / margin open at 0 (the cells stay
      // editable), never reconstructed from the sell, and any stray legacy
      // Buy value on the row is dropped.
      if (SERVICE_FEE_CODES.includes(l.code ?? "") || isLegacyClearanceFee(l)) {
        return {
          position: i,
          category: (l.category as ChargeCategory) ?? CHARGE_CATEGORIES[0],
          code: l.code ?? "",
          description: l.description ?? "",
          cur,
          unit,
          qty: l.qty ?? 1,
          qty_override: l.qty_override ?? false,
          fee_rate: l.fee_rate ?? null,
          buy: 0,
          margin: 0,
          vat_pct: l.vat_pct ?? 0,
          sell: Math.round(storedSell * 100) / 100,
        };
      }
      return {
        position: i,
        category: (l.category as ChargeCategory) ?? CHARGE_CATEGORIES[0],
        code: l.code ?? "",
        description: l.description ?? "",
        cur,
        unit,
        qty: l.qty ?? 0,
        qty_override: l.qty_override ?? false,
        fee_rate: l.fee_rate ?? null,
        buy,
        margin,
        vat_pct: l.vat_pct ?? 0,
        sell: sellFromBuy(buy, margin, cur, fx),
      };
    }),
  };
}

/** Added to every live exchange rate fetched with "Get live rates" -- the
 *  market rate is not the buying rate, and this covers currency movement
 *  between quoting and booking. */
/** Fallback when Settings › Accounting has no buffer saved (0258). */
const DEFAULT_LIVE_RATE_BUFFER_ZAR = 0.3;

export default function QuoteBuilderPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { toast, error } = useToast();
  const qc = useQueryClient();

  const clientsQ = useClients();
  const leadsQ = useLeads();
  const profilesQ = useProfiles();
  const suppliersQ = useSuppliers();
  const agentsQ = useAgents();
  const transportersQ = useTransporters();
  const destinationAgentsQ = useDestinationAgents();
  const clearingAgentsQ = useClearingAgents();
  const existingQ = useQuote(id);
  const wmsReceiptsQ = useWmsReceipts();
  const saveQuote = useSaveQuote();
  const confirmMode = useConfirmQuoteMode();
  const finalizeCopied = useFinalizeCopiedQuote();
  const saveSupplier = useSaveSupplier();
  const settingsQ = useCompanySettings();
  // The buffer added to live rates, set in Settings › Accounting (0258).
  const accountingQ = useAccountingSettings();
  const LIVE_RATE_BUFFER_ZAR = Number(accountingQ.data?.rate_buffer_zar ?? DEFAULT_LIVE_RATE_BUFFER_ZAR);
  const ratesQ = useRateSheet();

  const [draft, setDraft] = useState<QuoteDraft | null>(isEdit ? null : blankDraft());
  // Customer/Importer is a lead: its edit form, opened over the quote.
  const [editingLead, setEditingLead] = useState(false);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [fxLoading, setFxLoading] = useState(false);
  const [fxAsOf, setFxAsOf] = useState("");
  const [ratePickerFor, setRatePickerFor] = useState<ChargeCategory | null>(null);
  const [addingShipper, setAddingShipper] = useState(false);
  // The picked customer's own consignees (Customer → Consignees & Shippers).
  const consigneesQ = useCustomerConsignees(draft?.client_id || undefined);
  // Charge-line drag-reorder: the line being dragged and where it would land.
  const [dragLine, setDragLine] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<{ index: number; after: boolean } | null>(null);
  // Tier rate sheets (migration 0119) for the "Rate tier" / "Trade route" pick.
  const tariffQ = useTariffSheets();
  // Editable tier margins (0130): the Rate tier labels and Load rates use them.
  useTierMargins();
  // Tier / partner rates and buy-rate pickers need "rates" (0131; Admin always).
  const canRates = useCan()("rates");
  const [tierLoading, setTierLoading] = useState(false);
  // Each picked partner's own rate sheets, for its "Load rates" button.
  const partnerSheetsQ: Record<PartnerKind, ReturnType<typeof usePartnerRateSheets>> = {
    agent: usePartnerRateSheets("agent", canRates ? draft?.agent_id || null : null),
    clearing_agent: usePartnerRateSheets(
      "clearing_agent",
      canRates ? draft?.clearing_agent_id || null : null,
    ),
    transporter: usePartnerRateSheets("transporter", canRates ? draft?.transporter_id || null : null),
    destination_agent: usePartnerRateSheets(
      "destination_agent",
      canRates ? draft?.destination_agent_id || null : null,
    ),
  };
  const [pickedSheet, setPickedSheet] = useState<Partial<Record<PartnerKind, string>>>({});
  // Transport by area / distance: the row Load rates prices on, per partner.
  const [pickedBand, setPickedBand] = useState<Partial<Record<PartnerKind, string>>>({});

  // Adjust state when the loaded quote arrives (React-sanctioned set-state-in-render).
  if (isEdit && existingQ.data && loadedFor !== existingQ.data.id) {
    setLoadedFor(existingQ.data.id);
    setDraft(draftFromQuote(existingQ.data));
  }

  // Quote page › Agent rates › Use these rates (0241): ?rfqReply=<reply id>
  // loads that agent's rates as buy lines once the quote is in; saving
  // marks the reply Used (the others on the request Not used).
  const rfqReplyId = new URLSearchParams(useLocation().search).get("rfqReply");
  const rfqApplied = useRef<string | null>(null);
  const [rfqPendingUse, setRfqPendingUse] = useState<string | null>(null);
  useEffect(() => {
    if (!rfqReplyId || !draft || !existingQ.data || rfqApplied.current === rfqReplyId) return;
    rfqApplied.current = rfqReplyId;
    getRfqRecipient(rfqReplyId)
      .then((r) => {
        const kind = r.rfq.partner_kind;
        const pack = packingTotals(draft.packing, volumetricFactor(draft.mode));
        const res = applyRfqRates(draft.lines, r.quote_rfq_rates, {
          mode: draft.mode,
          pack,
          fx: fxOfDraft(draft),
          margin: rateTier(draft.rate_tier).margin,
          fallback: rfqSections(kind, draft.incoterms)[0] ?? "International Freight Charges",
        });
        setDraft((d) =>
          d
            ? {
                ...d,
                lines: res.lines,
                ...(r.partner_id ? { [partnerIdKey(kind)]: r.partner_id } : {}),
              }
            : d,
        );
        setRfqPendingUse(r.id);
        toast(
          `Loaded ${r.company || r.email}'s rates: ${res.replaced} replaced, ${res.added} added. Check the figures, then Save.`,
        );
      })
      .catch((e) => error(e instanceof Error ? e.message : "Could not load the agent's rates"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rfqReplyId, draft, existingQ.data]);

  // Motion Inbox (0301): ?inboxPacking=<reading id> replaces the packing with
  // the lines Motion AI read from an email's packing list, once the quote is
  // in. Nothing is saved until Save, which marks the Inbox card used.
  const inboxPackingId = new URLSearchParams(useLocation().search).get("inboxPacking");
  const inboxPackingApplied = useRef<string | null>(null);
  const [inboxPackingPending, setInboxPackingPending] = useState<string | null>(null);
  useEffect(() => {
    if (!inboxPackingId || !draft || !existingQ.data || inboxPackingApplied.current === inboxPackingId) return;
    inboxPackingApplied.current = inboxPackingId;
    getInboxExtraction(inboxPackingId)
      .then((x) => {
        type Line = { qty: number | null; length_cm: number | null; width_cm: number | null; height_cm: number | null; kg_each: number | null };
        const lines = ((x?.result?.packing as Line[] | undefined) ?? []).filter((p) => p.qty || p.kg_each || p.length_cm);
        if (!lines.length) {
          error("Motion AI found no packing lines in that email's attachments.");
          return;
        }
        const packing: PackingItem[] = lines.map((p, i) => ({
          position: i,
          length_cm: p.length_cm ?? 0,
          width_cm: p.width_cm ?? 0,
          height_cm: p.height_cm ?? 0,
          actual_kg: p.kg_each ?? 0,
          qty_pcs: 0,
          qty_ctns: p.qty ?? 1,
          cbm: "",
        }));
        setDraft((d) => (d ? { ...d, packing } : d));
        setInboxPackingPending(inboxPackingId);
        toast(`Packing from the email loaded: ${packing.length} line${packing.length === 1 ? "" : "s"}. Check the figures, then Save.`);
      })
      .catch((e) => error(e instanceof Error ? e.message : "Could not load the packing from the email"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxPackingId, draft, existingQ.data]);

  // Seed a brand-new quote's FX rates / incoterm from Settings > Quote Defaults,
  // once, as soon as they load, never touches an existing (edit) quote.
  // A new quote opened with { state: { prefill: { clientId | leadId } } }
  // (Inbox › Create quotation) starts on that customer / lead, same as
  // picking it: its rate tier and (lead) sales person come along. Once.
  const location = useLocation();
  const prefill = (location.state as { prefill?: { clientId?: string; leadId?: string } } | null)?.prefill;
  const prefillApplied = useRef(false);
  useEffect(() => {
    if (isEdit || prefillApplied.current || !prefill || !clientsQ.data || !leadsQ.data) return;
    const client = prefill.clientId ? clientsQ.data.find((c) => c.id === prefill.clientId) : null;
    const lead = prefill.leadId ? leadsQ.data.find((l) => l.id === prefill.leadId) : null;
    // A lead made a moment ago may not be in the cached list yet, wait for the refetch.
    if (!client && !lead && (clientsQ.isFetching || leadsQ.isFetching)) return;
    prefillApplied.current = true;
    if (!client && !lead) return;
    const tier: RateTierId = client?.rate_tier ?? "silver";
    setDraft((d) =>
      d
        ? {
            ...d,
            client_id: client?.id ?? "",
            lead_id: client ? "" : (lead?.id ?? ""),
            sales_person_id: lead?.sales_person_id || d.sales_person_id,
            rate_tier: tier,
            tariff_sheet_id: tier === d.rate_tier ? d.tariff_sheet_id : "",
          }
        : d,
    );
  }, [isEdit, prefill, clientsQ.data, leadsQ.data, clientsQ.isFetching, leadsQ.isFetching]);

  const defaultsApplied = useRef(false);
  useEffect(() => {
    if (isEdit || defaultsApplied.current || !settingsQ.data) return;
    defaultsApplied.current = true;
    const s = settingsQ.data;
    setDraft((d) =>
      d
        ? {
            ...d,
            fx_usd_zar: String(s.default_fx_usd_zar),
            fx_cny_zar: String(s.default_fx_cny_zar),
            fx_eur_zar: String(s.default_fx_eur_zar),
            incoterms: d.incoterms || s.default_incoterm,
          }
        : d,
    );
  }, [isEdit, settingsQ.data]);

  const fx = useMemo(
    () => ({
      usd: Number(draft?.fx_usd_zar) || 0,
      cny: Number(draft?.fx_cny_zar) || 0,
      eur: Number(draft?.fx_eur_zar) || 0,
      gbp: Number(draft?.fx_gbp_zar) || 0,
    }),
    [draft?.fx_usd_zar, draft?.fx_cny_zar, draft?.fx_eur_zar, draft?.fx_gbp_zar],
  );
  const vFactor = volumetricFactor(draft?.mode);
  const packTotals = useMemo(
    () => packingTotals(draft?.packing ?? [], vFactor),
    [draft?.packing, vFactor],
  );
  // Lines with code/unit-driven values resolved (KGS qty -> chargeable weight,
  // IN-01 -> insurance, FW-01 -> 2% of International Freight, min R350).
  const resolvedLines = useMemo(
    () =>
      resolveLines(draft?.lines ?? [], {
        mode: draft?.mode ?? "Air Freight (AIR)",
        fx,
        pack: packTotals,
        commercialValue: draft?.commercial_value ?? "",
      }),
    [draft?.lines, draft?.mode, fx, packTotals, draft?.commercial_value],
  );
  const totals = useMemo(
    () => chargeTotals(resolvedLines, fx),
    [resolvedLines, fx],
  );
  const sellCur = (draft?.sell_currency || null) as LineCurrency | null;
  const costOfSalesTarget = settingsQ.data?.cost_of_sales_target ?? 85;
  const costOfSalesRatio = totals.sell > 0 ? (totals.cost / totals.sell) * 100 : 0;
  const groups = useMemo(
    () => groupByCategory(resolvedLines),
    [resolvedLines],
  );

  if (isEdit && existingQ.isLoading) {
    return (
      <>
        <PageHeader eyebrow="Air / Sea / Road costing" title="Edit quotation" />
        <div className="panel">
          <Loading label="Loading quotation…" />
        </div>
      </>
    );
  }
  if (isEdit && existingQ.isError) {
    return (
      <>
        <PageHeader eyebrow="Air / Sea / Road costing" title="Edit quotation" />
        <div className="panel">
          <ErrorNote error={existingQ.error} />
        </div>
      </>
    );
  }
  if (!draft) return null;

  function set<K extends keyof QuoteDraft>(key: K, value: QuoteDraft[K]) {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  }

  // Mode change: re-prefix an auto-generated reference so it tracks the mode
  // (AIR/SEA/RDX/CX) while keeping the same 6-digit sequence. Runs for any
  // quote that hasn't been won yet (accepted/completed already has a job
  // carrying this same shipment number, that one's left alone once live).
  // A hand-typed reference is always left untouched.
  function setMode(mode: QuoteDraft["mode"]) {
    setDraft((d) => {
      if (!d) return d;
      const next = { ...d, mode };
      const ref = d.reference.trim();
      if (
        !WON_QUOTE_STATUSES.includes(d.status) &&
        AUTO_REFERENCE.test(ref)
      ) {
        next.reference = referencePrefix(mode) + ref.slice(-6);
      }
      return next;
    });
  }

  function fxOfDraft(d: QuoteDraft): FxRates {
    return {
      usd: Number(d.fx_usd_zar) || 0,
      cny: Number(d.fx_cny_zar) || 0,
      eur: Number(d.fx_eur_zar) || 0,
      gbp: Number(d.fx_gbp_zar) || 0,
    };
  }

  /** Turn on EUR / GBP for this quote with the Settings default rate, if it
   *  isn't already set (rate 0 = currency not in use). No-op otherwise. */
  function addCurrency(cur: string) {
    if (cur === "EUR" && Number(draft?.fx_eur_zar) <= 0) {
      setFx("fx_eur_zar", String(settingsQ.data?.default_fx_eur_zar || "20.00"));
    }
    if (cur === "GBP" && Number(draft?.fx_gbp_zar) <= 0) {
      setFx("fx_gbp_zar", String(settingsQ.data?.default_fx_gbp_zar || "24.00"));
    }
  }

  async function getLiveRates() {
    setFxLoading(true);
    try {
      const r = await fetchZarRates();
      // Live (market) rates are not the buying rate: add a fixed buffer to
      // each one to cover currency movement between quoting and booking.
      const buffered = (cur: string) =>
        (r.rate(cur) + LIVE_RATE_BUFFER_ZAR).toFixed(4);
      setFx("fx_usd_zar", buffered("USD"));
      setFx("fx_cny_zar", buffered("CNY"));
      setFx("fx_eur_zar", buffered("EUR"));
      // GBP only when this quote uses it (keeps the rate row tidy).
      if (Number(draft?.fx_gbp_zar) > 0) setFx("fx_gbp_zar", buffered("GBP"));
      setFxAsOf(r.asOf);
      toast(`Live rates applied (+R${LIVE_RATE_BUFFER_ZAR.toFixed(2)} buffer each)`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not fetch live rates");
    } finally {
      setFxLoading(false);
    }
  }

  // FX rate change: recompute every line's sell.
  function setFx(
    key: "fx_usd_zar" | "fx_cny_zar" | "fx_eur_zar" | "fx_gbp_zar",
    value: string,
  ) {
    setDraft((d) => {
      if (!d) return d;
      const next = { ...d, [key]: value };
      const fxNext = fxOfDraft(next);
      next.lines = d.lines.map((l) => ({
        ...l,
        sell: sellFromBuy(l.buy, l.margin, l.cur, fxNext),
      }));
      return next;
    });
  }

  function setPacking(index: number, field: keyof PackingItem, value: string) {
    setDraft((d) => {
      if (!d) return d;
      const packing = d.packing.map((p, i) =>
        i === index ? ({ ...p, [field]: value } as PackingItem) : p,
      );
      return { ...d, packing };
    });
  }
  function addPacking() {
    setDraft((d) =>
      d ? { ...d, packing: [...d.packing, newPackingItem(d.packing.length)] } : d,
    );
  }
  function removePacking(index: number) {
    setDraft((d) =>
      d ? { ...d, packing: d.packing.filter((_, i) => i !== index) } : d,
    );
  }

  function setLine(index: number, field: keyof QuoteLine, value: string) {
    const patch: Partial<QuoteLine> = { [field]: value };
    // A fresh unit means the qty goes back to being derived.
    if (field === "unit") patch.qty_override = false;
    setLineFields(index, patch);
  }

  function setLineFields(index: number, patch: Partial<QuoteLine>) {
    setDraft((d) => {
      if (!d) return d;
      const fxRates = fxOfDraft(d);
      const lines = d.lines.map((l, i) => {
        if (i !== index) return l;
        const merged = { ...l, ...patch } as QuoteLine;
        // Sell-only lines (service fees + Customs VAT) hold a typed sell (R),
        // never derive it from buy.
        const mergedCode = String(merged.code ?? "");
        const recompute =
          ("buy" in patch || "margin" in patch || "cur" in patch) &&
          !SERVICE_FEE_CODES.includes(mergedCode) &&
          mergedCode !== CUSTOMS_VAT_CODE &&
          mergedCode !== CUSTOMS_DUTY_CODE;
        if (recompute) {
          merged.sell = sellFromBuy(
            merged.buy,
            merged.margin,
            merged.cur,
            fxRates,
          );
        }
        return merged;
      });
      return { ...d, lines };
    });
  }

  function pickCode(index: number, code: string) {
    const item = catalogItem(code, draft?.mode);
    const patch: Partial<QuoteLine> = item
      ? {
          code,
          description: item.description,
          // Warehousing: USD on Ex-Works (origin), ZAR on Destination Handling (local).
          cur: itemCur(item, draft?.lines[index]?.category as ChargeCategory | undefined),
          unit: item.unit,
          qty_override: false,
        }
      : { code, qty_override: false };
    // Default VAT % carried by the code (OF-07 / DIS-01 / CU-05 = 15).
    if (item?.vat_pct != null) patch.vat_pct = item.vat_pct;
    // Service fee: no buy, pre-fill a suggested Sell (R), then all editable.
    if (SERVICE_FEE_CODES.includes(code)) {
      patch.buy = 0;
      patch.margin = 0;
      patch.qty = 1;
      const others = resolvedLines.filter((_, i) => i !== index);
      const prefill = serviceFeePrefillZar(
        code,
        others,
        fx,
        draft?.commercial_value,
      );
      patch.sell = prefill > 0 ? Number(prefill.toFixed(2)) : "";
    }
    // Customs Duty: sell-only disbursement, type the amount into Sell (R).
    // Billed to the client at cost (no margin) and always zero-rated for VAT.
    if (code === CUSTOMS_DUTY_CODE) {
      patch.buy = 0;
      patch.margin = 0;
      patch.qty = 1;
      patch.vat_pct = 0;
    }
    setLineFields(index, patch);
  }

  function addLine(category: ChargeCategory) {
    setDraft((d) =>
      d ? { ...d, lines: [...d.lines, newLine(category, d.lines.length)] } : d,
    );
  }

  function addLineFromRate(rate: RateSheetItem) {
    setDraft((d) => {
      if (!d) return d;
      const line: QuoteLine = {
        position: d.lines.length,
        category: rate.category,
        code: rate.code ?? "",
        description: rate.description,
        cur: rate.cur,
        unit: rate.unit ?? "",
        qty: 1,
        buy: rate.buy,
        margin: rate.margin,
        vat_pct: 0,
        sell: 0,
      };
      return { ...d, lines: [...d.lines, line] };
    });
  }

  /** Replace the charge lines with the picked tier rate sheet (0119): each
   *  code's buy follows the linked partner rate sheet (weight breaks picked
   *  by the chargeable weight) plus the tier margin; sell-only codes take the
   *  sheet's Sell (R). A partner already picked on the quote wins over the
   *  sheet's, their rate sheet for the same mode + route is used. */
  async function loadTierRates() {
    if (!draft) return;
    const sheet = (tariffQ.data ?? []).find((s) => s.id === draft.tariff_sheet_id);
    if (!sheet) return;
    const hasLines = draft.lines.some((l) => l.code || String(l.description ?? "").trim());
    if (
      hasLines &&
      !window.confirm(
        `Replace the current charge lines with the ${rateTier(sheet.tier).label} "${sheet.route}" rates?`,
      )
    )
      return;
    setTierLoading(true);
    try {
      const kg = packTotals.chargeable;
      // Same code Motion AI's quote drafts use (src/lib/tierQuote.ts).
      const { lines, partnerIds } = await buildTierLines({
        sheet,
        quotePartners: Object.fromEntries(PARTNER_KINDS.map((k) => [k, draft[partnerIdKey(k)] || ""])),
        incoterms: draft.incoterms,
        chargeableKg: kg,
        fx: fxOfDraft(draft),
      });
      if (lines.length === 0) {
        error("That tier sheet has no rates yet, fill it in on Rates & Tariff.");
        return;
      }
      setDraft((d) =>
        d
          ? {
              ...d,
              lines,
              rate_tier: sheet.tier,
              agent_id: partnerIds.agent,
              transporter_id: partnerIds.transporter,
              clearing_agent_id: partnerIds.clearing_agent,
              destination_agent_id: partnerIds.destination_agent,
            }
          : d,
      );
      toast(
        `Loaded ${lines.length} line${lines.length === 1 ? "" : "s"} from ${rateTier(sheet.tier).label} · ${sheet.route}${draft.incoterms ? ` (${draft.incoterms})` : ""}` +
          (kg > 0 ? "" : ", add the packing list, then load again to pick the right weight break"),
      );
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not load the tier rates");
    } finally {
      setTierLoading(false);
    }
  }

  /** The partner's rate sheets for the quote's mode. */
  function partnerSheets(kind: PartnerKind): PartnerRateSheet[] {
    if (!draft) return [];
    return (partnerSheetsQ[kind].data ?? []).filter(
      (s) => s.partner_id === draft[partnerIdKey(kind)] && s.mode === draft.mode,
    );
  }
  /** The sheet a partner's "Load rates" uses: the one picked, else the one the
   *  chosen tier sheet links (or its route), else the first. */
  function partnerSheet(kind: PartnerKind): PartnerRateSheet | null {
    const list = partnerSheets(kind);
    const tier = (tariffQ.data ?? []).find((s) => s.id === draft?.tariff_sheet_id);
    return (
      list.find((s) => s.id === pickedSheet[kind]) ??
      list.find((s) => tier && s.id === tier[sheetIdKey(kind)]) ??
      list.find((s) => tier && s.route.toLowerCase() === tier.route.toLowerCase()) ??
      list[0] ??
      null
    );
  }

  /** Fills this partner's sections (those the quote's incoterm covers) from
   *  its rate sheet: buy by the quote's chargeable weight, margin = the
   *  quote's Rate tier. Every other section's lines stay as they are. */
  function loadPartnerRates(kind: PartnerKind) {
    if (!draft) return;
    const sheet = partnerSheet(kind);
    if (!sheet) return;
    // The sections the quote's incoterm covers AND the sheet prices (an
    // agent's EXW sheet leaves the quote's FOB charges alone).
    const sheetSections = partnerSectionsForIncoterm(kind, sheet.incoterm);
    const sections = PARTNER_SECTIONS[kind].filter(
      (c) => sectionsForIncoterm(draft.incoterms).includes(c) && sheetSections.includes(c),
    );
    const kg = packTotals.chargeable;
    const fxRates = fxOfDraft(draft);
    const margin = rateTier(draft.rate_tier).margin;
    const fresh: QuoteLine[] = [];
    const seen = new Set<string>();
    for (const g of worksheetGroups(draft.mode))
      for (const item of g.items) {
        if (
          !sections.includes(g.category) ||
          codeSource(item.code, g.category) !== kind ||
          seen.has(item.code) ||
          isSellOnlyCode(item.code)
        )
          continue;
        const pLine = sheet.lines[item.code];
        const r = partnerRate(pLine, kg, { cbm: packTotals.totalCbm, band: pickedBand[kind] });
        if (!r) continue;
        seen.add(item.code);
        // A transport row is the whole cost for the shipment: one per shipment.
        const perShipmentUnit = ["KGS", "THC", "CBM", "W/M", "R/T", "PKGS"].includes(item.unit) ? "AWB" : item.unit;
        fresh.push({
          ...newLine(g.category, 0),
          code: item.code,
          description: r.perShipment ? `${item.description} · ${r.breakLabel}` : item.description,
          unit: r.perShipment ? perShipmentUnit : pLine?.unit ?? item.unit,
          qty: 1,
          vat_pct: item.vat_pct ?? 0,
          cur: r.cur,
          buy: r.buy,
          margin,
          sell: sellFromBuy(r.buy, margin, r.cur, fxRates),
        });
      }
    const who = `${PARTNER_LABEL[kind]} · ${sheet.route}`;
    if (fresh.length === 0) {
      error(
        `${who} has no rates for ${sections.join(" / ") || "this quote's incoterm"} yet.`,
      );
      return;
    }
    // This partner's lines: its codes in its sections (Destination Handling is
    // shared, the transporter's TR / WH lines vs the destination agent's rest).
    const owned = (l: QuoteLine) =>
      sections.includes(l.category as ChargeCategory) &&
      codeSource(String(l.code ?? ""), l.category as ChargeCategory) === kind;
    const replacing = draft.lines.some(
      (l) => owned(l) && (l.code || String(l.description ?? "").trim()),
    );
    if (
      replacing &&
      !window.confirm(`Replace the ${sections.join(" / ")} lines with the ${who} rates?`)
    )
      return;
    setDraft((d) => {
      if (!d) return d;
      const keep = d.lines.filter((l) => !owned(l));
      const lines = CHARGE_CATEGORIES.flatMap((c) => [
        ...keep.filter((l) => l.category === c),
        ...fresh.filter((l) => l.category === c),
      ]).map((l, i) => ({ ...l, position: i }));
      return { ...d, lines };
    });
    toast(
      `Loaded ${fresh.length} line${fresh.length === 1 ? "" : "s"} from ${who}` +
        (kg > 0 ? "" : ", add the packing list, then load again to pick the right weight break"),
    );
  }

  /** A partner field: its dropdown, plus (admin) its rate sheet + Load rates. */
  function partnerField(
    kind: PartnerKind,
    options: { id: string; company: string }[],
    placeholder: string,
  ) {
    if (!draft) return null;
    const key = partnerIdKey(kind);
    const list = partnerSheets(kind);
    const sheet = partnerSheet(kind);
    const select = (
      <select
        value={draft[key] ?? ""}
        onChange={(e) => set(key, e.target.value)}
      >
        <option value="">{placeholder}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.company}
          </option>
        ))}
      </select>
    );
    const sheetLabel = (s: PartnerRateSheet) =>
      `${s.route}${s.incoterm ? ` (${s.incoterm})` : ""}`;
    // Transport rates by area / distance on this sheet: pick the row.
    const bandLines = sheet ? Object.values(sheet.lines).filter((l) => transportBands(l).length > 0) : [];
    const bandNames = [...new Set(bandLines.flatMap((l) => transportBands(l).map((b) => b.label)))];
    const band = bandNames.includes(pickedBand[kind] ?? "") ? (pickedBand[kind] as string) : bandNames[0];
    const bandCost = (name: string) =>
      bandLines.reduce((sum, l) => {
        const b = transportBands(l).find((x) => x.label === name);
        return b ? sum + transportCost(b, packTotals.chargeable, packTotals.totalCbm) : sum;
      }, 0);
    const bandPicker =
      canRates && draft[key] && bandNames.length > 0 ? (
        <select
          className="hint-select"
          value={band}
          onChange={(e) => setPickedBand((p) => ({ ...p, [kind]: e.target.value }))}
          title={bandLines
            .map((l) => transportBands(l).find((b) => b.label === band))
            .filter(Boolean)
            .map((b) => transportLabel(b!))
            .join("; ")}
        >
          {bandNames.map((n) => (
            <option key={n} value={n}>
              Area / distance: {n}
              {packTotals.chargeable > 0 ? ` · ${bandLines[0].cur} ${bandCost(n).toFixed(2)}` : ""}
            </option>
          ))}
        </select>
      ) : null;
    return (
      <div className="field">
        <label>{PARTNER_LABEL[kind]} (internal only)</label>
        {canRates && draft[key] ? (
          <div style={{ display: "flex", gap: 8 }}>
            {select}
            <button
              type="button"
              className="btn outline"
              disabled={!sheet}
              title={sheet ? `Fill from ${sheetLabel(sheet)}` : `No ${draft.mode} rate sheet`}
              onClick={() => loadPartnerRates(kind)}
            >
              Load rates
            </button>
          </div>
        ) : (
          select
        )}
        {canRates && draft[key] && list.length > 1 ? (
          <select
            className="hint-select"
            value={sheet?.id ?? ""}
            onChange={(e) => setPickedSheet((p) => ({ ...p, [kind]: e.target.value }))}
            title="Rate sheet to load"
          >
            {list.map((s) => (
              <option key={s.id} value={s.id}>
                Rates: {sheetLabel(s)}
              </option>
            ))}
          </select>
        ) : (
          <span className="hint">
            Not shown on the customer quotation.
            {canRates && draft[key]
              ? sheet
                ? ` Rates: ${sheetLabel(sheet)}.`
                : ` No ${draft.mode} rate sheet yet.`
              : ""}
          </span>
        )}
        {bandPicker}
      </div>
    );
  }

  /** Drag-reorder a charge line: drop `from` before/after `to`. The saved
      position follows the array order, so this is all it takes to persist. */
  function moveLine(from: number, to: number, after: boolean) {
    if (from === to) return;
    setDraft((d) => {
      if (!d) return d;
      const lines = [...d.lines];
      const [moved] = lines.splice(from, 1);
      let at = to > from ? to - 1 : to;
      if (after) at += 1;
      lines.splice(at, 0, moved);
      return { ...d, lines };
    });
  }

  function removeLine(index: number) {
    setDraft((d) =>
      d ? { ...d, lines: d.lines.filter((_, i) => i !== index) } : d,
    );
  }

  async function onSave() {
    if (!draft) return;
    if (!draft.client_id && !draft.lead_id) {
      error("Please select a customer or lead");
      return;
    }
    if (!draft.reference.trim()) {
      error("Reference is required");
      return;
    }
    try {
      const savedId = await saveQuote.mutateAsync(draft);
      // A duplicated quote takes today's date on its first save.
      await finalizeCopied.mutateAsync(savedId);
      if (inboxPackingPending) {
        await markInboxExtraction(inboxPackingPending, "used", `Packing on ${draft.reference}`).catch(() => undefined);
        setInboxPackingPending(null);
      }
      if (rfqPendingUse) {
        await markRfqReplyUsed(rfqPendingUse).catch(() => undefined);
        setRfqPendingUse(null);
        void qc.invalidateQueries({ queryKey: ["quote_rfqs", savedId] });
        // Agent rates in: straight on to sending the quotation to the client.
        toast("Quotation saved with the agent's rates, send it to the client");
        navigate(`/quotes/${savedId}/view?comms=1`, { replace: true });
        return;
      }
      toast("Quotation saved");
      // Stay on the quotation until it's closed. A new one moves to its own
      // address, so the next Save updates it instead of making another.
      if (!isEdit) navigate(`/quotes/${savedId}`, { replace: true });
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save quotation");
    }
  }

  const clients = clientsQ.data ?? [];
  const tierRoutes = (tariffQ.data ?? []).filter(
    (s) => s.tier === draft.rate_tier && s.mode === draft.mode,
  );
  const unpromotedLeads = (leadsQ.data ?? []).filter((l) => !l.promoted_client_id);
  const editLead = editingLead && draft?.lead_id ? leadsQ.data?.find((l) => l.id === draft.lead_id) : undefined;
  const salesPeople = (profilesQ.data ?? []).filter(
    (p) => p.role === "admin" || p.role === "user",
  );
  const suppliers = suppliersQ.data ?? [];
  const agents = agentsQ.data ?? [];
  const transporters = transportersQ.data ?? [];
  const clearingAgents = clearingAgentsQ.data ?? [];
  const destinationAgents = destinationAgentsQ.data ?? [];

  return (
    <>
      <PageHeader
        eyebrow="Air / Sea / Road costing"
        title={isEdit ? "Edit Quotation" : "Generate a Quotation"}
        actions={
          <>
            <button
              className="btn outline"
              onClick={() => navigate(-1)}
              disabled={saveQuote.isPending}
            >
              {isEdit ? "Close" : "Cancel"}
            </button>
            {isEdit && draft.id && (
              <button
                className="btn outline"
                onClick={() =>
                  window.open(`/quotes/${draft.id}/print`, "_blank", "noopener")
                }
                title="Open the customer quotation document in a new tab"
              >
                Quotation Document
              </button>
            )}
            <button className="btn" onClick={onSave} disabled={saveQuote.isPending}>
              {saveQuote.isPending ? "Saving…" : "Save Quotation"}
            </button>
          </>
        }
      />

      <RevisionRequests quoteId={existingQ.data?.id} revisionNo={existingQ.data?.revision_no ?? 1} pending={!!existingQ.data?.revision_pending} />

      {/* Website "Not sure, please advise" (0178): the saved mode is only a
          placeholder. Picking another mode and saving clears it. */}
      {existingQ.data?.mode_to_advise && (
        <div className="panel portal-request-note mode-advise-note">
          <b>Client not sure of the mode, please advise.</b> The request came in as "Not sure", so{" "}
          <b>{existingQ.data.mode}</b> is only a placeholder. Pick the mode below and save, or{" "}
          <button
            type="button"
            className="btn btn-sm"
            disabled={confirmMode.isPending}
            onClick={() =>
              confirmMode.mutate(existingQ.data!.id, {
                onError: (e) => error(e instanceof Error ? e.message : "Could not keep the mode"),
              })
            }
          >
            Keep {existingQ.data.mode}
          </button>
        </div>
      )}

      {existingQ.data?.enquiry_notes && (
        <div className="panel portal-request-note enquiry-note">
          <b>Enquiry</b> <span className="muted small">internal, not on the quotation</span>
          <div>{existingQ.data.enquiry_notes}</div>
        </div>
      )}

      {/* Portal request, or a website quote request (0174: sender / receiver
          / ready date, no portal_requested_at). */}
      {(existingQ.data?.portal_requested_at ||
        existingQ.data?.request_pickup ||
        existingQ.data?.request_delivery ||
        existingQ.data?.request_ready_date) && (
        <div className="panel portal-request-note request-note-lines">
          {existingQ.data.portal_requested_at ? (
            <span>
              <b>Requested by the customer on the portal</b> · {formatDate(existingQ.data.portal_requested_at)}
              {existingQ.data.request_ready_date && <> · cargo ready {formatDate(existingQ.data.request_ready_date)}</>}
            </span>
          ) : (
            <span>
              <b>Requested on the website</b> · {formatDate(existingQ.data.created_at)}
              {existingQ.data.request_ready_date && <> · cargo ready {formatDate(existingQ.data.request_ready_date)}</>}
            </span>
          )}
          {existingQ.data.request_pickup && (
            <div>
              {existingQ.data.portal_requested_at ? "Collect from" : "Sender (collect from)"}: {existingQ.data.request_pickup}
            </div>
          )}
          {existingQ.data.request_delivery && (
            <div>
              {existingQ.data.portal_requested_at ? "Deliver to" : "Receiver (deliver to)"}: {existingQ.data.request_delivery}
            </div>
          )}
          {existingQ.data.request_notes && <div>Notes: {existingQ.data.request_notes}</div>}
          {existingQ.data.portal_decision && (
            <div>
              <b>Customer {existingQ.data.portal_decision}</b> on the portal {formatDate(existingQ.data.portal_decided_at)}
              {existingQ.data.portal_decline_reason ? `, "${existingQ.data.portal_decline_reason}"` : ""}
            </div>
          )}
          {(existingQ.data.wms_receipt_ids ?? []).length > 0 && (
            <div>
              <b>Ship from stock:</b>{" "}
              {(wmsReceiptsQ.data ?? [])
                .filter((x) => existingQ.data?.wms_receipt_ids?.includes(x.id))
                .map((x) => x.receipt_no + " (" + x.on_hand + " pcs in store)")
                .join(", ") || (existingQ.data.wms_receipt_ids ?? []).length + " warehouse receipt(s)"}
              . When this quote is won, the shipment is linked to these receipts.
            </div>
          )}
          <div className="hint">Complete it, add the charges and set the status to Quote Sent, it appears on the customer's portal to accept.</div>
        </div>
      )}

      <div className="panel">
        <div className="panel-head">
          <h2>Shipment Information</h2>
        </div>
        {/* Grouped into bands (2026-11-11): same fields and controls as the
            single grid they replaced, ordered by what ops fill in together. */}
        <div className="qb-band">
          <h3 className="qb-band-title">Quote</h3>
          <div className="grid4">
            <div className="field">
              <label>Shipment No</label>
              <input
                value={draft.reference}
                readOnly
                title="System-generated shipment number, set by the transport mode"
                style={{ background: "var(--paper)", cursor: "not-allowed" }}
              />
            </div>
            <div className="field">
              <label>Status</label>
              <select
                value={draft.status}
                onChange={(e) =>
                  set("status", e.target.value as QuoteDraft["status"])
                }
              >
                {STATUS_ORDER.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Valid Until</label>
              <DateInput
                value={draft.valid_until}
                onChange={(v) => set("valid_until", v)}
              />
            </div>
            <div className="field">
              <label>Sales Person</label>
              <select
                value={draft.sales_person_id}
                onChange={(e) => set("sales_person_id", e.target.value)}
              >
                <option value="">— unassigned —</option>
                {salesPeople.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name || "—"}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="qb-band">
          <h3 className="qb-band-title">Parties</h3>
          <div className="grid4">
            <div className="field">
              <label>
                Customer/Importer
                {/* Fix the name (or any detail) of the customer / lead on the quote. */}
                {draft.lead_id && leadsQ.data?.some((l) => l.id === draft.lead_id) ? (
                  <button
                    type="button"
                    className="link-btn field-label-action"
                    onClick={() => setEditingLead(true)}
                    title="Edit this lead (name, contact, email…) without leaving the quote"
                  >
                    ✎ Edit lead
                  </button>
                ) : draft.client_id ? (
                  <a
                    className="link-btn field-label-action"
                    href={`/clients/${draft.client_id}`}
                    target="_blank"
                    rel="noreferrer"
                    title="Open the customer record in a new tab to edit it; this quote stays open"
                  >
                    ✎ Edit customer
                  </a>
                ) : null}
              </label>
              <select
                value={draft.client_id ? `c:${draft.client_id}` : draft.lead_id ? `l:${draft.lead_id}` : ""}
                onChange={(e) => {
                  const [kind, id] = e.target.value.split(":");
                  const pickedLead = kind === "l" ? unpromotedLeads.find((l) => l.id === id) : null;
                  // The customer's rate tier (Silver for leads / by default).
                  const tier: RateTierId =
                    (kind === "c" ? clients.find((c) => c.id === id)?.rate_tier : null) ?? "silver";
                  setDraft((d) =>
                    d
                      ? {
                          ...d,
                          client_id: kind === "c" ? id : "",
                          lead_id: kind === "l" ? id : "",
                          // A consignee belongs to one customer, so a new customer clears it.
                          client_consignee_id:
                            kind === "c" && id === d.client_id ? d.client_consignee_id : "",
                          sales_person_id: pickedLead?.sales_person_id || d.sales_person_id,
                          rate_tier: tier,
                          tariff_sheet_id: tier === d.rate_tier ? d.tariff_sheet_id : "",
                        }
                      : d,
                  );
                }}
              >
                <option value="">Select customer</option>
                {clients.map((c) => (
                  <option key={c.id} value={`c:${c.id}`}>
                    {c.company}
                  </option>
                ))}
                {unpromotedLeads.length > 0 && (
                  <optgroup label="Leads (not yet a customer)">
                    {unpromotedLeads.map((l) => (
                      <option key={l.id} value={`l:${l.id}`}>
                        {l.company}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {clients.length === 0 && unpromotedLeads.length === 0 && (
                <span className="hint">
                  No customers or leads yet, add one on the Customers or Leads page
                  first.
                </span>
              )}
              {draft.lead_id && (
                <span className="hint">
                  Accepting this quote will automatically create a real customer
                  record for this lead.
                </span>
              )}
            </div>
            <div className="field">
              <label>Shipper/Exporter</label>
              <select
                value={draft.supplier_id}
                onChange={(e) => {
                  if (e.target.value === "__add__") {
                    setAddingShipper(true);
                    return;
                  }
                  set("supplier_id", e.target.value);
                }}
              >
                <option value="__add__">+ Add Shipper</option>
                <option value="">Select shipper</option>
                {/* Shippers belong to a customer (0142): this customer's own (all when none is picked yet). */}
                {suppliers
                  .filter((s) => !draft.client_id || s.client_id === draft.client_id || s.id === draft.supplier_id)
                  .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.company}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Consignee/Delivery Point</label>
              <select
                value={
                  draft.client_consignee_id
                    ? `k:${draft.client_consignee_id}`
                    : draft.consignee_id
                      ? `c:${draft.consignee_id}`
                      : draft.consignee_lead_id
                        ? `l:${draft.consignee_lead_id}`
                        : ""
                }
                onChange={(e) => {
                  const [kind, id] = e.target.value.split(":");
                  setDraft((d) =>
                    d
                      ? {
                          ...d,
                          client_consignee_id: kind === "k" ? id : "",
                          consignee_id: kind === "c" ? id : "",
                          consignee_lead_id: kind === "l" ? id : "",
                        }
                      : d,
                  );
                }}
              >
                <option value="">Same as Customer/Importer</option>
                {draft.client_id ? (
                  <>
                    {/* Only this customer's own consignees (Consignees & Shippers tab). */}
                    {(consigneesQ.data ?? []).map((c) => (
                      <option key={c.id} value={`k:${c.id}`}>
                        {c.company}
                      </option>
                    ))}
                    {/* An older quote's Customer/Lead consignee stays visible so it isn't lost. */}
                    {draft.consignee_id && (
                      <option value={`c:${draft.consignee_id}`}>
                        {clients.find((c) => c.id === draft.consignee_id)?.company ?? "Previous consignee"}
                      </option>
                    )}
                    {draft.consignee_lead_id && (
                      <option value={`l:${draft.consignee_lead_id}`}>
                        {unpromotedLeads.find((l) => l.id === draft.consignee_lead_id)?.company ??
                          "Previous consignee"}
                      </option>
                    )}
                  </>
                ) : (
                  <>
                    {clients.map((c) => (
                      <option key={c.id} value={`c:${c.id}`}>
                        {c.company}
                      </option>
                    ))}
                    {unpromotedLeads.length > 0 && (
                      <optgroup label="Leads (not yet a customer)">
                        {unpromotedLeads.map((l) => (
                          <option key={l.id} value={`l:${l.id}`}>
                            {l.company}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </>
                )}
              </select>
            </div>
            <div className="field">
              <label>Reference</label>
              <input
                value={draft.customer_reference}
                onChange={(e) => set("customer_reference", e.target.value)}
                placeholder="Customer reference / PO"
              />
            </div>
          </div>
        </div>
        <div className="qb-band">
          <h3 className="qb-band-title">Terms &amp; cargo</h3>
          <div className="grid4">
            <div className="field">
              <label>Mode</label>
              <select
                value={draft.mode}
                onChange={(e) => setMode(e.target.value as QuoteDraft["mode"])}
              >
                {QUOTE_MODES.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              {existingQ.data?.mode_to_advise && draft.mode === existingQ.data.mode && (
                <div className="hint mode-advise-hint">Client: not sure, please advise</div>
              )}
            </div>
            <div className="field">
              <label>Incoterms</label>
              <select
                value={draft.incoterms}
                onChange={(e) => set("incoterms", e.target.value)}
              >
                <option value="">— incoterms —</option>
                {draft.incoterms &&
                  !INCOTERM_CODES.includes(draft.incoterms) && (
                    <option value={draft.incoterms}>{draft.incoterms}</option>
                  )}
                <optgroup label="Any mode (incl. air)">
                  {INCOTERMS_ANY_MODE.map((i) => (
                    <option key={i.code} value={i.code}>
                      {i.code}, {i.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Sea / inland waterway">
                  {INCOTERMS_SEA.map((i) => (
                    <option key={i.code} value={i.code}>
                      {i.code}, {i.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
            <div className="field">
              <label>Delivery terms</label>
              <input
                value={draft.delivery_terms}
                onChange={(e) => set("delivery_terms", e.target.value)}
              />
            </div>
            <div className="field">
              <label>Commodity</label>
              <select
                value={draft.commodity}
                onChange={(e) => set("commodity", e.target.value)}
              >
                {!COMMODITIES.includes(draft.commodity as Commodity) && (
                  <option value={draft.commodity}>
                    {draft.commodity || "Select commodity"}
                  </option>
                )}
                {COMMODITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Commercial Value</label>
              <div className="value-currency-row">
                <input
                  type="number"
                  step="any"
                  value={draft.commercial_value}
                  onChange={(e) => set("commercial_value", e.target.value)}
                />
                <select
                  className="value-currency-select"
                  value={draft.value_currency}
                  onChange={(e) => set("value_currency", e.target.value)}
                  title="Currency the Commercial Value / Insurance Amount were captured in"
                >
                  {LINE_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label>Insurance Amount</label>
              <div className="value-currency-row">
                <input
                  type="number"
                  readOnly
                  tabIndex={-1}
                  value={insuranceAmount(draft.commercial_value).toFixed(2)}
                  title="0.50% of Commercial Value"
                />
                <span className="value-currency-badge">{draft.value_currency}</span>
              </div>
            </div>
            {/* Tier rate sheets (0119), admin-only, like Rates & Tariff */}
            {canRates && (
            <>
            <div className="field">
              <label>
                <TierDot tier={draft.rate_tier} />
                Rate tier
              </label>
              <select
                value={draft.rate_tier}
                onChange={(e) =>
                  setDraft((d) =>
                    d
                      ? { ...d, rate_tier: e.target.value as RateTierId, tariff_sheet_id: "" }
                      : d,
                  )
                }
              >
                {RATE_TIERS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} ({t.margin}%)
                  </option>
                ))}
              </select>
              <span className="hint">From the customer, change it for this quote if needed.</span>
            </div>
            <div className="field">
              <label>Trade route</label>
              <div style={{ display: "flex", gap: 8 }}>
                <select
                  value={draft.tariff_sheet_id}
                  onChange={(e) => set("tariff_sheet_id", e.target.value)}
                >
                  <option value="">
                    {tierRoutes.length
                      ? "— pick a trade route —"
                      : `No ${rateTier(draft.rate_tier).label} ${draft.mode} sheets yet`}
                  </option>
                  {tierRoutes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.route}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn outline"
                  disabled={!tierRoutes.some((s) => s.id === draft.tariff_sheet_id) || tierLoading}
                  onClick={loadTierRates}
                >
                  {tierLoading ? "Loading…" : "Load rates"}
                </button>
              </div>
              <span className="hint">Fills the charge lines from the tier rate sheet.</span>
            </div>
            </>
            )}
          </div>
        </div>
        <div className="qb-band">
          <h3 className="qb-band-title">Route &amp; dates</h3>
          <div className="grid5">
            <PortCodeList />
            <div className="field">
              <label>Origin/Port of Load</label>
              <PortCodeInput
                value={draft.origin}
                onChange={(v) => set("origin", v)}
                mode={draft.mode}
                placeholder="CNSHA, Shanghai, China"
                hint="Pick a UN/LOCODE, or type / paste an address for the nearest port."
              />
            </div>
            <div className="field">
              <label>Destination/Port of Discharge</label>
              <PortCodeInput
                value={draft.destination}
                onChange={(v) => set("destination", v)}
                mode={draft.mode}
                placeholder="ZADUR, Durban, South Africa"
                hint="Pick a UN/LOCODE, or type / paste an address for the nearest port."
              />
            </div>
            <div className="field">
              <label>ETD</label>
              <DateInput
                value={draft.etd}
                onChange={(v) => set("etd", v)}
              />
            </div>
            <div className="field">
              <label>ETA</label>
              <DateInput
                value={draft.eta}
                onChange={(v) => set("eta", v)}
              />
            </div>
            <div className="field">
              <label>Provisional Delivery Date</label>
              <DateInput
                value={draft.provisional_delivery_date}
                onChange={(v) => set("provisional_delivery_date", v)}
              />
            </div>
          </div>
        </div>
        <div className="qb-band">
          <h3 className="qb-band-title">Transport</h3>
          <div className="grid4">
            {/* Mode-specific fields, only the selected mode's fields are shown
                (same split as the shipment documents; Road uses Sea for now).
                Values typed under another mode are kept, just hidden. */}
            {usesSeaLayout(draft.mode) ? (
              <>
              <div className="field">
                <label>{carrierLabel(draft.mode)}</label>
                <input
                  value={draft.shipping_line}
                  onChange={(e) => set("shipping_line", e.target.value)}
                />
              </div>
              <div className="field">
                <label>Vessel Name</label>
                <input
                  value={draft.vessel_name}
                  onChange={(e) => set("vessel_name", e.target.value)}
                />
              </div>
              <div className="field">
                <label>Voyage No</label>
                <input
                  value={draft.voyage_no}
                  onChange={(e) => set("voyage_no", e.target.value)}
                />
              </div>
              <div className="field">
                <label>Container Number</label>
                <input
                  value={draft.container_no}
                  onChange={(e) => set("container_no", e.target.value)}
                />
              </div>
              <div className="field">
                <label>Seal Number</label>
                <input
                  value={draft.seal_no}
                  onChange={(e) => set("seal_no", e.target.value)}
                />
              </div>
              <div className="field">
                <label>Container Type</label>
                <input
                  value={draft.container_type}
                  onChange={(e) => set("container_type", e.target.value)}
                  placeholder="e.g. 1x 20GP, 2x 40HC"
                />
              </div>
              <div className="field">
                <label>MBL No</label>
                <input
                  value={draft.mbl_no}
                  onChange={(e) => set("mbl_no", e.target.value)}
                />
              </div>
              <div className="field">
                <label>HBL No</label>
                <input
                  value={draft.hbl_no}
                  onChange={(e) => set("hbl_no", e.target.value)}
                />
              </div>
              </>
            ) : (
              <>
              <div className="field">
                <label>Airline Name (internal only)</label>
                <input
                  value={draft.carrier_name}
                  onChange={(e) => set("carrier_name", e.target.value)}
                />
                <span className="hint">Not shown on the customer quotation.</span>
              </div>
              <div className="field">
                <label>Flight No</label>
                <input
                  value={draft.flight_no}
                  onChange={(e) => set("flight_no", e.target.value)}
                />
              </div>
              <div className="field">
                <label>Flight Date</label>
                <DateInput
                  value={draft.flight_date}
                  onChange={(v) => set("flight_date", v)}
                />
              </div>
              <div className="field">
                <label>Routing</label>
                <input
                  value={draft.routing}
                  onChange={(e) => set("routing", e.target.value)}
                  placeholder="e.g. CAN – DXB – JNB"
                />
              </div>
              <div className="field">
                <label>Transit Time</label>
                <input
                  value={draft.transit_time}
                  onChange={(e) => set("transit_time", e.target.value)}
                  placeholder="e.g. 3–5 days"
                />
              </div>
              <div className="field">
                <label>MAWB No</label>
                <input
                  value={draft.mawb_no}
                  onChange={(e) => set("mawb_no", e.target.value)}
                />
              </div>
              <div className="field">
                <label>HAWB No</label>
                <input
                  value={draft.hawb_no}
                  onChange={(e) => set("hawb_no", e.target.value)}
                />
              </div>
              </>
            )}
          </div>
        </div>
        <div className="qb-band">
          <h3 className="qb-band-title">Suppliers <span>internal only</span></h3>
          <div className="grid4">
            {/* Internal only / every mode */}
            {partnerField("agent", agents, "Select agent")}
            {partnerField("clearing_agent", clearingAgents, "Select clearing agent")}
            {partnerField("transporter", transporters, "Select transporter")}
            {partnerField("destination_agent", destinationAgents, "Select destination agent")}
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2>Packing List Information</h2>
            <p>
              Dimensions in cm. Volume (KGS) = CBM × {vFactor}
              {vFactor === 1000 ? " (Sea LCL: 1 CBM = 1 000 kg)" : ""}. Chargeable
              weight = greater of total actual and total volume weight.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <label style={{ display: "flex", gap: 6, alignItems: "center", margin: 0 }}>
              <span>Package type</span>
              <select
                value={draft.package_type ?? "CTNS"}
                onChange={(e) => setDraft((d) => (d ? { ...d, package_type: e.target.value as PackageType } : d))}
              >
                {PACKAGE_TYPES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn small outline" onClick={addPacking}>
              + Add package
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table className="packing-table">
            <colgroup>
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col className="pk-x" />
            </colgroup>
            <thead>
              <tr>
                <th>L<br />(cm)</th>
                <th>W<br />(cm)</th>
                <th>H<br />(cm)</th>
                <th>Act<br />(Kg)</th>
                <th>Qty<br />(Pcs)</th>
                <th>Qty<br />({packageTypeOf(draft.package_type).short})</th>
                <th>CBM<br />({packageTypeOf(draft.package_type).one})</th>
                <th>Volume<br />(Kg)</th>
                <th>Ttl<br />(Cbm)</th>
                <th>Ttl Act<br />(Kg)</th>
                <th>Ttl Vol<br />(Kg)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.packing.length === 0 ? (
                <tr>
                  <td colSpan={12} className="muted">
                    No packages. Click "Add package".
                  </td>
                </tr>
              ) : (
                draft.packing.map((p, i) => {
                  const r = packingRow(p, vFactor);
                  return (
                    <tr key={i}>
                      <td className="num">
                        <input
                          type="number"
                          step="any"
                          value={String(p.length_cm ?? "")}
                          onChange={(e) => setPacking(i, "length_cm", e.target.value)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="any"
                          value={String(p.width_cm ?? "")}
                          onChange={(e) => setPacking(i, "width_cm", e.target.value)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="any"
                          value={String(p.height_cm ?? "")}
                          onChange={(e) => setPacking(i, "height_cm", e.target.value)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="any"
                          value={String(p.actual_kg ?? "")}
                          onChange={(e) => setPacking(i, "actual_kg", e.target.value)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="any"
                          value={String(p.qty_pcs ?? "")}
                          title="Pieces, for information; totals use Qty (Ctns)"
                          onChange={(e) => setPacking(i, "qty_pcs", e.target.value)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="any"
                          value={String(p.qty_ctns ?? "")}
                          onChange={(e) => setPacking(i, "qty_ctns", e.target.value)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="any"
                          value={String(p.cbm ?? "")}
                          placeholder={(
                            ((Number(p.length_cm) || 0) *
                              (Number(p.width_cm) || 0) *
                              (Number(p.height_cm) || 0)) /
                            1_000_000
                          ).toFixed(2)}
                          title="Auto from L×W×H, type to override"
                          onChange={(e) => setPacking(i, "cbm", e.target.value)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          readOnly
                          tabIndex={-1}
                          value={r.volumeKg.toFixed(2)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          readOnly
                          tabIndex={-1}
                          value={r.totalCbm.toFixed(2)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          readOnly
                          tabIndex={-1}
                          value={r.totalActual.toFixed(2)}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          readOnly
                          tabIndex={-1}
                          value={r.totalVolume.toFixed(2)}
                        />
                      </td>
                      <td>
                        <button
                          className="btn ghost small"
                          onClick={() => removePacking(i)}
                          aria-label="Remove package"
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {draft.packing.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={4} style={{ textAlign: "right", fontWeight: 700 }}>
                    Totals
                  </td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {packTotals.pcs}
                  </td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {packTotals.qty}
                  </td>
                  <td className="num" />
                  <td className="num" />
                  <td className="num" style={{ fontWeight: 700 }}>
                    {packTotals.totalCbm.toFixed(2)}
                  </td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {packTotals.totalActual.toFixed(2)}
                  </td>
                  <td className="num" style={{ fontWeight: 700 }}>
                    {packTotals.totalVolume.toFixed(2)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        <div className="totals">
          <div className="t">
            <div className="label">Total Act (KGS)</div>
            <div className="val">{packTotals.totalActual.toFixed(2)}</div>
          </div>
          <div className="t">
            <div className="label">Volume (KGS)</div>
            <div className="val">{packTotals.totalVolume.toFixed(2)}</div>
          </div>
          <div className="t">
            <div className="label">Chg Vol (CBM)</div>
            <div className="val" style={{ color: "var(--green-dark)" }}>
              {packTotals.totalCbm.toFixed(2)}
            </div>
          </div>
          <div className="t">
            <div className="label">Chg Weight (KGS)</div>
            <div className="val" style={{ color: "var(--green-dark)" }}>
              {packTotals.chargeable.toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2>Charges</h2>
            <p>Buy cost stays internal, sell price is what your customer sees</p>
          </div>
        </div>

        <div className="fx-row">
          <div>
            <label>USD → ZAR</label>
            <input
              type="number"
              step="0.01"
              value={draft.fx_usd_zar}
              onChange={(e) => setFx("fx_usd_zar", e.target.value)}
            />
          </div>
          <div>
            <label>CNY → ZAR</label>
            <input
              type="number"
              step="0.01"
              value={draft.fx_cny_zar}
              onChange={(e) => setFx("fx_cny_zar", e.target.value)}
            />
          </div>
          {Number(draft.fx_eur_zar) > 0 && (
            <div>
              <label>EUR → ZAR</label>
              <input
                type="number"
                step="0.01"
                value={draft.fx_eur_zar}
                onChange={(e) => setFx("fx_eur_zar", e.target.value)}
              />
            </div>
          )}
          {Number(draft.fx_gbp_zar) > 0 && (
            <div>
              <label>GBP → ZAR</label>
              <input
                type="number"
                step="0.01"
                value={draft.fx_gbp_zar}
                onChange={(e) => setFx("fx_gbp_zar", e.target.value)}
              />
            </div>
          )}
          {(Number(draft.fx_eur_zar) <= 0 || Number(draft.fx_gbp_zar) <= 0) && (
            <select
              className="fx-add-currency"
              value=""
              title="Add another quoting currency"
              onChange={(e) => addCurrency(e.target.value)}
            >
              <option value="">+ Add currency</option>
              {Number(draft.fx_eur_zar) <= 0 && <option value="EUR">EUR</option>}
              {Number(draft.fx_gbp_zar) <= 0 && <option value="GBP">GBP (UK)</option>}
            </select>
          )}
          <button
            type="button"
            className="btn small outline"
            onClick={getLiveRates}
            disabled={fxLoading}
          >
            {fxLoading ? "Fetching…" : "Get live rates"}
          </button>
          <span className="hint">
            Sell (R) = Buy × (1 + Margin%) × the rate for the line's currency.
            Line totals are in ZAR.
            {fxAsOf &&
              ` Live rates as at ${fxAsOf}, plus R${LIVE_RATE_BUFFER_ZAR.toFixed(2)} each for currency movement.`}
          </span>
        </div>

        {groups.map((g) => (
          <div className="charge-group" key={g.category}>
            <div className="charge-group-head">
              <h3>{g.category.toUpperCase()}</h3>
              <div style={{ display: "flex", gap: 8 }}>
                {canRates && (
                <button
                  className="btn small outline"
                  onClick={() => setRatePickerFor(g.category)}
                >
                  From Rates
                </button>
                )}
                <button
                  className="btn small outline"
                  onClick={() => addLine(g.category)}
                >
                  + Add line
                </button>
              </div>
            </div>

            {g.lines.length === 0 ? (
              <p className="hint" style={{ padding: "4px 0 10px" }}>
                No charges in this section.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="charge-table has-drag">
                  <thead>
                    <tr>
                      <th className="c-drag" />
                      <th className="c-code">Code</th>
                      <th>Description</th>
                      <th className="c-cur">Cur</th>
                      <th className="c-unit">Unit</th>
                      <th className="num">Qty</th>
                      <th className="num">Buy</th>
                      <th className="num">Margin (%)</th>
                      <th className="num">VAT (%)</th>
                      <th className="num">Sell</th>
                      <th className="num">Sell (R)</th>
                      <th className="num">Total Buy</th>
                      <th className="num">Total Sell</th>
                      <th className="num">Line total (R)</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {g.lines.map(({ line: l, index: i }) => {
                      const autoQ = autoQty(l, draft.mode, packTotals);
                      const qtyDerived = autoQ != null && !l.qty_override;
                      // Sell-only lines, the figure is typed straight into
                      // Sell (R), with Buy / Margin / Sell / Total Buy
                      // dashed: service fees (IN-01 / FW-01 / DIS-01, and an
                      // older sell-only CU-05),
                      // Customs VAT (CU-02, whole amount is VAT) and Customs
                      // Duty (CU-03, a pass-through disbursement, zero-rated).
                      const code = String(l.code ?? "");
                      const isSellOnly =
                        SERVICE_FEE_CODES.includes(code) ||
                        isLegacyClearanceFee(l) ||
                        code === CUSTOMS_VAT_CODE ||
                        code === CUSTOMS_DUTY_CODE;
                      const isCustomsDuty = code === CUSTOMS_DUTY_CODE;
                      return (
                      <tr
                        key={i}
                        className={
                          dragLine === i
                            ? "is-dragging"
                            : dropAt?.index === i
                              ? dropAt.after
                                ? "drop-after"
                                : "drop-before"
                              : undefined
                        }
                        onDragOver={(e) => {
                          // Only within the same section, a line's category
                          // decides which group it prints under.
                          if (
                            dragLine == null ||
                            draft.lines[dragLine]?.category !== l.category
                          )
                            return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          const r = e.currentTarget.getBoundingClientRect();
                          const after = e.clientY > r.top + r.height / 2;
                          if (dropAt?.index !== i || dropAt.after !== after)
                            setDropAt({ index: i, after });
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragLine != null && dropAt)
                            moveLine(dragLine, dropAt.index, dropAt.after);
                          setDragLine(null);
                          setDropAt(null);
                        }}
                      >
                        <td
                          className="c-drag"
                          draggable
                          title="Drag to move this line up or down"
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", String(i));
                            const row = e.currentTarget.parentElement;
                            if (row) e.dataTransfer.setDragImage(row, 12, 16);
                            setDragLine(i);
                          }}
                          onDragEnd={() => {
                            setDragLine(null);
                            setDropAt(null);
                          }}
                        >
                          ⠿
                        </td>
                        <td className="c-code">
                          <select
                            value={String(l.code ?? "")}
                            onChange={(e) => pickCode(i, e.target.value)}
                          >
                            <option value="">— code —</option>
                            {catalogForCategory(g.category, draft.mode).map((c) => (
                              <option key={c.code} value={c.code}>
                                {c.code}
                              </option>
                            ))}
                            {l.code &&
                              !catalogForCategory(g.category, draft.mode).some(
                                (c) => c.code === l.code,
                              ) && <option value={l.code}>{l.code}</option>}
                          </select>
                        </td>
                        <td>
                          <input
                            value={String(l.description ?? "")}
                            onChange={(e) =>
                              setLine(i, "description", e.target.value)
                            }
                            placeholder="Charge description"
                            title={
                              catalogItem(String(l.code ?? ""), draft.mode)
                                ? "Pre-filled from the code, edit if you need to"
                                : undefined
                            }
                          />
                        </td>
                        <td className="c-cur">
                          <select
                            value={l.cur}
                            onChange={(e) => setLine(i, "cur", e.target.value)}
                          >
                            {LINE_CURRENCIES.map((c) => (
                              <option key={c}>{c}</option>
                            ))}
                          </select>
                        </td>
                        <td className="c-unit">
                          <select
                            value={String(l.unit ?? "")}
                            onChange={(e) => setLine(i, "unit", e.target.value)}
                          >
                            <option value="">— unit —</option>
                            {CHARGE_UNITS.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                            {l.unit &&
                              !CHARGE_UNITS.includes(String(l.unit)) && (
                                <option value={String(l.unit)}>
                                  {String(l.unit)}
                                </option>
                              )}
                          </select>
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            step="any"
                            className={qtyDerived ? "qty-derived" : undefined}
                            value={
                              qtyDerived
                                ? (autoQ ?? 0).toFixed(2)
                                : String(draft.lines[i]?.qty ?? "")
                            }
                            onChange={(e) =>
                              setLineFields(i, {
                                qty: e.target.value,
                                qty_override: true,
                              })
                            }
                            title={
                              qtyDerived
                                ? "Auto from the Packing List for this unit, type to override"
                                : l.qty_override
                                  ? "Manually set, clear or change the unit to go back to auto"
                                  : undefined
                            }
                          />
                        </td>
                        <td className="num">
                          {isSellOnly ? (
                            <input
                              type="number"
                              readOnly
                              tabIndex={-1}
                              value=""
                              placeholder="—"
                              title="Sell-only line, no buy cost, priced only in Sell (R)"
                            />
                          ) : (
                            <input
                              type="number"
                              step="any"
                              value={String(l.buy ?? "")}
                              onChange={(e) => setLine(i, "buy", e.target.value)}
                            />
                          )}
                        </td>
                        <td className="num">
                          {isSellOnly ? (
                            <input
                              type="number"
                              readOnly
                              tabIndex={-1}
                              value=""
                              placeholder="—"
                              title="Sell-only line, no markup, priced only in Sell (R)"
                            />
                          ) : (
                            <input
                              type="number"
                              step="any"
                              value={String(l.margin ?? "")}
                              onChange={(e) => setLine(i, "margin", e.target.value)}
                            />
                          )}
                        </td>
                        <td className="num">
                          {isCustomsDuty ? (
                            <input
                              type="number"
                              readOnly
                              tabIndex={-1}
                              value="0"
                              title="Customs Duty is always zero-rated for VAT"
                            />
                          ) : (
                            <input
                              type="number"
                              step="any"
                              value={String(l.vat_pct ?? "")}
                              onChange={(e) =>
                                setLine(i, "vat_pct", e.target.value)
                              }
                              title="VAT % on this line's ZAR total (0 = zero-rated)"
                            />
                          )}
                        </td>
                        <td className="num">
                          {isSellOnly ? (
                            <input
                              type="number"
                              readOnly
                              tabIndex={-1}
                              value=""
                              placeholder="—"
                              title="Sell-only line, priced directly in Sell (R)"
                            />
                          ) : (
                            <input
                              type="number"
                              readOnly
                              value={sellInCur(l.buy, l.margin).toFixed(2)}
                              title={`Buy + margin, in ${l.cur} (before ZAR conversion)`}
                              tabIndex={-1}
                            />
                          )}
                        </td>
                        <td className="num">
                          {isSellOnly ? (
                            <input
                              type="number"
                              step="any"
                              value={String(draft.lines[i]?.sell ?? "")}
                              placeholder="0"
                              onChange={(e) =>
                                setLineFields(i, { sell: e.target.value })
                              }
                              title="Sell-only line, type the Sell (R) amount"
                            />
                          ) : (
                            <input
                              type="number"
                              readOnly
                              value={(Number(l.sell) || 0).toFixed(2)}
                              title="Sell, in the line's currency, before ZAR conversion"
                              tabIndex={-1}
                            />
                          )}
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            readOnly
                            value={isSellOnly ? "" : lineBuyTotal(l).toFixed(2)}
                            placeholder={isSellOnly ? "—" : undefined}
                            title={
                              isSellOnly
                                ? "Sell-only line, no buy cost"
                                : `Qty × Buy in ${l.cur}, foreign purchase total`
                            }
                            tabIndex={-1}
                          />
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            readOnly
                            value={isSellOnly ? "" : lineSellTotal(l).toFixed(2)}
                            placeholder={isSellOnly ? "—" : undefined}
                            title={
                              isSellOnly
                                ? "Sell-only line, priced directly in ZAR"
                                : `Qty × Sell in ${l.cur}, foreign sell total, before ZAR conversion`
                            }
                            tabIndex={-1}
                          />
                        </td>
                        <td
                          className="num"
                          style={{ textAlign: "right", fontWeight: 700 }}
                        >
                          {money(lineTotal(l))}
                        </td>
                        <td>
                          <button
                            className="btn ghost small"
                            onClick={() => removeLine(i)}
                            aria-label="Remove line"
                          >
                            ✕
                          </button>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {g.lines.length > 0 && USD_TOTAL_CATEGORIES.includes(g.category) && (() => {
              const usd = usdTotals(g.lines.map((x) => x.line), fx);
              return (
                <div className="charge-group-subtotal">
                  Total Buy ($):&nbsp;<strong>{moneyCur(usd.buy, "USD")}</strong>
                  &nbsp;·&nbsp;Total Sell ($):&nbsp;<strong>{moneyCur(usd.sell, "USD")}</strong>
                </div>
              );
            })()}

            {g.lines.length > 0 && (
              <div className="charge-group-subtotal">
                {USD_TOTAL_CATEGORIES.includes(g.category)
                  ? "Section ZAR subtotal"
                  : "Section subtotal"}
                :&nbsp;<strong>{money(g.subtotal)}</strong>
                {g.vat > 0 && (
                  <>
                    &nbsp;·&nbsp;VAT:&nbsp;<strong>{money(g.vat)}</strong>
                    &nbsp;·&nbsp;Incl. VAT:&nbsp;<strong>{money(g.subtotalIncl)}</strong>
                  </>
                )}
              </div>
            )}
          </div>
        ))}

        <div className="sell-currency-row">
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input
              type="checkbox"
              checked={!!draft.sell_currency}
              onChange={(e) =>
                set("sell_currency", e.target.checked ? "USD" : "")
              }
            />
            Quote &amp; invoice customer totals in a foreign currency
          </label>
          {draft.sell_currency && (
            <select
              value={draft.sell_currency}
              onChange={(e) => {
                set("sell_currency", e.target.value);
                addCurrency(e.target.value);
              }}
            >
              {LINE_CURRENCIES.filter((c) => c !== "ZAR").map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
          <span className="hint">
            Uses this quote's own {draft.sell_currency || "…"} → ZAR rate above.
            Internal cost / margin stay in ZAR.
          </span>
        </div>
        <div className="totals">
          <div className="t">
            <div className="label">Internal cost (R)</div>
            <div className="val">{money(totals.cost)}</div>
          </div>
          <div className="t">
            <div className="label">Gross profit</div>
            <div className="val">{money(totals.gp)}</div>
          </div>
          <div className="t">
            <div className="label">Margin</div>
            <div className="val">{totals.margin.toFixed(1)}%</div>
          </div>
          <div className="t">
            <div className="label">Cost of Sales Ratio</div>
            <div
              className="val"
              style={{
                color:
                  costOfSalesRatio <= costOfSalesTarget
                    ? "var(--green-dark)"
                    : "var(--orange)",
              }}
              title={`Cost ÷ Customer total excl. VAT · target ≤ ${costOfSalesTarget}%`}
            >
              {costOfSalesRatio.toFixed(1)}%
            </div>
          </div>
          <div className="t">
            <div className="label">Customer total (excl. VAT)</div>
            <div className="val">
              {sellCur
                ? moneyCur(convertZar(totals.sell, sellCur, fx), sellCur)
                : money(totals.sell)}
            </div>
          </div>
          <div className="t">
            <div className="label">VAT</div>
            <div className="val">
              {sellCur
                ? moneyCur(convertZar(totals.vat, sellCur, fx), sellCur)
                : money(totals.vat)}
            </div>
          </div>
          <div className="t">
            <div className="label">Customer total (incl. VAT)</div>
            <div className="val" style={{ color: "var(--green-dark)" }}>
              {sellCur
                ? moneyCur(convertZar(totals.sellIncl, sellCur, fx), sellCur)
                : money(totals.sellIncl)}
            </div>
          </div>
        </div>
      </div>

      {ratePickerFor && (
        <RatePickerModal
          category={ratePickerFor}
          mode={draft.mode}
          rates={ratesQ.data ?? []}
          onPick={(rate) => {
            addLineFromRate(rate);
            setRatePickerFor(null);
          }}
          onClose={() => setRatePickerFor(null)}
        />
      )}

      {addingShipper && (
        <AddShipperModal
          busy={saveSupplier.isPending}
          onSave={async (company, contact, email, phone) => {
            try {
              const created = await saveSupplier.mutateAsync({
                values: { company, contact, email, phone, client_id: draft.client_id || null },
              });
              set("supplier_id", created.id);
              setAddingShipper(false);
              toast("Shipper added");
            } catch (e) {
              error(e instanceof Error ? e.message : "Could not add shipper");
            }
          }}
          onClose={() => setAddingShipper(false)}
        />
      )}
      {editLead && <LeadEditModal lead={editLead} onClose={() => setEditingLead(false)} />}
    </>
  );
}

function RatePickerModal({
  category,
  mode,
  rates,
  onPick,
  onClose,
}: {
  category: ChargeCategory;
  mode: QuoteDraft["mode"];
  rates: RateSheetItem[];
  onPick: (rate: RateSheetItem) => void;
  onClose: () => void;
}) {
  const matches = rates.filter(
    (r) => r.category === category && r.mode === mode,
  );
  return (
    <Modal title={`${category}, Rate list`} onClose={onClose} wide>
      <p className="hint" style={{ marginBottom: 10 }}>
        To price the whole quote from a tier, use Rate tier / Trade route → Load rates above.
      </p>
      {matches.length === 0 ? (
        <p className="muted">
          No {mode} rates in the rate list for this category.
        </p>
      ) : (
        <div className="stack-sm">
          {matches.map((r) => (
            <button
              key={r.id}
              type="button"
              className="btn ghost small"
              style={{
                width: "100%",
                textAlign: "left",
                display: "flex",
                justifyContent: "space-between",
              }}
              onClick={() => onPick(r)}
            >
              <span>
                {r.code ? `${r.code} - ` : ""}
                {r.description}
                {r.carrier ? ` (${r.carrier})` : ""}
                {(r.origin || r.destination) &&
                  `, ${r.origin || "Any"} → ${r.destination || "Any"}`}
              </span>
              <span className="muted">
                {currencySymbol(r.cur)} {r.buy.toFixed(2)} · {r.margin}%
              </span>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}

/** Quick-create a shipper without leaving the builder, just enough to pick
 *  it on this quote; the full record (VAT no, address, etc.) can be filled
 *  in later from Suppliers. Saves to the same suppliers table that page
 *  reads, so the new shipper shows up there too. */
function AddShipperModal({
  busy,
  onSave,
  onClose,
}: {
  busy: boolean;
  onSave: (
    company: string,
    contact: string | null,
    email: string | null,
    phone: string | null,
  ) => void;
  onClose: () => void;
}) {
  const [company, setCompany] = useState("");
  const [contact, setContact] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!company.trim()) return;
    onSave(
      company.trim(),
      contact.trim() || null,
      email.trim() || null,
      phone.trim() || null,
    );
  }

  return (
    <Modal title="Add Shipper" onClose={onClose}>
      <form onSubmit={onSubmit}>
        <div className="field">
          <label>Company</label>
          <input
            autoFocus
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            required
          />
        </div>
        <div className="grid2">
          <div className="field">
            <label>Contact Person</label>
            <input value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
          <div className="field">
            <label>Phone</label>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>Email</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <span className="hint">
          Just enough to pick it on this quote, add VAT no, address etc.
          later from Suppliers.
        </span>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
          <button type="submit" className="btn" disabled={busy || !company.trim()}>
            {busy ? "Saving…" : "Add Shipper"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Customer revision requests from the portal (0153), newest first. */
function RevisionRequests({ quoteId, revisionNo, pending }: { quoteId: string | undefined; revisionNo: number; pending: boolean }) {
  const revQ = useQuoteRevisions(quoteId);
  const list = revQ.data ?? [];
  if (list.length === 0) return null;
  return (
    <div className="panel portal-request-note">
      <b>{pending ? "The customer asked for a revision on the portal" : "Revision history"}</b>
      {revisionNo > 1 ? <> · now Revision {revisionNo}</> : null}
      {list.map((r) => (
        <div key={r.id}>
          {formatDate(r.requested_at)}, on Revision {r.revision_no}: {r.reasons.join(", ") || "see note"}
          {r.target_price != null ? <>, target price {money(r.target_price)}</> : null}
          {r.note ? <>, "{r.note}"</> : null}
          {r.answered_at ? <span className="hint"> (answered {formatDate(r.answered_at)})</span> : <b> (waiting)</b>}
        </div>
      ))}
      {pending && <div className="hint">Revise the charges, save, and set the status to Quote Sent. It goes back to the customer as Revision {revisionNo + 1}.</div>}
    </div>
  );
}
