/**
 * Supplier record › Rates: the rate sheets of this supplier's linked records
 * (e.g. Sterdts, a clearing agent with its own Transporter record, 0247),
 * so one company's transport rates sit next to its clearance rates. Each
 * sheet is still saved on the linked record, where the Quote Builder reads it.
 */
import { useAgents, useClearingAgents, useDestinationAgents, useTransporters } from "../../lib/hooks";
import { PARTNER_LABEL } from "../../lib/tariff";
import type { Contact, PartnerKind } from "../../lib/types";
import PartnerRateSheets from "./PartnerRateSheets";

const SOURCE_KEY: Record<PartnerKind, keyof Contact> = {
  agent: "source_agent_id",
  transporter: "source_transporter_id",
  clearing_agent: "source_clearing_agent_id",
  destination_agent: "source_destination_agent_id",
};

export default function LinkedRateSheets({ kind, recordId }: { kind: PartnerKind; recordId: string }) {
  const lists: Record<PartnerKind, Contact[] | undefined> = {
    agent: useAgents().data,
    transporter: useTransporters().data,
    clearing_agent: useClearingAgents().data,
    destination_agent: useDestinationAgents().data,
  };
  const key = SOURCE_KEY[kind];
  const linked = (Object.keys(lists) as PartnerKind[])
    .filter((k) => k !== kind)
    .flatMap((k) => (lists[k] ?? []).filter((r) => r[key] === recordId).map((r) => ({ kind: k, r })));
  if (linked.length === 0) return null;
  return (
    <>
      {linked.map(({ kind: k, r }) => (
        <div key={`${k}-${r.id}`} style={{ marginTop: 22 }}>
          <PartnerRateSheets
            kind={k}
            partnerId={r.id}
            partnerName={r.company}
            modes={r.modes}
            countries={r.countries}
            showHistory
            title={`${PARTNER_LABEL[k]} Rate Sheets`}
          />
        </div>
      ))}
    </>
  );
}
