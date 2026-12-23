import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { dragHasFiles, matchesAccept, takeDrag } from "../lib/fileDrag";
import { useToast } from "./Toast";

/** A place files can be dropped. By default they go to the file input inside
 *  it, exactly as if they were chosen there (same accept, size checks and
 *  upload). With `onFiles` they go to that instead. `within` widens where a
 *  drop counts to the closest matching parent, e.g. the whole ".modal". */
export default function DropArea({
  onFiles,
  within,
  as: Tag = "div",
  className = "",
  disabled = false,
  children,
}: {
  onFiles?: (files: File[]) => void;
  within?: string;
  as?: "div" | "li";
  className?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  const { error } = useToast();

  function give(files: File[]) {
    if (!files.length) return;
    if (onFiles) return onFiles(files);
    const input = box.current?.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) return;
    if (input.disabled) return error("Still uploading, try again in a moment");
    const fits = files.filter((f) => matchesAccept(f, input.accept));
    if (!fits.length) return error("That type of file can't be added here");
    if (!input.multiple && files.length > 1) error(`Only one file fits here, used ${fits[0].name}`);
    else if (fits.length < files.length) error(`Skipped ${files.length - fits.length} file(s) of a type that can't be added here`);
    const dt = new DataTransfer();
    (input.multiple ? fits : fits.slice(0, 1)).forEach((f) => dt.items.add(f));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const latest = useRef(give);
  useEffect(() => {
    latest.current = give;
  });

  useEffect(() => {
    const host = (within && box.current?.closest<HTMLElement>(within)) || box.current;
    if (!host || disabled) return;
    // An area inside this one that already took the file wins.
    const mine = (e: DragEvent) => dragHasFiles(e) && !e.defaultPrevented;
    const onOver = (e: DragEvent) => {
      if (!mine(e)) return setOver(false);
      takeDrag(e);
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      setOver(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!host.contains(e.relatedTarget as Node | null)) setOver(false);
    };
    const onDrop = (e: DragEvent) => {
      setOver(false);
      if (!mine(e)) return;
      takeDrag(e);
      latest.current([...(e.dataTransfer?.files ?? [])]);
    };
    host.addEventListener("dragover", onOver);
    host.addEventListener("dragleave", onLeave);
    host.addEventListener("drop", onDrop);
    return () => {
      host.removeEventListener("dragover", onOver);
      host.removeEventListener("dragleave", onLeave);
      host.removeEventListener("drop", onDrop);
      setOver(false);
    };
  }, [within, disabled]);

  return (
    <Tag ref={box as Ref<HTMLDivElement & HTMLLIElement>} className={`drop-area${over ? " on" : ""}${className ? ` ${className}` : ""}`}>
      {children}
    </Tag>
  );
}
