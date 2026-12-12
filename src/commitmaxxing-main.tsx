import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/syne/latin-700.css";
import "@fontsource/syne/latin-800.css";
import "@fontsource-variable/manrope";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "./styles.css";
import CommitMaxxing from "./CommitMaxxing";

createRoot(document.getElementById("root")!).render(<StrictMode><CommitMaxxing /></StrictMode>);
