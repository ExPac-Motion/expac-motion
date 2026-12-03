import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

export interface Tip {
  text: string;
  /** Where "Show me" goes. */
  to?: string;
}

/** What the portal offers, one a day (pending items for the customer come first). */
const FEATURE_TIPS: Tip[] = [
  { text: "Request a quote in under a minute with Request Quote. Add your packing list for the most accurate price.", to: "/portal/quotes/new" },
  { text: "Not quite right? Open a quotation and click Request a revision, ask for a better price, another route or different dates.", to: "/portal/quotes" },
  { text: "Open any quotation and click Quotation document for the full PDF, ready to print or save.", to: "/portal/quotes" },
  { text: "Follow every shipment on Shipments: status, vessel or flight, ETD, ETA and PDD, all in one board.", to: "/portal/shipments" },
  { text: "Message the ExPac team on a shipment with the chat icon on Shipments, the whole conversation stays with the shipment.", to: "/portal/shipments" },
  { text: "Need something done on a shipment? Use the task icon on Shipments and the ExPac team picks it up straight away.", to: "/portal/shipments" },
  { text: "Sending goods to our warehouse? Pre-advise them so we're ready to receive, and follow them from receipt to shipment.", to: "/portal/warehouse?view=preadvice" },
  { text: "Need goods out of the warehouse? Request a release for collection or delivery, with the date you need it.", to: "/portal/warehouse?view=requests" },
  { text: "Ship from stock: tick goods on the Warehouse Overview and request a quote to ship them, the cargo is filled in for you.", to: "/portal/warehouse" },
  { text: "Labelling, repacking, palletising or photos? Request a warehouse service on the goods you choose.", to: "/portal/warehouse?view=services" },
  { text: "See what your goods cost in storage so far this month on the Warehouse Overview, and every statement under Storage statements.", to: "/portal/warehouse?view=statements" },
  { text: "Keep private notes or share tasks with ExPac on Tasks & Notes, linked to a shipment or quotation.", to: "/portal/tasks" },
  { text: "Download your shipments, quotations, warehouse receipts and deliveries as CSV from Reports.", to: "/portal/reports" },
  { text: "Every delivered shipment has its signed proof of delivery, download it from Shipments.", to: "/portal/shipments" },
  { text: "Check our rates any time with Search Rates on your Tariff Sheet.", to: "/portal/rates" },
  { text: "Keep your company details up to date, and change your password: click your company name at the top right." },
  { text: "Search for any shipment by its number, AWB, B/L or container number with the search bar at the top." },
  { text: "Want more room? Unpin the sidebar with the pin next to the logo, it opens when you point at it." },
];

function dayIndex(): number {
  const d = new Date();
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

const TIP_SECONDS = 5;
const HIDE_KEY = "pt-tip-hidden-day";

/** The original card (customer portal). */
function ClassicTip({ pending, features }: { pending: Tip[]; features: Tip[] }) {
  const tips = [...pending, ...features];
  const [offset, setOffset] = useState(0);
  const start = dayIndex() % (pending.length > 0 ? pending.length : tips.length);
  const tip = tips[(start + offset) % tips.length];
  const isPending = (start + offset) % tips.length < pending.length;
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || isPending) return;
    const t = window.setTimeout(() => setOffset((o) => o + 1), TIP_SECONDS * 1000);
    return () => window.clearTimeout(t);
  }, [held, offset, isPending]);
  if (!tip) return null;
  return (
    <div
      className={`pt-tip${isPending ? " pending" : ""}`}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <div className="pt-tip-head">
        <span aria-hidden>{isPending ? "🔔" : "🎓"}</span>
        <b>{isPending ? "Waiting for you" : "Tip of the Day"}</b>
        <button type="button" className="pt-tip-next" onClick={() => setOffset((o) => o + 1)} title="Next tip" aria-label="Next tip">
          ›
        </button>
      </div>
      <p key={offset} className="tip-fade">
        {tip.text}
        {tip.to && (
          <>
            {" "}
            <Link to={tip.to}>Show me</Link>
          </>
        )}
      </p>
    </div>
  );
}

const SPARK = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
    <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
  </svg>
);

function hiddenToday(): boolean {
  try {
    return localStorage.getItem(HIDE_KEY) === String(dayIndex());
  } catch {
    return false;
  }
}

/** Dashboard › Tip of the Day, in the Motion AI style: a new tip each day,
 *  then the next every few seconds (held while pointed at). ‹ › step, ▾ lists
 *  every tip (what's waiting first, like Motion AI's chat list), × hides it
 *  until tomorrow. Customer and Supplier portals. */
export default function PortalTip({
  pending,
  features = FEATURE_TIPS,
  look = "classic",
}: {
  pending: Tip[];
  /** Supplier Portal passes its own. */
  features?: Tip[];
  /** "motion": the Motion AI style (Supplier Portal; customer portal to follow). */
  look?: "classic" | "motion";
}) {
  return look === "motion" ? <MotionTip pending={pending} features={features} /> : <ClassicTip pending={pending} features={features} />;
}

function MotionTip({ pending, features }: { pending: Tip[]; features: Tip[] }) {
  // Pending items lead the list, so the day's tip is often "what's waiting for you".
  const tips = [...pending, ...features];
  const n = tips.length;
  const [offset, setOffset] = useState(0);
  const start = dayIndex() % (pending.length > 0 ? pending.length : n || 1);
  const idx = n ? (((start + offset) % n) + n) % n : 0;
  const tip = tips[idx];
  const isPending = idx < pending.length;
  const [held, setHeld] = useState(false);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(hiddenToday);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A "Waiting for you" item stays up until it is dealt with (it then drops
    // off the pending list); only the arrows move past it.
    if (held || open || isPending || hidden) return;
    const t = window.setTimeout(() => setOffset((o) => o + 1), TIP_SECONDS * 1000);
    return () => window.clearTimeout(t);
  }, [held, open, offset, isPending, hidden]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const go = (to: number) => setOffset((o) => o + (to - idx));
  const hide = (v: boolean) => {
    setHidden(v);
    try {
      if (v) localStorage.setItem(HIDE_KEY, String(dayIndex()));
      else localStorage.removeItem(HIDE_KEY);
    } catch {
      /* private mode */
    }
  };

  if (!tip) return null;
  if (hidden)
    return (
      <button type="button" className="pt-mtip-show" onClick={() => hide(false)} title="Show Tip of the Day">
        {SPARK} {pending.length ? `Waiting for you (${pending.length})` : "Tip of the Day"}
      </button>
    );

  const item = (t: Tip, i: number) => (
    <button
      key={i}
      type="button"
      className={i === idx ? "on" : undefined}
      onClick={() => {
        go(i);
        setOpen(false);
      }}
    >
      {t.text}
    </button>
  );

  return (
    <div
      ref={ref}
      className="pt-mtip"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="pt-mtip-title">
        {SPARK}
        {isPending ? "Waiting for you" : "Tip of the Day"}
      </span>
      <div className={`pt-mtip-pick${isPending ? " pending" : ""}`}>
        <p key={idx} className="tip-fade">
          {tip.text}
          {tip.to && (
            <>
              {" "}
              <Link to={tip.to}>Show me</Link>
            </>
          )}
        </p>
        <button type="button" className="pt-mtip-list" onClick={() => setOpen((v) => !v)} aria-label="All tips" aria-expanded={open} title="All tips">
          ▾
        </button>
      </div>
      <span className="pt-mtip-count">
        {idx + 1} / {n}
      </span>
      <button type="button" className="pt-mtip-ctl" onClick={() => go(idx - 1)} title="Previous tip" aria-label="Previous tip">
        ‹
      </button>
      <button type="button" className="pt-mtip-ctl" onClick={() => go(idx + 1)} title="Next tip" aria-label="Next tip">
        ›
      </button>
      <button type="button" className="pt-mtip-ctl" onClick={() => hide(true)} title="Hide until tomorrow" aria-label="Hide until tomorrow">
        ×
      </button>
      {open && (
        <div className="pt-mtip-menu" role="menu">
          {pending.length > 0 && (
            <>
              <b>Waiting for you</b>
              {pending.map((t, i) => item(t, i))}
              <b>Tips</b>
            </>
          )}
          {features.map((t, i) => item(t, pending.length + i))}
        </div>
      )}
    </div>
  );
}
