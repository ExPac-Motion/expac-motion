/**
 * Supplier Portal › Dashboard › Tip of the Day: how to use the portal, one a
 * day (what's waiting for the supplier comes first, see PartnerDashboard).
 */
import type { Tip } from "../portal/PortalTip";
import type { PartnerKind } from "../../lib/types";

export function partnerFeatureTips(kind: PartnerKind): Tip[] {
  const tips: Tip[] = [
    { text: "A new shipment from ExPac? Open it, check the route, dates, cargo and your charges, then Accept shipment, or Decline and tell us why.", to: "/partner/shipments" },
    { text: "Update the milestones on a shipment as they happen, with the date. ExPac and the customer see the progress straight away.", to: "/partner/shipments" },
    { text: "Upload your documents on the shipment itself, so ExPac has them in one place with every other document for it.", to: "/partner/shipments" },
    { text: "Message ExPac on a shipment with its chat. The whole conversation stays with the shipment.", to: "/partner/shipments" },
    { text: "Follow your shipments on the Tracking map: the route, the vessel's position and every port movement.", to: "/partner/tracking" },
    { text: "Answer ExPac's rate requests under Quotes before the reply-by date. Your rates go straight to our quoting team.", to: "/partner/quotes" },
    { text: "Need customs clearance, delivery or warehousing in South Africa? Hand ExPac your own shipment with Send us a shipment.", to: "/partner/bookings/new" },
    { text: "Submit your invoice for a shipment under Invoices, with the PDF. You can see when it is approved and paid.", to: "/partner/invoices" },
    { text: "See what ExPac owes you, what's due and overdue, and the ageing, on your statement under Invoices.", to: "/partner/invoices" },
    { text: "Keep your Rate Sheets current, so ExPac quotes with your latest rates.", to: "/partner/rates" },
    { text: "Your agreements with ExPac are under Compliance, signed online and ready to download.", to: "/partner/compliance" },
    { text: "The Supplier Portal manual and ExPac's presentations are in the Information Hub, to read or share with your team.", to: "/partner/hub" },
    { text: "See what ExPac does: our services, facilities and cargo in the Gallery.", to: "/partner/gallery" },
    { text: "Choose the columns you want on Shipments and Tracking with Table settings, and drag them into your order. Your layout is saved for you.", to: "/partner/shipments" },
    { text: "Search for any shipment by its number, AWB, B/L or container number with the search box on Shipments.", to: "/partner/shipments" },
  ];
  if (kind === "agent")
    tips.splice(2, 0, {
      text: "Enter the booking details on a shipment as soon as you have them: carrier, AWB or B/L, vessel and voyage, ETD and ETA.",
      to: "/partner/shipments",
    });
  if (kind === "transporter" || kind === "destination_agent")
    tips.splice(2, 0, { text: "Delivered? Upload the signed POD on the shipment, so ExPac can close it and pay you sooner.", to: "/partner/shipments" });
  if (kind === "clearing_agent")
    tips.splice(2, 0, { text: "Your customs entries are under Customs Files: the documents, the entry and its status per shipment.", to: "/partner/customs" });
  return tips;
}
