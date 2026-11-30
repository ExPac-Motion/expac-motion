# Accounting module, phase 1: build plan

Based on "ExPac Motion – Accounting Module: Invoicing Core Build Spec" (30 Nov 2026) and the decisions agreed on 30 Nov 2026.

## Decisions
- **Direction:** Motion holds the customer and supplier books and creates every document. Copies go to Sage, where the accountant reconciles and keeps the books. Nothing comes back from Sage into Motion; the two sets of books balance at the end.
- **Exchange rate:** for a USD line on a ZAR invoice, or for a USD invoice, the rate is the **live rate plus a buffer**, the same way quotes work today.
  - The rate is filled in when the draft is created, can be changed until the invoice is finalised, and is locked when finalised.
  - The quote's rate is shown next to it for comparison.
  - The buffer becomes a setting. The code uses **R0.30** today, but you remembered it as R0.40, so this needs confirming.
- **Charge codes:** move from the code into a `charge_codes` table managed in Settings › Accounting. The codes are the same as in Sage, so the Sage item code is the code itself.
- **Changeover:** every job, including current ones, is invoiced in Motion from go-live. The Motion copies go to Sage.
- **Access:** a new **Accounting** permission, on only for you (Admin) and the logins you grant it to, normally the accountant. All other staff have no access to the module.
- **Customer portal:** the customer sees their own account, invoices and statement.
- **Out of scope for now:** the BDR portal, and any data flowing from Sage back into Motion.

## Change from the spec
The customer portal statement needs payments, but the spec leaves receipts to phase 2. Because Sage won't feed payments back, receipts are **captured manually in Motion** (Phase D), so Motion can show balances and statements. Bank statement matching stays for later.

## Phases (one PR each, migrations from 0258)
| Phase | What | Key pieces |
|---|---|---|
| **A. Foundation** | Settings and data | Tables: vat_codes, charge_codes (seeded from today's 30 codes and their VAT), exchange_rates, document_sequences, customer billing profile, sage_customer_map. Accounting permission. **Settings › Accounting:** charge codes, VAT codes, rate source and buffer, number prefixes, payment terms, bank details and invoice footer, Sage customer codes. |
| **B. Tax invoices** | Core invoicing | Tables: ar_documents, ar_document_lines, ar_audit_log. Triggers that lock finalised documents for every role. Gap-free numbering on finalise. A shipment **Invoicing tab** showing quoted vs invoiced, with draft lines prefilled from the job's charges in ZAR or USD (line VAT, locked rate, ZAR total). Finalise stores the PDF on the tax invoice layout. **Accounting › Invoices** list and document detail with audit timeline. |
| **C. Deposits and credit notes** | Spec 4 | Deposit request (pro forma), record deposit received, apply it to the tax invoice ("Less: deposit received"). Full and partial credit notes, capped at the uncredited balance, using the invoice's own rate. |
| **D. Receipts, statements, portal, email** | Customer side | Manual receipts with allocation to invoices, so payment status sits separately from document status. Customer statement with ageing. Email from the Motion inbox to the billing email. Portal **Account / Invoices / Statement** pages. Control Tower alerts: delivered but not invoiced, drafts older than 3 days, not exported after 7 days. |
| **E. Sage link** | Later, by API | Not an import file: Sage is kept separately and is linked later through the Sage API. `buildSageInvoicePayload` and the stored Sage ids are ready for it. |
| Later | Phase 2+ | Supplier bills (growing from partner invoices) fed to Sage, Sage API sync, bank statement matching, FX gain/loss. |

## Still needed before go-live
- **Decided 30 Nov:** each customer has one Sage account code (no separate ZAR / USD accounts). The invoice layout follows the quote layout. No Sage import file is needed; Sage is linked later by API.
- **Still open:**
  - the VAT code for each charge code (placeholders in Settings, explained to you 30 Nov)
  - (decided 30 Nov) deposits: VAT only on the final tax invoice; CU-02 under VAT adjustment, CU-03 zero rated
  - the buffer: R0.30 today, now a setting in Settings › Accounting
