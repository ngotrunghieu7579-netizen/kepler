import { useEffect, useRef } from "react";
import controls from "../../components/controls.module.css";
import { documentOf } from "../../components/realm";
import { useHostMutation } from "../../data/mutations";
import { useIgnoredPaths, useRefreshSettings } from "../../data/queries";
import { ErrorText, fileName, Rows, Section, SettingRow, sectionDomId } from "./Section";
import styles from "./settings.module.css";
import { IGNORED_COPY } from "./settings-copy";

/**
 * Folders marked "not a project". Un-ignore lets Claude Code ask about the folder again. They are
 * the person's own folders, so each one is shown by its name with its full location as the line:
 * that is content, not a Kepler file. The page itself is the rarely visited part, so its list
 * is not folded away again behind More options.
 */
export function IgnoredFoldersSection() {
  const ignored = useIgnoredPaths();
  const refresh = useRefreshSettings();
  const unignore = useHostMutation("unignorePath");
  const paths = ignored.data ?? [];

  // An un-ignored folder's row goes away with the button that had focus: focus goes to the button
  // that took its place (or the one before it), and to the page's heading when none is left,
  // never <body>. Focus the person moved elsewhere meanwhile is left alone.
  const focusAfter = useRef<number | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the list changes
  useEffect(() => {
    const at = focusAfter.current;
    if (at === null) return;
    focusAfter.current = null;
    const page = documentOf(root.current);
    const active = page.activeElement;
    if (active !== null && active !== page.body) return;
    const section = page.getElementById(sectionDomId("ignored-folders"));
    const buttons = section?.querySelectorAll<HTMLButtonElement>("button");
    const next = buttons && buttons.length > 0 ? buttons[Math.min(at, buttons.length - 1)] : null;
    (next ?? page.getElementById(`${sectionDomId("ignored-folders")}-title`))?.focus({
      preventScroll: true,
    });
  }, [ignored.data]);

  return (
    <Section
      id="ignored-folders"
      description="Memento skips these folders when suggesting projects. Remove a folder from this list to allow suggestions again."
    >
      <span ref={root} hidden />
      {ignored.isSuccess && paths.length === 0 && (
        <p className={styles.empty}>{IGNORED_COPY.empty}</p>
      )}
      {paths.length > 0 && (
        <Rows>
          {paths.map((p, index) => (
            <SettingRow key={p.path} title={fileName(p.path)} help={p.path}>
              <button
                type="button"
                className={controls.secondary}
                aria-disabled={unignore.isPending || undefined}
                onClick={() => {
                  if (unignore.isPending) return;
                  unignore.mutate(
                    { path: p.path },
                    {
                      onSuccess: () => {
                        focusAfter.current = index;
                        refresh("ignoredPaths");
                      },
                    },
                  );
                }}
              >
                Un-ignore
              </button>
            </SettingRow>
          ))}
        </Rows>
      )}
      <ErrorText error={unignore.error ?? ignored.error} />
    </Section>
  );
}
