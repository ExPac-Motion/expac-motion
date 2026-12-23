/** Shared bits for drag and drop of files (DropArea, useFileDrop, main). */

/** Drag events a DropArea has taken, so the page behind it leaves them alone. */
const taken = new WeakSet<Event>();
export const takeDrag = (e: DragEvent) => {
  e.preventDefault();
  taken.add(e);
};
export const isDragTaken = (e: DragEvent) => taken.has(e);

export const dragHasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");

/** Does the file fit an input's accept list (".pdf,image/*")? */
export function matchesAccept(file: File, accept: string): boolean {
  const rules = accept
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  if (!rules.length) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return rules.some((r) => (r.startsWith(".") ? name.endsWith(r) : r.endsWith("/*") ? type.startsWith(r.slice(0, -1)) : type === r));
}

/** App-wide: a file dropped beside a drop area is ignored, instead of the
 *  browser opening it and leaving Motion. While files are dragged over the
 *  window, <body> has .dragging-files so every drop area shows itself. */
export function guardFileDrops() {
  let timer = 0;
  const clear = () => {
    window.clearTimeout(timer);
    document.body.classList.remove("dragging-files");
  };
  const plainInput = (e: DragEvent) => e.target instanceof HTMLInputElement && e.target.type === "file";
  window.addEventListener("dragover", (e) => {
    if (!dragHasFiles(e)) return;
    document.body.classList.add("dragging-files");
    window.clearTimeout(timer);
    timer = window.setTimeout(clear, 600);
    if (e.defaultPrevented || plainInput(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  });
  window.addEventListener("drop", (e) => {
    clear();
    if (dragHasFiles(e) && !e.defaultPrevented && !plainInput(e)) e.preventDefault();
  });
}
