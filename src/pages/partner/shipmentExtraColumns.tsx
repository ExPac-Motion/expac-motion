// Extra columns for the Supplier Portal's shipment grids (0273, cargo 0275, parties 0309), hidden
// until switched on under Table settings. Grids pass the keys they already
// show so nothing appears twice.
import type { DataColumn } from "../../components/DataTable";
import { formatDate, formatDateTime } from "../../lib/format";
import type { PartnerShipmentRow } from "../../lib/partnerShipments";

const d = (v: string | null | undefined) => (v ? formatDate(v.slice(0, 10)) : "-");
const t = (v: string | null | undefined) => v || "-";
const n = (v: number | null | undefined, dp: number) =>
  v == null ? "-" : Number(v).toLocaleString("en-ZA", { minimumFractionDigits: dp, maximumFractionDigits: dp });

const ALL: DataColumn<PartnerShipmentRow>[] = [
  { key: "created_on", header: "Created on", width: 110, sortValue: (r) => r.created_at ?? "", render: (r) => d(r.created_at) },
  { key: "origin", header: "Origin", width: 200, sortValue: (r) => r.origin ?? "", render: (r) => t(r.origin) },
  { key: "destination", header: "Destination", width: 200, sortValue: (r) => r.destination ?? "", render: (r) => t(r.destination) },
  { key: "shipper", header: "Shipper", width: 200, sortValue: (r) => r.shipper_name ?? "", render: (r) => t(r.shipper_name) },
  { key: "consignee", header: "Consignee", width: 200, sortValue: (r) => r.consignee_name ?? "", render: (r) => t(r.consignee_name) },
  { key: "commodity", header: "Commodity", width: 180, sortValue: (r) => r.commodity ?? "", render: (r) => t(r.commodity) },
  { key: "packages", header: "Packages", width: 90, sortValue: (r) => Number(r.packages ?? 0), render: (r) => n(r.packages, 0) },
  { key: "gross_kg", header: "Gross weight (kg)", width: 130, sortValue: (r) => Number(r.gross_kg ?? 0), render: (r) => n(r.gross_kg, 2) },
  { key: "cbm", header: "Volume (CBM)", width: 110, sortValue: (r) => Number(r.cbm ?? 0), render: (r) => n(r.cbm, 3) },
  { key: "incoterms", header: "Incoterms", width: 90, render: (r) => t(r.incoterms) },
  { key: "ready", header: "Cargo ready", width: 110, sortValue: (r) => r.ready_date ?? "", render: (r) => d(r.ready_date) },
  { key: "delivery", header: "Planned delivery", width: 120, sortValue: (r) => r.delivery_date ?? "", render: (r) => d(r.delivery_date) },
  { key: "delivered", header: "Delivered", width: 140, sortValue: (r) => r.delivered_at ?? "", render: (r) => (r.delivered_at ? formatDateTime(r.delivered_at) : "-") },
  { key: "awb", header: "MAWB / MBL", width: 150, sortValue: (r) => r.awb_mbl ?? "", render: (r) => t(r.awb_mbl) },
  { key: "house", header: "HAWB / HBL", width: 130, render: (r) => t(r.house_no) },
  { key: "container", header: "Container no.", width: 140, sortValue: (r) => r.container_no ?? "", render: (r) => t(r.container_no) },
  { key: "ctype", header: "Container type", width: 110, render: (r) => t(r.container_type) },
  { key: "seal", header: "Seal no.", width: 110, render: (r) => t(r.seal_no) },
  { key: "carrier", header: "Carrier / Airline", width: 150, sortValue: (r) => r.carrier_name ?? "", render: (r) => t(r.carrier_name) },
  { key: "line", header: "Shipping line", width: 150, render: (r) => t(r.shipping_line) },
  { key: "voyage", header: "Voyage / Flight no.", width: 130, render: (r) => t(r.voyage_no) },
  { key: "master", header: "Master shipment", width: 130, render: (r) => t(r.master_reference) },
  {
    key: "kind",
    header: "Direct / Master / House",
    label: "Direct / Master / House",
    width: 120,
    render: (r) => (r.shipment_kind ? r.shipment_kind[0].toUpperCase() + r.shipment_kind.slice(1) : "Direct"),
  },
];

/** The extra columns a grid doesn't already show, all hidden by default. */
export function extraShipmentColumns(existingKeys: string[]): DataColumn<PartnerShipmentRow>[] {
  return ALL.filter((c) => !existingKeys.includes(c.key)).map((c) => ({ ...c, defaultHidden: true }));
}
