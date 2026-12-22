import { useCustomerConsignees } from "./customers";
import { useClients } from "./hooks";
import type { Job, Quote } from "./types";

/** A master runs from ExPac Forwarding to the consignee (the house shippers
 *  are on its houses), same consignee as the printed house bills. */
export function useMasterParties(job: Job, quote: Pick<Quote, "client_consignee_id" | "consignee_id"> | null | undefined): string {
  const consignees = useCustomerConsignees(job.client_id ?? undefined).data;
  const clients = useClients().data;
  const consignee =
    consignees?.find((c) => c.id === quote?.client_consignee_id)?.company ??
    clients?.find((c) => c.id === quote?.consignee_id)?.company ??
    job.client?.company;
  return consignee ? `ExPac Forwarding to ${consignee}` : "ExPac Forwarding";
}
