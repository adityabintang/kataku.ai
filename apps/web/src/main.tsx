/// <reference types="vite/client" />
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
const render = (page: React.ReactNode) => root.render(<React.StrictMode>{page}</React.StrictMode>);

// The component gallery exists only in development; production builds drop this branch.
if (import.meta.env.DEV && location.pathname === "/dev/komponen") {
  void import("./chat/Gallery").then(({ default: Gallery }) => render(<Gallery />));
} else {
  render(<App />);
}
