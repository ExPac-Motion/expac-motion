import { useEffect, useRef, useState } from "react";
import { dragHasFiles as hasFiles, isDragTaken } from "./fileDrag";

/** Files dropped anywhere on the screen, or pasted with Ctrl+V, go to onFiles
 *  instead of being opened by the browser. While a dialog is open nothing is
 *  taken. Returns whether a file is being dragged over the screen. */
export function useFileDrop(onFiles: (files: File[]) => void, enabled: boolean): boolean {
  const [dragging, setDragging] = useState(false);
  const take = useRef(onFiles);
  useEffect(() => {
    take.current = onFiles;
  });
  useEffect(() => {
    if (!enabled) return;
    const dialogOpen = () => !!document.querySelector(".modal");
    // dragenter / dragleave fire for every element crossed.
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      if (!dialogOpen()) setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e) || isDragTaken(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = dialogOpen() ? "none" : "copy";
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (!dialogOpen() && !isDragTaken(e)) take.current([...(e.dataTransfer?.files ?? [])]);
    };
    const paste = (e: ClipboardEvent) => {
      if (!e.clipboardData?.files.length || dialogOpen()) return;
      e.preventDefault();
      take.current([...e.clipboardData.files]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, [enabled]);
  return dragging;
}
