// Motion Inbox search filters (0299), in the header band beside the search.
import DateInput from "../../components/DateInput";
import { Popover } from "../../components/common";
import type { InboxSearchFilters } from "../../lib/types";
import { AI_CATEGORY_LABEL, EMPTY_FILTERS, filterCount } from "./shared";

export function SearchFilters({
  value,
  onChange,
  labels,
}: {
  value: InboxSearchFilters;
  onChange: (f: InboxSearchFilters) => void;
  labels: string[];
}) {
  const set = (p: Partial<InboxSearchFilters>) => onChange({ ...value, ...p });
  const n = filterCount(value);
  return (
    <Popover label="Filters" badge={n} size="md">
      {() => (
        <div className="inbox-filters">
          <label className="ui-pop-row">
            <span>From</span>
            <input value={value.from} onChange={(e) => set({ from: e.target.value })} placeholder="name, address or @domain" />
          </label>
          <label className="ui-pop-row">
            <span>To / Cc</span>
            <input value={value.to} onChange={(e) => set({ to: e.target.value })} placeholder="address or @domain" />
          </label>
          <div className="ui-pop-row">
            <span>On or after</span>
            <DateInput value={value.after} onChange={(v) => set({ after: v })} />
          </div>
          <div className="ui-pop-row">
            <span>On or before</span>
            <DateInput value={value.before} onChange={(v) => set({ before: v })} />
          </div>
          <label className="ui-pop-row">
            <span>Attachments</span>
            <select value={value.attach} onChange={(e) => set({ attach: e.target.value as InboxSearchFilters["attach"] })}>
              <option value="">Either</option>
              <option value="yes">With attachments</option>
              <option value="no">Without</option>
            </select>
          </label>
          <label className="ui-pop-row">
            <span>Linked to</span>
            <select value={value.linked} onChange={(e) => set({ linked: e.target.value as InboxSearchFilters["linked"] })}>
              <option value="">Anything or nothing</option>
              <option value="any">Any record</option>
              <option value="job">A shipment</option>
              <option value="quote">A quotation</option>
              <option value="client">A customer</option>
              <option value="supplier">A supplier / creditor</option>
              <option value="none">Nothing</option>
            </select>
          </label>
          <label className="ui-pop-row">
            <span>Status</span>
            <select value={value.status} onChange={(e) => set({ status: e.target.value as InboxSearchFilters["status"] })}>
              <option value="">Any</option>
              <option value="unread">Unread</option>
              <option value="needs">Needs reply</option>
              <option value="open">Open</option>
              <option value="waiting">Waiting</option>
              <option value="done">Done</option>
            </select>
          </label>
          <label className="ui-pop-row">
            <span>Type</span>
            <select value={value.kind} onChange={(e) => set({ kind: e.target.value as InboxSearchFilters["kind"] })}>
              <option value="">Any</option>
              {(Object.keys(AI_CATEGORY_LABEL) as (keyof typeof AI_CATEGORY_LABEL)[]).map((k) => (
                <option key={k} value={k}>
                  {AI_CATEGORY_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="ui-pop-row">
            <span>Label</span>
            <select value={value.label} onChange={(e) => set({ label: e.target.value })}>
              <option value="">Any</option>
              {labels.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          {n > 0 && (
            <button type="button" className="btn ghost small" onClick={() => onChange(EMPTY_FILTERS)}>
              Clear filters
            </button>
          )}
          <p className="hint">Filters also search older mail on the server.</p>
        </div>
      )}
    </Popover>
  );
}
