/* ============================================================================
 * LOCKED LAYOUT, the customer quotation is signed off (ExPac, 2026-09-09) and
 * must render identically for every quote. Do NOT change this file, <QuoteSheet>,
 * or the `.qs-*` rules in src/index.css, layout, spacing, pagination, fonts,
 * colours, without an explicit, specific instruction from the user describing
 * the exact change. Preview any sanctioned change at /quotes/demo/print (DEV)
 * against a short and a long quote before committing.
 * ==========================================================================*/
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useClients, useCompanySettings, useQuote } from "../lib/hooks";
import { useCustomerConsignees } from "../lib/customers";
import {
  convertZar,
  fxOf,
  groupByCategory,
  isVatOnlyLine,
  lineNet,
  lineTotalIncl,
  lineVat,
  lineVatPct,
  packingRow,
  packingTotals,
  resolveLines,
  volumetricFactor,
  type CategoryGroup,
  type FxRates,
  type PackingTotals,
} from "../lib/calc";
import {
  currencyAmount,
  docName,
  formatDate,
  money,
  moneyCur,
  portCode,
} from "../lib/format";
import { COMPANY } from "../lib/company";
import { packageTypeOf, type LineCurrency, type PackingItem, type Quote } from "../lib/types";

function n2(v: number | string | null | undefined): string {
  return (Number(v) || 0).toLocaleString("en-ZA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const PK_CAPTION = "Dimensions in cm · weights in KGS · volume in CBM";

// Content height of one printed page, in CSS px (1mm = 96/25.4 px): the
// print .qs-page is min-height 277mm with no padding (the @page 8mm margins
// sit outside it), and the screen .qs-page is 293mm with 8mm padding top and
// bottom -- the same 277mm of content. The header + footer repeat on every
// page; whatever is left is the budget for flowing rows. (Was 281mm minus a
// 74px gutter, which matched the old 262mm screen page and left ~15mm unused
// at the foot of every printed page -- e.g. a lone Subtotal pushed onto a
// page of its own.)
const PX_PER_MM = 96 / 25.4;
const PAGE_BODY_PX = 277 * PX_PER_MM;

export interface CompanyBlock {
  logoPrint: string;
  headerName: string;
  headerLine1: string;
  headerEmail: string;
  headerLine2: string;
  strapline: string;
  blurb: string;
  bank: string[];
}

export interface QuoteSheetData {
  company: CompanyBlock;
  customerName: string;
  clientRows: [string, string][];
  shipment: [string, string][];
  reference: string;
  mode: string;
  createdAt: string | null;
  validUntil: string | null;
  origin: string | null;
  destination: string | null;
  packingRows: PackingItem[];
  vFactor: number;
  pack: PackingTotals;
  groups: CategoryGroup[];
  /** When set (not null/"ZAR"), the Sell/Total figures below display converted
   *  into this currency instead of ZAR, using `fx`, see convertZar(). */
  sellCurrency: LineCurrency | null;
  fx: FxRates;
  /** What the packing list's quantity counts (0320); CTNS when unset. */
  packageType?: string | null;
  /** Set to print another document (tax invoice, credit note, deposit
   *  request) on this exact quotation layout. Unset = the quotation. */
  doc?: SheetDocOverrides;
}

/** What a tax invoice / credit note / deposit request changes on the sheet;
 *  everything else (header, TO, route, shipment info, packing list, charges
 *  by section, banking, blurb) is the quotation layout as is. */
export interface SheetDocOverrides {
  /** "TAX INVOICE", "DRAFT TAX INVOICE", ... in place of "QUOTATION". */
  title: string;
  /** Rows under the route in place of Shipment Number ... Due Date (Page is
   *  always added last). */
  meta: [string, string][];
  /** The totals block, in place of the quotation's (last row = the big one). */
  totals: { label: string; value: string }[];
  /** Formats every amount on the sheet (the document's own currency). */
  money: (n: number) => string;
  /** Line under the banking details, e.g. the payment reference. */
  bankNote?: string;
  /** Faint text across each page, e.g. DRAFT. */
  watermark?: string;
  /** A footer of the document's own in place of the quotation's (banking /
   *  blurb / totals). Given the page number and page count; when set, Page
   *  is left out of the header (the footer shows it). */
  footer?: (page: number, total: number) => ReactNode;
  /** Leave the FROM / TO port box off (a statement has no route). */
  hideRoute?: boolean;
  /** Label of the information strip in place of "Shipment Information";
   *  an empty `shipment` list leaves the strip off. */
  infoLabel?: string;
  /** Table sections of the document's own, paginated after the charges
   *  (e.g. a statement's open invoices and transactions). */
  sections?: SheetSection[];
}

/** A table that flows across the sheet's pages; `kind` must be unique. */
export type SheetSection = Omit<Section, "kind" | "tail" | "tailFoot"> & {
  kind: string;
  tail?: ReactElement | null;
  tailFoot?: ReactElement | null;
};

type Section = {
  kind: string;
  barLabel: string;
  tableClass: string;
  colgroup: ReactElement;
  head: ReactElement;
  rows: { key: string; node: (mk?: string) => ReactElement }[];
  tail: ReactElement | null;
  tailFoot: ReactElement | null;
};

type Block =
  | { t: "start"; s: Section }
  | { t: "row"; s: Section; i: number }
  | { t: "tail"; s: Section };

/* ------------------------------------------------------------------ */
/* The paginated sheet, pure presentation, no data fetching.          */
/* ------------------------------------------------------------------ */
export function QuoteSheet({ data }: { data: QuoteSheetData }) {
  const {
    company,
    customerName,
    clientRows,
    shipment,
    reference,
    mode,
    createdAt,
    validUntil,
    origin,
    destination,
    packingRows,
    vFactor,
    pack,
    groups,
    sellCurrency,
    fx,
    doc,
    packageType,
  } = data;
  const pkgType = packageTypeOf(packageType);

  // Customer-facing Sell/Total figures, converted from their computed ZAR
  // amount into the quote's Sell Currency when one is set (VAT/margin math
  // itself stays ZAR throughout, this only changes what's displayed).
  const disp = (zar: number) =>
    doc
      ? doc.money(zar)
      : sellCurrency && sellCurrency !== "ZAR"
      ? moneyCur(convertZar(zar, sellCurrency, fx), sellCurrency)
      : money(zar);

  let exclusive = 0;
  let vatTotal = 0;
  groups.forEach((g) =>
    g.lines.forEach((x) => {
      exclusive += lineNet(x.line);
      vatTotal += lineVat(x.line);
    }),
  );
  const discountTotal = 0;
  const subTotal = exclusive + vatTotal;
  const grand = subTotal - discountTotal;

  const Header = ({ page, total }: { page: number; total: number }) => (
    <div className="qs-pagehead">
      <div className="qs-companyhead">
        <img
          className="logo"
          src={company.logoPrint}
          alt="ExPac"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
          }}
        />
        <div className="qs-companyhead-text">
          <div className="name">
            {doc?.title ?? "QUOTATION"}
            <br />
            {company.headerName}
          </div>
          <div className="lines">{company.headerLine1}</div>
          <div className="lines">
            {company.headerEmail}&nbsp; &middot; &nbsp;{company.headerLine2}
          </div>
        </div>
      </div>

      <div className="qs-head">
        <div className="qs-client">
          <div className="qs-fromto">TO</div>
          <div className="qs-cbar">{customerName}</div>
          <div className="qs-pgrid">
            {clientRows.map(([k, v]) => (
              <Fragment key={k}>
                <b>{k}:</b>
                <span>{v}</span>
              </Fragment>
            ))}
          </div>
        </div>
        <div className={`qs-routecol${doc?.hideRoute ? " no-route" : ""}`}>
          {!doc?.hideRoute && (
          <div className="qs-routebox">
            <div>
              <div className="qs-routelbl">FROM</div>
              <div className="qs-port">{portCode(origin)}</div>
            </div>
            <svg className="arrow" viewBox="0 0 40 28" aria-hidden="true">
              <path fill="currentColor" d="M0 9h22V0l18 14-18 14v-9H0z" />
            </svg>
            <div>
              <div className="qs-routelbl">TO</div>
              <div className="qs-port">{portCode(destination)}</div>
            </div>
          </div>
          )}
          <div className="qs-meta">
            {doc ? (
              doc.meta.map(([k, v]) => (
                <Fragment key={k}>
                  <b>{k}:</b>
                  <span>{v}</span>
                </Fragment>
              ))
            ) : (
              <>
                <b>Shipment Number:</b>
                <span>{reference}</span>
                <b>Shipping Mode:</b>
                <span>{mode}</span>
                <b>Date:</b>
                <span>{formatDate(createdAt)}</span>
                <b>Due (or) Validity Date:</b>
                <span>{formatDate(validUntil)}</span>
              </>
            )}
            {!doc?.footer && (
              <>
                <b>Page:</b>
                <span>
                  {page} of {total}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {shipment.length > 0 && (
        <>
          <div className="qs-bar">{doc?.infoLabel ?? "Shipment Information"}</div>
          <div className="qs-info">
            {shipment.map(([k, v]) => (
              <div key={k}>
                <div className="k">{k}</div>
                <div className="v">{v}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );

  const Footer = ({ page, total }: { page: number; total: number }) =>
    doc?.footer ? (
      <>{doc.footer(page, total)}</>
    ) : (
    <div className="qs-foot">
      <div className="bank">
        <h4>Banking Details</h4>
        {company.bank.map((b) => (
          <div key={b}>{b}</div>
        ))}
        {doc?.bankNote && (
          <div style={{ marginTop: 4 }}>
            <b>{doc.bankNote}</b>
          </div>
        )}
      </div>
      <div>
        <h4>{company.strapline}</h4>
        <p style={{ margin: 0, fontSize: "10.5px", whiteSpace: "pre-line" }}>
          {company.blurb}
        </p>
      </div>
      {doc ? (
        <div className="qs-totals">
          {doc.totals.map((t, i) =>
            i === doc.totals.length - 1 ? (
              <div className="row grand" key={t.label}>
                <span>{t.label}:</span>
                <span>{t.value}</span>
              </div>
            ) : (
              <div className="row" key={t.label}>
                <b>{t.label}:</b>
                <span>{t.value}</span>
              </div>
            ),
          )}
        </div>
      ) : (
      <div className="qs-totals">
        <div className="row">
          <b>Total Discount:</b>
          <span>{disp(discountTotal)}</span>
        </div>
        <div className="row">
          <b>Total Exclusive:</b>
          <span>{disp(exclusive)}</span>
        </div>
        <div className="row">
          <b>Total VAT:</b>
          <span>{disp(vatTotal)}</span>
        </div>
        <div className="row">
          <b>Sub Total:</b>
          <span>{disp(subTotal)}</span>
        </div>
        <div className="row grand">
          <span>Grand Total:</span>
          <span>{disp(grand)}</span>
        </div>
      </div>
      )}
    </div>
  );

  const pkColgroup = (
    <colgroup>
      {Array.from({ length: 10 }).map((_, i) => (
        <col key={i} style={{ width: "9.3%" }} />
      ))}
      <col style={{ width: "7%" }} />
    </colgroup>
  );
  const chColgroup = (
    <colgroup>
      <col style={{ width: "36%" }} />
      <col style={{ width: "9%" }} />
      <col style={{ width: "9%" }} />
      <col style={{ width: "12%" }} />
      <col style={{ width: "8%" }} />
      <col style={{ width: "13%" }} />
      <col style={{ width: "13%" }} />
    </colgroup>
  );

  const sections: Section[] = [];

  if (packingRows.length > 0) {
    sections.push({
      kind: "packing",
      barLabel: "Packing List Information",
      tableClass: "qs-pk",
      colgroup: pkColgroup,
      head: (
        <tr>
          <th>L<br />(cm)</th>
          <th>W<br />(cm)</th>
          <th>H<br />(cm)</th>
          <th>Act<br />(Kg)</th>
          <th>Qty<br />(Pcs)</th>
          <th>Qty<br />({pkgType.short})</th>
          <th>CBM<br />({pkgType.one})</th>
          <th>Volume<br />(Kg)</th>
          <th>Ttl<br />(Cbm)</th>
          <th>Ttl Act<br />(Kg)</th>
          <th>Ttl Vol<br />(Kg)</th>
        </tr>
      ),
      rows: packingRows.map((p, i) => {
        const r = packingRow(p, vFactor);
        return {
          key: String(p.id ?? i),
          node: (mk?: string) => (
            <tr data-mk={mk}>
              <td>{n2(p.length_cm)}</td>
              <td>{n2(p.width_cm)}</td>
              <td>{n2(p.height_cm)}</td>
              <td>{n2(p.actual_kg)}</td>
              <td>{n2(p.qty_pcs)}</td>
              <td>{n2(p.qty_ctns)}</td>
              <td>{n2(r.cbm)}</td>
              <td>{n2(r.volumeKg)}</td>
              <td>{n2(r.totalCbm)}</td>
              <td>{n2(r.totalActual)}</td>
              <td>{n2(r.totalVolume)}</td>
            </tr>
          ),
        };
      }),
      tailFoot: (
        <tr>
          <td colSpan={4}>Totals</td>
          <td>{n2(pack.pcs)}</td>
          <td>{n2(pack.qty)}</td>
          <td />
          <td />
          <td>{n2(pack.totalCbm)}</td>
          <td>{n2(pack.totalActual)}</td>
          <td>{n2(pack.totalVolume)}</td>
        </tr>
      ),
      tail: (
        <div className="qs-pksum">
          <div>
            <span className="k">Total Act (KGS)</span> <b>{n2(pack.totalActual)}</b>
          </div>
          <div>
            <span className="k">Volume (KGS)</span> <b>{n2(pack.totalVolume)}</b>
          </div>
          <div>
            <span className="k">Chg Vol (CBM)</span>{" "}
            <b className="hl">{n2(pack.totalCbm)}</b>
          </div>
          <div>
            <span className="k">Chg Weight (KGS)</span>{" "}
            <b className="hl">{n2(pack.chargeable)}</b>
          </div>
        </div>
      ),
    });
  }

  if (groups.length > 0) {
    const chRows: Section["rows"] = [];
    groups.forEach((g) => {
      let gEx = 0;
      let gIncl = 0;
      g.lines.forEach(({ line: l }) => {
        gEx += lineNet(l);
        gIncl += lineTotalIncl(l);
      });
      chRows.push({
        key: `grp:${g.category}`,
        node: (mk?: string) => (
          <tr className="group" data-mk={mk}>
            <td colSpan={7}>{g.category}</td>
          </tr>
        ),
      });
      g.lines.forEach(({ line: l }, i) => {
        const ex = lineNet(l);
        const incl = lineTotalIncl(l);
        chRows.push({
          key: `ln:${g.category}:${i}`,
          node: (mk?: string) => (
            <tr data-mk={mk}>
              <td>
                {l.code ? `${l.code} - ` : ""}
                {l.description || "—"}
              </td>
              <td>{l.unit || "—"}</td>
              <td className="n">{n2(l.qty)}</td>
              <td className="n">
                {disp(isVatOnlyLine(l) ? 0 : Number(l.sell) || 0)}
              </td>
              <td className="n">{n2(lineVatPct(l))}%</td>
              <td className="n">{disp(ex)}</td>
              <td className="n">{disp(incl)}</td>
            </tr>
          ),
        });
      });
      chRows.push({
        key: `sub:${g.category}`,
        node: (mk?: string) => (
          <tr className="sub" data-mk={mk}>
            <td className="n" colSpan={5}>
              Subtotal
            </td>
            <td className="n">{disp(gEx)}</td>
            <td className="n">{disp(gIncl)}</td>
          </tr>
        ),
      });
    });
    sections.push({
      kind: "charges",
      barLabel: "Charges",
      tableClass: "qs-charges",
      colgroup: chColgroup,
      head: (
        <tr>
          <th>Service Description</th>
          <th>Unit</th>
          <th className="n">Qty</th>
          <th className="n">Excl. Price</th>
          <th className="n">VAT %</th>
          <th className="n">Excl. Total</th>
          <th className="n">Incl. Total</th>
        </tr>
      ),
      rows: chRows,
      tail: null,
      tailFoot: null,
    });
  }

  (doc?.sections ?? []).forEach((s) => sections.push({ ...s, tail: s.tail ?? null, tailFoot: s.tailFoot ?? null }));

  // ---- measure, then distribute the sections' rows across pages ---------
  const measureRef = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<Block[][]>([]);
  const sig =
    reference +
    "|" +
    company.headerName +
    "|" +
    packingRows.length +
    "|" +
    groups.map((g) => g.lines.length).join(",") +
    "|" +
    (doc?.sections ?? []).map((s) => `${s.kind}:${s.rows.length}`).join(",");
  const [vw, setVw] = useState(
    typeof window === "undefined" ? 0 : window.innerWidth,
  );
  // bumped when something that affects measured heights settles late (the logo
  // image finishing load, or the browser about to print)
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onResize = () => setVw(window.innerWidth);
    const bump = () => setTick((t) => t + 1);
    window.addEventListener("resize", onResize);
    window.addEventListener("beforeprint", bump);
    const imgs = Array.from(measureRef.current?.querySelectorAll("img") ?? []);
    imgs.forEach((img) => img.addEventListener("load", bump));
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("beforeprint", bump);
      imgs.forEach((img) => img.removeEventListener("load", bump));
    };
  }, []);

  useLayoutEffect(() => {
    const root = measureRef.current;
    if (!root) return;
    const h = (sel: string) => {
      const el = root.querySelector(sel) as HTMLElement | null;
      return el ? el.getBoundingClientRect().height : 0;
    };
    const headH = h('[data-mk="head"]');
    const footH = h('[data-mk="foot"]');
    // footH already includes the 44px gap above the footer; keep ~2mm slack
    // so print rounding / per-OS font metrics never spill an extra page
    const budget = Math.max(160, PAGE_BODY_PX - headH - footH - 8);

    const out: Block[][] = [[]];
    let used = 0;
    const push = (b: Block, height: number) => {
      out[out.length - 1].push(b);
      used += height;
    };
    const newPage = () => {
      out.push([]);
      used = 0;
    };

    sections.forEach((s) => {
      const startH = h(`[data-mk="${s.kind}:start"]`);
      const tailH = s.tail ? h(`[data-mk="${s.kind}:tail"]`) : 0;
      if (used > 0 && used + startH + 1 > budget) newPage();
      push({ t: "start", s }, startH);

      s.rows.forEach((r, i) => {
        const rowH = h(`[data-mk="${s.kind}:row:${i}"]`) || 16;
        const isLast = i === s.rows.length - 1;
        // keep a category header with at least its first line, and a group's
        // last line with its Subtotal (a Subtotal never starts a page alone);
        // keep the last row with the section's totals block
        const nextKey = i + 1 < s.rows.length ? s.rows[i + 1].key : "";
        const nextH =
          r.key.startsWith("grp:") || nextKey.startsWith("sub:")
            ? h(`[data-mk="${s.kind}:row:${i + 1}"]`) || 16
            : 0;
        // one-line group: its header, line and Subtotal move as one block
        const afterH =
          r.key.startsWith("grp:") &&
          i + 2 < s.rows.length &&
          s.rows[i + 2].key.startsWith("sub:")
            ? h(`[data-mk="${s.kind}:row:${i + 2}"]`) || 16
            : 0;
        const need = rowH + nextH + afterH + (isLast ? tailH : 0);
        if (used + need > budget) {
          newPage();
          push({ t: "start", s }, startH);
        }
        push({ t: "row", s, i }, rowH);
      });

      if (s.tail) push({ t: "tail", s }, tailH);
    });

    setPages(out);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [`${sig}|${vw}|${tick}`]);

  const total = Math.max(1, pages.length);

  const renderPageBody = (blocks: Block[], pageIdx: number) => {
    const out: ReactElement[] = [];
    let i = 0;
    let seg = 0;
    while (i < blocks.length) {
      const b = blocks[i];
      if (b.t !== "start") {
        i++;
        continue;
      }
      const s = b.s;
      i++;
      const rowNodes: ReactElement[] = [];
      let hasTail = false;
      while (i < blocks.length && blocks[i].t !== "start") {
        const nb = blocks[i];
        if (nb.t === "row")
          rowNodes.push(
            <Fragment key={s.rows[nb.i].key}>{s.rows[nb.i].node()}</Fragment>,
          );
        if (nb.t === "tail") hasTail = true;
        i++;
      }
      out.push(
        <div key={`${pageIdx}:${seg++}`} className="qs-section">
          <div className="qs-bar">{s.barLabel}</div>
          {s.kind === "packing" && (
            <div className="qs-pkcaption">{PK_CAPTION}</div>
          )}
          <table className={s.tableClass}>
            {s.colgroup}
            <thead>{s.head}</thead>
            <tbody>{rowNodes}</tbody>
            {hasTail && s.tailFoot && <tfoot>{s.tailFoot}</tfoot>}
          </table>
          {hasTail && s.tail}
        </div>,
      );
    }
    return out;
  };

  return (
    <>
      <div className="qs-pageset">
        {(pages.length ? pages : [[]]).map((blocks, pi) => (
          <div className="qs-page" key={pi} style={doc?.watermark ? { position: "relative" } : undefined}>
            {doc?.watermark && <div className="inv-watermark">{doc.watermark}</div>}
            <Header page={pi + 1} total={total} />
            <div className="qs-page-body">{renderPageBody(blocks, pi)}</div>
            <Footer page={pi + 1} total={total} />
          </div>
        ))}
      </div>

      {/* off-screen measuring copy, every row in real tables */}
      <div className="qs-measure qs-page" ref={measureRef} aria-hidden="true">
        <div data-mk="head">
          <Header page={1} total={9} />
        </div>
        <div data-mk="foot">
          <Footer page={1} total={9} />
        </div>
        {sections.map((s) => (
          <div key={s.kind}>
            <div data-mk={`${s.kind}:start`} className="qs-section">
              <div className="qs-bar">{s.barLabel}</div>
              {s.kind === "packing" && (
                <div className="qs-pkcaption">{PK_CAPTION}</div>
              )}
              <table className={s.tableClass}>
                {s.colgroup}
                <thead>{s.head}</thead>
              </table>
            </div>
            <table className={s.tableClass}>
              {s.colgroup}
              <tbody>
                {s.rows.map((r, i) => (
                  <Fragment key={r.key}>{r.node(`${s.kind}:row:${i}`)}</Fragment>
                ))}
              </tbody>
            </table>
            {s.tail && (
              <div data-mk={`${s.kind}:tail`} className="qs-section">
                {s.tailFoot && (
                  <table className={s.tableClass}>
                    {s.colgroup}
                    <tfoot>{s.tailFoot}</tfoot>
                  </table>
                )}
                {s.tail}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/** Shipment Information's extra row by mode (sanctioned 2026-10-22): Sea =
 *  vessel, voyage, ETD, ETA; Air = airline, flight, ETD, ETA. Four items, so
 *  one more row of the 4-column grid. Other modes add nothing. */
export function sailingRows(q: {
  mode: string;
  vessel_name?: string | null;
  voyage_no?: string | null;
  carrier_name?: string | null;
  flight_no?: string | null;
  etd?: string | null;
  eta?: string | null;
}): [string, string][] {
  const date = (v?: string | null) => (v ? formatDate(v) : "—");
  if ((q.mode ?? "").startsWith("Sea"))
    return [
      ["Vessel Name", q.vessel_name || "—"],
      ["Voyage No", q.voyage_no || "—"],
      ["ETD", date(q.etd)],
      ["ETA", date(q.eta)],
    ];
  if ((q.mode ?? "").startsWith("Air"))
    return [
      ["Airline Name", q.carrier_name || "—"],
      ["Flight Number", q.flight_no || "—"],
      ["ETD", date(q.etd)],
      ["ETA", date(q.eta)],
    ];
  return [];
}

type CompanySettingsLike = {
  legal_name: string;
  reg_no: string;
  vat_no: string;
  tel: string;
  email: string;
  postal_address: string;
  strapline: string;
  blurb: string;
  bank_details: string;
};

/** The letterhead / footer block from Company settings (COMPANY until loaded). */
export function companyBlockFrom(settings: CompanySettingsLike | null | undefined): CompanyBlock {
  return settings
    ? {
        logoPrint: COMPANY.logoPrint,
        headerName: settings.legal_name,
        headerLine1: `Reg No: ${settings.reg_no}  ·  Vat No: ${settings.vat_no}  ·  Tel: ${settings.tel}`,
        headerEmail: `Email: ${settings.email}`,
        headerLine2: settings.postal_address,
        strapline: settings.strapline,
        blurb: settings.blurb,
        bank: settings.bank_details.split("\n").filter(Boolean),
      }
    : COMPANY;
}

type PartyLike = {
  contact?: string | null;
  vat_no?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
} | null;

/** The rows under the customer's name (TO block). */
export function partyRows(party: PartyLike): [string, string][] {
  return [
    ["Contact Person", party?.contact || "—"],
    ["Customer VAT No", party?.vat_no || "TBC"],
    ["Tel Number", party?.phone || "—"],
    ["Email Address", party?.email || "—"],
    ["Address", party?.address || "To Be Confirmed"],
  ];
}

/** Shipment Information rows for a quote (consignee name resolved by caller). */
export function quoteShipmentRows(q: Quote, consigneeName: string): [string, string][] {
  return [
    ["Shipper / Exporter", q.supplier?.company ?? "—"],
    ["Consignee / Delivery Point", consigneeName],
    ["Reference", q.customer_reference || "—"],
    ["Mode", q.mode],
    ["Commodity", q.commodity || "—"],
    ["Incoterms", q.incoterms || "—"],
    ["Delivery Terms", q.delivery_terms || "—"],
    ["Valid Until", formatDate(q.valid_until)],
    ["Origin / Port of Load", q.origin || "—"],
    ["Destination / Port of Discharge", q.destination || "—"],
    ["Commercial Value", currencyAmount(q.commercial_value, q.value_currency)],
    ["Insurance Amount", currencyAmount(q.insurance_amount, q.value_currency)],
    ...sailingRows(q),
  ];
}

/** Consignee / Delivery Point name for a quote, as the quotation prints it. */
export function quoteConsigneeName(q: Quote, consignees: { id: string; company: string }[] | undefined): string {
  return (
    consignees?.find((c) => c.id === q.client_consignee_id)?.company ??
    q.consignee?.company ??
    q.consignee_lead?.company ??
    q.client?.company ??
    q.lead?.company ??
    "—"
  );
}

/* ------------------------------------------------------------------ */
/* Route component, fetches the quote and feeds <QuoteSheet>.         */
/* ------------------------------------------------------------------ */
export default function QuotePrintPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: q, isLoading, isError, error } = useQuote(id);
  const { data: clients } = useClients();
  const { data: settings } = useCompanySettings();
  const { data: consignees } = useCustomerConsignees(q?.client_id ?? undefined);

  // Drives the filename the browser's Print → Save as PDF proposes.
  useEffect(() => {
    const previous = document.title;
    if (q?.reference) document.title = docName("Quotation", q.reference);
    return () => {
      document.title = previous;
    };
  }, [q?.reference]);

  const fx = useMemo(() => (q ? fxOf(q) : { usd: 0, cny: 0, eur: 0 }), [q]);
  const vFactor = volumetricFactor(q?.mode);
  const pack = useMemo(
    () => packingTotals(q?.packing_list_items ?? [], vFactor),
    [q?.packing_list_items, vFactor],
  );
  const groups = useMemo(() => {
    if (!q) return [];
    const resolved = resolveLines(q.quote_lines, {
      mode: q.mode,
      fx,
      pack,
      commercialValue: q.commercial_value ?? "",
    });
    return groupByCategory(resolved).filter((g) => g.lines.length > 0);
  }, [q, fx, pack]);

  if (isLoading) return <div className="center-note">Loading quotation…</div>;
  if (isError || !q)
    return (
      <div className="center-note">
        {error instanceof Error ? error.message : "Quotation not found"}
      </div>
    );

  const clientRec = clients?.find((c) => c.id === q.client_id);
  const party = clientRec ?? q.lead ?? null;
  const company = companyBlockFrom(settings);

  const data: QuoteSheetData = {
    company,
    customerName: q.client?.company ?? q.lead?.company ?? "CUSTOMER",
    clientRows: partyRows(party),
    shipment: quoteShipmentRows(q, quoteConsigneeName(q, consignees)),
    sellCurrency: q.sell_currency ?? null,
    fx,
    packageType: q.package_type ?? null,
    reference: q.reference,
    mode: q.mode,
    createdAt: q.created_at,
    validUntil: q.valid_until,
    origin: q.origin,
    destination: q.destination,
    packingRows: q.packing_list_items ?? [],
    vFactor,
    pack,
    groups,
  };

  return (
    <div className="qs-wrap">
      <div className="qs-toolbar">
        <button className="btn outline" onClick={() => navigate(-1)}>
          ← Back
        </button>
        <button className="btn" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      <div className="qs-note">
        Customer quotation. Sell prices are in{" "}
        {q.sell_currency && q.sell_currency !== "ZAR" ? q.sell_currency : "ZAR"}{" "}
       , internal buy cost, margin and FX are not shown. VAT is charged per
        line at the rate set on the quotation.
      </div>
      <QuoteSheet data={data} />
    </div>
  );
}
