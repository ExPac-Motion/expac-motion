import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

/** DEV-ONLY sample data for /dev/active-suppliers (Suppliers › Active Suppliers). */
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const line = (code: string, category: string) => ({ id: code, code, category, cur: "USD", qty: 1, sell: 100, buy: 80 });

export function ActiveSuppliersSeed({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  useState(() => {
    const seed = (key: unknown[], data: unknown) => {
      qc.setQueryDefaults(key, { staleTime: Infinity, retry: false, refetchInterval: false });
      qc.setQueryData(key, data);
    };
    seed(["my_profile"], { id: "u1", full_name: "Admin", role: "admin", client_id: null, portal_permissions: {} });
    seed(["my_permissions"], {});
    seed(["agents"], [
      { id: "a1", company: "Guangzhou Focus Africa Supply Chain Co. Ltd", contact: "Eddie", email: "wings@example.com", modes: ["Sea Freight (LCL)"], countries: ["China"] },
      { id: "a2", company: "Jetda (Wuhan) Supply Chain Co., Ltd" },
      { id: "a3", company: "APT Logistics" },
    ]);
    seed(["transporters"], [{ id: "t1", company: "Makhado Haulage" }, { id: "t2", company: "Cape Road Freight" }]);
    seed(["clearing_agents"], [{ id: "c1", company: "Sterdts (Pty) Ltd" }]);
    seed(["destination_agents"], []);
    seed(["active_supplier_invoices"], new Set(["j1|agent:a1"]));
    const lines = [line("OF-01", "International Freight Charges"), line("CU-01", "Customs Clearance, VAT and Duty Charges"), line("TR-01", "Destination Handling and Delivery Charges")];
    seed(["quotes"], [
      { id: "q1", reference: "SEA826893", agent_id: "a1", transporter_id: null, clearing_agent_id: "c1", destination_agent_id: null, quote_lines: lines },
      { id: "q2", reference: "AIR587985", agent_id: "a2", transporter_id: "t1", clearing_agent_id: null, destination_agent_id: null, quote_lines: lines },
      { id: "q3", reference: "SEA937405", agent_id: "a1", transporter_id: "t1", clearing_agent_id: "c1", destination_agent_id: null, quote_lines: lines },
    ]);
    const job = (id: string, ref: string, quote_id: string | null, client: string, done = false, status: string | null = null) => ({
      id, reference: ref, quote_id, created_at: ago(Number(id.slice(1)) * 3), origin: "CNSHA, Shanghai, China", destination: "ZADUR, Durban, South Africa",
      eta: ago(-5).slice(0, 10), client: { id: "x" + id, company: client }, ops_completed_at: done ? ago(1) : null, supplier_no_invoice: [], job_events: [], shipment_status: status,
    });
    seed(["jobs"], [
      job("j1", "SEA826893", "q1", "Makana Brick"),
      job("j2", "AIR587985", "q2", "Demo Imports (Pty) Ltd"),
      job("j3", "SEA937405", "q3", "Grahamstown Brick", true),
      job("j4", "RDX100244", null, "Netina Beukes"),
      job("j5", "SEA500001", "q3", "Delivered Co", false, "Delivered"),
    ]);
    return true;
  });
  return <>{children}</>;
}
