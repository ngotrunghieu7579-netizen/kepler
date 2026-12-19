import { useState } from "react";
import textureManifest from "../../../public/textures/manifest.json";
import { CHECKLIST_COPY } from "../../checklist/checklist-copy";
import { checklistAllDone } from "../../checklist/GetStarted";
import controls from "../../components/controls.module.css";
import { useKeepFocus } from "../../components/keep-focus";
import { updateOnboarding, useOnboarding } from "../../data/onboarding";
import { rpc } from "../../host";
import { diagnosticsExtra } from "../../recovery/host-state";
import { useAppState } from "../../state/app-state";
import { TOUR_COPY } from "../../tour/tour-copy";
import { ErrorText, Result, Rows, Section, SettingRow } from "./Section";
import styles from "./settings.module.css";
import { ABOUT_COPY } from "./settings-copy";
import { openFolderOrSay, useAppInfo } from "./useAppInfo";

// The planet textures are CC BY 4.0: the credit must stay here (space spec §6.4). The list comes
// from the manifest `pnpm textures` writes, so a source added there is credited here.
const LICENCE_PAGES: Record<string, string> = {
  "CC BY 4.0": "https://creativecommons.org/licenses/by/4.0/",
  CC0: "https://creativecommons.org/publicdomain/zero/1.0/",
};
const SOURCE_PAGES: Record<string, { href: string; what: string; note?: string }> = {
  "Solar System Scope": {
    href: "https://www.solarsystemscope.com/textures/",
    what: "Planet textures by",
    note: ", based on NASA imagery",
  },
  "Poly Haven": { href: "https://polyhaven.com/", what: "Moon detail texture by" },
  "Screaming Brain Studios": {
    href: "https://opengameart.org/content/planet-surface-textures",
    what: "Surface textures by",
  },
};
// Geist and Geist Mono are SIL OFL 1.1; their licence text ships beside the page (licenses/).
const GEIST = "https://github.com/vercel/geist-font";
const OFL = "https://openfontlicense.org/";
const LUCIDE = "https://lucide.dev/";
// The agents' marks (components/brand/README.md): Simple Icons' path data is CC0; GitHub Copilot's
// comes from Primer Octicons and the full-colour Gemini and Antigravity marks from LobeHub Icons, both MIT, whose licence texts
// ship in licenses/.
const SIMPLE_ICONS = "https://simpleicons.org/";
const OCTICONS = "https://primer.style/foundations/icons";
const LOBEHUB = "https://github.com/lobehub/lobe-icons";
const MIT = "https://opensource.org/license/mit";
const ISC = "https://lucide.dev/license";

/**
 * A link out. Links open in the browser: the window never navigates, and main sends https links
 * opened in a new window to the default browser.
 */
export function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a className={styles.link} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/**
 * The version, a way to open the data and log folders, a tour, and the credits. Updates have their
 * own page. The data folder's location is Kepler's own, so it is never printed: a button opens it.
 */
export function AboutSection() {
  const [, dispatch] = useAppState();
  const info = useAppInfo();
  const [error, setError] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);
  const logs = info.data?.logsDir;
  const dir = info.data?.dataDir;
  // Get started was dismissed with something left on it: it can be brought back.
  const onboarding = useOnboarding();
  const [shownAgain, setShownAgain] = useState(false);
  // Show it again goes with its row: focus goes to the line that says so, never <body>.
  const keep = useKeepFocus<HTMLParagraphElement>();
  const canShowChecklist =
    onboarding.loaded &&
    onboarding.value.checklistDismissed === true &&
    !checklistAllDone(onboarding.value.checklistTicks);

  return (
    <Section id="about" onFocus={keep.onFocus}>
      <Rows>
        <SettingRow title="App version" help={info.data ? `Version ${info.data.version}` : "…"} />
        <SettingRow title={ABOUT_COPY.dataTitle}>
          <button
            type="button"
            className={controls.secondary}
            disabled={!dir}
            onClick={() => {
              setError(null);
              if (dir) openFolderOrSay(dir, setError);
            }}
          >
            {ABOUT_COPY.openData}
          </button>
        </SettingRow>
        <SettingRow title={ABOUT_COPY.logsTitle}>
          <button
            type="button"
            className={controls.secondary}
            disabled={!logs}
            onClick={() => {
              setError(null);
              if (logs) openFolderOrSay(logs, setError);
            }}
          >
            Open log folder
          </button>
        </SettingRow>
        <SettingRow title={ABOUT_COPY.diagnosticsTitle} help={ABOUT_COPY.diagnosticsHelp}>
          <button
            type="button"
            className={controls.secondary}
            onClick={async () => {
              setError(null);
              setCopied(false);
              try {
                await window.kepler.copyDiagnostics?.(await diagnosticsExtra(rpc));
                setCopied(true);
              } catch (e) {
                setError(e);
              }
            }}
          >
            Copy diagnostics
          </button>
        </SettingRow>
      </Rows>
      <h3 className={styles.subheading}>Getting started</h3>
      <Rows>
        <SettingRow title={TOUR_COPY.settingsTitle} help={TOUR_COPY.settingsText}>
          <button
            type="button"
            className={controls.secondary}
            onClick={() => {
              // The sheet goes first, so the tour shows the space.
              dispatch({ type: "closeSheet" });
              dispatch({ type: "startTour" });
            }}
          >
            {TOUR_COPY.settingsButton}
          </button>
        </SettingRow>
        {canShowChecklist && (
          <SettingRow title={CHECKLIST_COPY.settingsTitle} hint={CHECKLIST_COPY.settingsText}>
            <button
              type="button"
              className={controls.secondary}
              onClick={() => {
                updateOnboarding({ checklistDismissed: false });
                setShownAgain(true);
              }}
            >
              {CHECKLIST_COPY.settingsButton}
            </button>
          </SettingRow>
        )}
      </Rows>
      <ErrorText error={error} />
      <Result>{copied ? ABOUT_COPY.copied : ""}</Result>
      <Result ref={keep.holder}>{shownAgain ? CHECKLIST_COPY.shownAgain : ""}</Result>

      <h3 className={styles.subheading}>Credits</h3>
      {textureManifest.credits.map(({ source, licence }) => {
        const page = SOURCE_PAGES[source];
        const licencePage = LICENCE_PAGES[licence];
        return (
          <p key={source} className={styles.text}>
            {page?.what ?? "Textures by"}{" "}
            {page ? <ExternalLink href={page.href}>{source}</ExternalLink> : source}
            {page?.note ?? ""}, licensed under{" "}
            {licencePage ? <ExternalLink href={licencePage}>{licence}</ExternalLink> : licence}.
          </p>
        );
      })}
      <p className={styles.text}>
        Type set in <ExternalLink href={GEIST}>Geist and Geist Mono</ExternalLink> by Vercel,
        licensed under the <ExternalLink href={OFL}>SIL Open Font License 1.1</ExternalLink>.
      </p>
      <p className={styles.text}>
        Icons from <ExternalLink href={LUCIDE}>Lucide</ExternalLink>, licensed under the{" "}
        <ExternalLink href={ISC}>ISC License</ExternalLink>.
      </p>
      <p className={styles.text}>
        Agent marks from <ExternalLink href={SIMPLE_ICONS}>Simple Icons</ExternalLink> (CC0), and
        GitHub Copilot's from <ExternalLink href={OCTICONS}>Primer Octicons</ExternalLink> and
        Antigravity's from <ExternalLink href={LOBEHUB}>LobeHub Icons</ExternalLink>, both licensed
        under the <ExternalLink href={MIT}>MIT License</ExternalLink>. Each mark is its owner's
        trademark and names the agent only.
      </p>
    </Section>
  );
}
