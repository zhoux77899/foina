import type { ReactNode, Ref } from "react";
import { isLanguagePreference, isThemePreference, type LanguagePreference, type ThemePreference } from "../shared/desktop";
import { Button } from "./board-ui/buttons";
import { Select, SelectItem } from "./board-ui/select";
import { BackGlyph, LanguageGlyph, ModelProvidersGlyph, SettingsGlyph, ThemeGlyph } from "./icons";
import type { Messages } from "./messages";

const settingsPages = ["general", "model-providers"] as const;
export type SettingsPage = typeof settingsPages[number];

const pageDetails = {
  general: { label: "settingsGeneral", Icon: SettingsGlyph },
  "model-providers": { label: "settingsModelProviders", Icon: ModelProvidersGlyph },
} as const;

export function SettingsSidebar({ messages, page, selectPage, back, backRef }: {
  messages: Messages;
  page: SettingsPage;
  selectPage: (page: SettingsPage) => void;
  back: () => void;
  backRef: Ref<HTMLButtonElement>;
}) {
  return (
    <nav className="settings-rail" aria-labelledby="settings-navigation-title" data-testid="settings-sidebar">
      <span className="sr-only" id="settings-navigation-title">{messages.settings}</span>
      <Button className="action settings-back" data-testid="settings-back" ref={backRef} onClick={back}>
        <span className="action-content"><BackGlyph />{messages.back}</span>
      </Button>
      <ul className="settings-navigation">
        {settingsPages.map((id) => {
          const { label, Icon } = pageDetails[id];
          return (
            <li key={id}>
              <Button
                className="action settings-navigation-button"
                data-testid={`settings-${id}`}
                aria-current={page === id ? "page" : undefined}
                onClick={() => selectPage(id)}
              >
                <span className="action-content"><Icon />{messages[label]}</span>
              </Button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function Settings({ messages, page, languagePreference, themePreference, busy, changeLanguage, changeTheme, children }: {
  messages: Messages;
  page: SettingsPage;
  languagePreference: LanguagePreference;
  themePreference: ThemePreference;
  busy: boolean;
  changeLanguage: (preference: LanguagePreference) => void;
  changeTheme: (preference: ThemePreference) => void;
  children?: ReactNode;
}) {
  return (
    <main className="surface settings" aria-labelledby={`settings-${page}-title`} data-testid="settings-page">
      <div className="settings-content" hidden={page !== "general"}>
        <div className="settings-sheet">
          <h1 className="settings-title" id="settings-general-title">{messages.settingsGeneral}</h1>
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
        </div>
      </div>
      <div className="settings-content" hidden={page !== "model-providers"}>
        <div className="settings-sheet">
          <h1 className="settings-title" id="settings-model-providers-title">{messages.settingsModelProviders}</h1>
          {children}
        </div>
      </div>
    </main>
  );
}
