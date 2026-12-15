// The saved email signature, shown under an accounts mail's message.
/** Under the Message box: the signature that will be added, as it will look. */
export default function SignaturePreview({ signature }: { signature: string }) {
  if (!signature) {
    return <span className="hint">No email signature is saved (Settings › Email), so none is added.</span>;
  }
  return (
    <div className="field">
      <label>Signature (added below the message)</label>
      <div
        style={{ border: "1px solid var(--border, #ddd)", borderRadius: 8, padding: "10px 12px", maxHeight: 220, overflow: "auto", background: "#fff" }}
        dangerouslySetInnerHTML={{ __html: signature }}
      />
    </div>
  );
}
