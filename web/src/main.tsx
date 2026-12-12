import { StrictMode, useEffect } from "react";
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
import "./safety.css";
import "./backdrop.css";
import "./topbar.css";
import "./theme";
import { registerServiceWorker } from "./pwa";
import { Boundary } from "./components/ui/Boundary";
import { installErrorReporting } from "./errors";
import { capturePromptLink } from "./promptLink";
import { markOnce, markPainted } from "./perfMarks";

markOnce("clod:boot");
installErrorReporting();
// A prompt link (/new?prompt=…) is read before anything draws, and the address becomes #new.
capturePromptLink();

/** Marks the first frame with Resonant in it, for the speed bench (perfMarks.ts). */
function FirstFrame() {
  useEffect(() => markPainted("clod:first-frame"), []);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Boundary where="Resonant" page>
      <FirstFrame />
      <App />
    </Boundary>
  </StrictMode>,
);

registerServiceWorker();
