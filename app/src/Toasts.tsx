import { useEffect } from "react";
import type { Report } from "./engine";

const SHOWN_MS = 9000;

export interface Toast {
  id: number;
  text: string;
  bad?: boolean;
}

const papers = (n: number) => (n === 1 ? "1 paper" : `${n.toLocaleString()} papers`);

/** What to say about papers that arrived through the watched folder. */
export function announce(report: Report): Omit<Toast, "id">[] {
  const out: Omit<Toast, "id">[] = [];
  const [first] = report.names;
  if (report.added === 1) out.push({ text: `“${first}” was imported successfully.` });
  if (report.added > 1) {
    out.push({
      text: `${papers(report.added)} were imported successfully, including “${first}”.`,
    });
  }
  if (report.duplicates > 0) {
    const verb = report.duplicates === 1 ? "was" : "were";
    out.push({
      text: `${papers(report.duplicates)} in the Watchlist folder ${verb} already in your library.`,
    });
  }
  const [failure] = report.failed;
  if (failure) {
    const name = failure.path.split("/").at(-1);
    const more = report.failed.length - 1;
    out.push({
      bad: true,
      text: `“${name}”${more ? ` and ${more} more` : ""} could not be imported: ${failure.reason}`,
    });
  }
  return out;
}

export function Toasts({ toasts, onClose }: { toasts: Toast[]; onClose: (id: number) => void }) {
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <Card key={t.id} toast={t} onClose={onClose} />
      ))}
    </div>
  );
}

function Card({ toast, onClose }: { toast: Toast; onClose: (id: number) => void }) {
  // The countdown only runs while the window is in front, so nothing is missed.
  useEffect(() => {
    let timer: number | undefined;
    const start = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => onClose(toast.id), SHOWN_MS);
    };
    const pause = () => window.clearTimeout(timer);
    if (document.hasFocus()) start();
    window.addEventListener("focus", start);
    window.addEventListener("blur", pause);
    return () => {
      pause();
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", pause);
    };
  }, [toast.id, onClose]);
  return (
    <div className={toast.bad ? "toast bad" : "toast"}>
      <span>{toast.text}</span>
      <button className="close" aria-label="Dismiss" onClick={() => onClose(toast.id)}>
        ×
      </button>
    </div>
  );
}
