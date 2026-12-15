// Accounts mail (an emailed invoice / credit note / deposit request, and the
// statement of account) goes out like every other customer mail: the saved
// signature under the message, the Settings › Email sender name and reply-to.
import { useCompanySettings } from "./hooks";
import { EMAIL_BODY_STYLE } from "./mailStyle";
import { signatureText } from "./mailTemplates";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

export interface MailIdentity {
  /** The saved signature's HTML, "" when none is saved. */
  signature: string;
  fromName?: string;
  replyTo?: string;
}

/** The saved signature, sender name and reply-to; `loading` until read. */
export function useMailIdentity(): { identity: MailIdentity; loading: boolean } {
  const q = useCompanySettings();
  const s = q.data;
  return {
    loading: q.isLoading,
    identity: {
      signature: s?.mail_signature_html?.trim() || "",
      fromName: s?.mail_sender_name?.trim() || undefined,
      replyTo: s?.mail_reply_to?.trim() || undefined,
    },
  };
}

/** With a saved signature, a default message's own "Kind regards, ExPac
 *  Forwarding" (its last sign-off line and what follows) is dropped. */
export function withoutSignOff(body: string, signature: string): string {
  if (!signature) return body;
  const lines = body.split("\n");
  let cut = -1;
  lines.forEach((l, i) => {
    if (/^(thank you|kind regards)\b/i.test(l.trim())) cut = i;
  });
  return cut === -1 ? body : lines.slice(0, cut).join("\n").trimEnd();
}

/** The text and HTML parts of a plain message with the signature under it. */
export function accountsMailParts(body: string, signature: string): { text: string; html: string } {
  const text = signature ? `${body.trimEnd()}\n\n${signatureText(signature)}` : body;
  const html =
    `<div style="${EMAIL_BODY_STYLE}"><div style="white-space:pre-line">${esc(body.trimEnd())}</div>` +
    (signature ? `<br>${signature}` : "") +
    `</div>`;
  return { text, html };
}
