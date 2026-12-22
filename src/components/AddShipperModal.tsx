import { useState, type FormEvent } from "react";
import Modal from "./Modal";

export interface NewShipper {
  company: string;
  contact: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
}

/** Quick-create a shipper where one is being picked (Quote Builder, a master's
 *  houses). The full record can be filled in later from the customer or
 *  Suppliers: it saves to the same suppliers table. */
export default function AddShipperModal({
  busy,
  hint,
  withAddress,
  onSave,
  onClose,
}: {
  busy: boolean;
  hint: string;
  withAddress?: boolean;
  onSave: (v: NewShipper) => void;
  onClose: () => void;
}) {
  const [company, setCompany] = useState("");
  const [contact, setContact] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!company.trim()) return;
    onSave({
      company: company.trim(),
      contact: contact.trim() || null,
      email: email.trim() || null,
      phone: phone.trim() || null,
      address: address.trim() || null,
    });
  }

  return (
    <Modal title="Add Shipper" onClose={onClose}>
      <form onSubmit={onSubmit}>
        <div className="field">
          <label>Company</label>
          <input autoFocus value={company} onChange={(e) => setCompany(e.target.value)} required />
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
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {withAddress && (
          <div className="field">
            <label>Address</label>
            <textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
        )}
        <span className="hint">{hint}</span>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
          <button type="submit" className="btn" disabled={busy || !company.trim()}>
            {busy ? "Saving…" : "Add Shipper"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
