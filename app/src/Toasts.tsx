import { useEffect } from "react";
import type { Report } from "./engine";

const SHOWN_MS = 9000;

export interface Toast {
  id: number;
  text: string;
  bad?: boolean;
  action?: { text: string; run: () => void };
}

export const papers = (n: number) => (n === 1 ? "1 paper" : `${n.toLocaleString()} papers`);

export type News = Omit<Toast, "id">;

/** What to say about an import. Files that failed are listed in full under About. */
export function announce(report: Report): News[] {
  const out: News[] = [];
  const [first] = report.names;
  if (report.added === 1) out.push({ text: `“${first}” was imported successfully.` });
  if (report.added > 1) {
    out.push({
      text: `${papers(report.added)} were imported successfully, including “${first}”.`,
    });
  }
  const known = report.duplicates + report.unchanged;
  if (known > 0) {
    out.push({ text: `${papers(known)} ${known === 1 ? "was" : "were"} already in your library.` });
  }
  if (report.blank_pages > 0) {
    const n = report.blank_pages;
    out.push({
      bad: true,
      text: `${n === 1 ? "1 page has" : `${n.toLocaleString()} pages have`} no readable text, so searches can't find ${n === 1 ? "it" : "them"}.`,
    });
  }
  const [failure] = report.failed;
  if (failure) {
    const name = failure.path.split("/").at(-1);
    const more = report.failed.length - 1;
    out.push({
      bad: true,
      text: `“${name}”${more ? ` and ${more} more` : ""} could not be imported. See Settings for the reason.`,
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
      {toast.action && (
        <button
          className="undo"
          onClick={() => {
            toast.action!.run();
            onClose(toast.id);
          }}
        >
          {toast.action.text}
        </button>
      )}
      <button className="close" aria-label="Dismiss" onClick={() => onClose(toast.id)}>
        ×
      </button>
    </div>
  );
}
