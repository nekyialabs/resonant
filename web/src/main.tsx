import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/lora/400.css";
import "@fontsource/lora/500.css";
import "@fontsource/lora/600.css";
import "@fontsource/lora/400-italic.css";
import "./styles.css";
import "./ui.css";
import "./everyday.css";
import "./chat-extras.css";
import "./reading.css";
import "./live-work.css";
import "./mobile.css";
import "./topbar.css";
import "./theme";
import { registerServiceWorker } from "./pwa";
import { capturePromptLink } from "./promptLink";

// A prompt link (/new?prompt=…) is read before anything draws, and the address becomes #new.
capturePromptLink();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

registerServiceWorker();
