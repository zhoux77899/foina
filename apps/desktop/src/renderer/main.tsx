import { createRoot } from "react-dom/client";
import { desktopTitleBarHeight, resolveSystemLanguage, type DesktopState } from "../shared/desktop";
import { App } from "./app";
import "./styles.css";

async function mountDesktop() {
  const host = document.getElementById("root");
  if (!host) throw new Error("Desktop renderer root is missing");

  document.documentElement.style.setProperty("--titlebar-height", `${desktopTitleBarHeight}px`);
  const root = createRoot(host);
  try {
    root.render(<App initialState={await window.foina.getState()} />);
  } catch {
    const fallback: DesktopState = {
      activeWorkspace: null,
      openWorkspaces: [],
      recentWorkspaces: [],
      languagePreference: "system",
      themePreference: "system",
      language: resolveSystemLanguage(navigator.languages),
      storageError: null,
    };
    root.render(<App initialState={fallback} startupFailed />);
  }
}

void mountDesktop();
