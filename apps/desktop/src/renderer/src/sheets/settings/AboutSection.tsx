import { useState } from "react";
import { describeUpdate } from "../../../../shared/updates";
import textureManifest from "../../../public/textures/manifest.json";
import controls from "../../components/controls.module.css";
import { useUpdates } from "../../updates/useUpdates";
import { ErrorText, Section } from "./Section";
import styles from "./settings.module.css";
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
// Chakra Petch and Martian Mono are SIL OFL 1.1; their licence text ships beside the page (licenses/).
const CHAKRA = "https://github.com/m4rc1e/Chakra-Petch";
const MARTIAN = "https://github.com/evilmartians/mono";
const OFL = "https://openfontlicense.org/";
const LUCIDE = "https://lucide.dev/";
const ISC = "https://lucide.dev/license";

/**
 * The version, the data and log folders, and the credits. Links open in the browser: the window
 * never navigates, and main sends https links opened in a new window to the default browser.
 */
function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a className={styles.link} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** The version, the update row, the data and log folders, and the credits. */
export function AboutSection() {
  const info = useAppInfo();
  const [error, setError] = useState<unknown>(null);
  const logs = info.data?.logsDir;

  return (
    <Section id="about">
      {info.data && (
        <dl className={styles.facts}>
          <div>
            <dt>Kepler</dt>
            <dd>{`Version ${info.data.version}`}</dd>
          </div>
          <div>
            <dt>Data folder</dt>
            <dd className={styles.path}>{info.data.dataDir}</dd>
          </div>
        </dl>
      )}
      <div className={styles.actions}>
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
      </div>
      <ErrorText error={error} />

      <UpdatesBlock />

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
        Type set in <ExternalLink href={CHAKRA}>Chakra Petch</ExternalLink> by Cadson Demak and{" "}
        <ExternalLink href={MARTIAN}>Martian Mono</ExternalLink> by Evil Martians, licensed under
        the <ExternalLink href={OFL}>SIL Open Font License 1.1</ExternalLink>.
      </p>
      <p className={styles.text}>
        Icons from <ExternalLink href={LUCIDE}>Lucide</ExternalLink>, licensed under the{" "}
        <ExternalLink href={ISC}>ISC License</ExternalLink>.
      </p>
    </Section>
  );
}

/**
 * The update row: where things stand, in words (never colour alone), and the action that fits.
 * Check for updates while nothing is under way; Restart to update once a version is ready, even
 * after its notice was dismissed.
 */
function UpdatesBlock() {
  const { snapshot, check, restart } = useUpdates();
  const [error, setError] = useState<unknown>(null);
  if (!snapshot) return null;
  const { status } = snapshot.state;
  const busy = status === "checking" || status === "downloading" || status === "restarting";

  return (
    <>
      <h3 className={styles.subheading}>Updates</h3>
      <p className={styles.text} role="status">
        {describeUpdate(snapshot)}
      </p>
      {status === "ready" && (
        <p className={styles.text}>
          Restarting ends the Kepler that Claude runs too. Afterwards, restart Claude Desktop, and
          in an open Claude Code session run /mcp to reconnect Kepler. New sessions are fine.
        </p>
      )}
      {status !== "unavailable" && (
        <div className={styles.actions}>
          {status === "ready" ? (
            <button
              type="button"
              className={controls.primary}
              onClick={() => {
                setError(null);
                restart().catch(setError);
              }}
            >
              Restart to update
            </button>
          ) : (
            <button
              type="button"
              className={controls.secondary}
              disabled={busy}
              onClick={() => {
                setError(null);
                check().catch(setError);
              }}
            >
              Check for updates
            </button>
          )}
        </div>
      )}
      <ErrorText error={error} />
    </>
  );
}
