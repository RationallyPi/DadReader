import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./style.css";

// The browser's own menu (Back, Reload) makes no sense here, except for pasting into a box.
window.addEventListener("contextmenu", (e) => {
  const writing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
  if (!writing) e.preventDefault();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
