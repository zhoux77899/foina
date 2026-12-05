import type { ReactNode, Ref } from "react";
import { isLanguagePreference, isThemePreference, type LanguagePreference, type ThemePreference } from "../shared/desktop";
import { Button } from "./board-ui/buttons";
import { Select, SelectItem } from "./board-ui/select";
import { BackGlyph, LanguageGlyph, ThemeGlyph } from "./icons";
import type { Messages } from "./messages";

export function SettingsSidebar({ messages, back, backRef }: {
  messages: Messages;
  back: () => void;
  backRef: Ref<HTMLButtonElement>;
}) {
  return (
    <aside className="settings-rail" aria-labelledby="settings-heading" data-testid="settings-sidebar">
      <Button className="action settings-back" data-testid="settings-back" ref={backRef} onClick={back}>
        <span className="action-content"><BackGlyph />{messages.back}</span>
      </Button>
    </aside>
  );
}

export function Settings({ messages, languagePreference, themePreference, busy, changeLanguage, changeTheme, children }: {
  messages: Messages;
  languagePreference: LanguagePreference;
  themePreference: ThemePreference;
  busy: boolean;
  changeLanguage: (preference: LanguagePreference) => void;
  changeTheme: (preference: ThemePreference) => void;
  children?: ReactNode;
}) {
  return (
    <main className="surface settings" aria-labelledby="settings-heading" data-testid="settings-page">
      <h1 className="sr-only" id="settings-heading">{messages.settings}</h1>
      <div className="settings-content">
        <div className="settings-sheet">
          <div className="setting-row">
            <span className="setting-label" id="theme-label"><ThemeGlyph />{messages.theme}</span>
            <Select
              aria-labelledby="theme-label"
              triggerTestId="settings-theme"
              value={themePreference}
              pending={busy}
              onChange={(next) => { if (isThemePreference(next)) changeTheme(next); }}
            >
              <SelectItem id="system">{messages.followSystem}</SelectItem>
              <SelectItem id="light">{messages.lightTheme}</SelectItem>
              <SelectItem id="dark">{messages.darkTheme}</SelectItem>
            </Select>
          </div>
          <div className="setting-row">
            <span className="setting-label" id="language-label"><LanguageGlyph />{messages.language}</span>
            <Select
              aria-labelledby="language-label"
              triggerTestId="settings-language"
              value={languagePreference}
              pending={busy}
              onChange={(next) => { if (isLanguagePreference(next)) changeLanguage(next); }}
            >
              <SelectItem id="system">{messages.followSystem}</SelectItem>
              <SelectItem id="en" textValue={messages.english}><span lang="en">{messages.english}</span></SelectItem>
              <SelectItem id="zh-Hans" textValue={messages.simplifiedChinese}><span lang="zh-Hans">{messages.simplifiedChinese}</span></SelectItem>
            </Select>
          </div>
          {children}
        </div>
      </div>
    </main>
  );
}
