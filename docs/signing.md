# Code signing the Windows installer (SignPath)

Kepler applies for free code signing from [SignPath Foundation](https://signpath.org) (open-source programme; the
certificate is issued to "SignPath Foundation", the signing service is [SignPath.io](https://about.signpath.io)).
This page is the maintainer's checklist. Until SignPath accepts the project and the steps in "Switch it on" are done,
releases are unsigned exactly as before: every signing step in `.github/workflows/release.yml` is skipped.

## How a signed release works

```
tag vX.Y.Z -> Release workflow builds Kepler-Setup-X.Y.Z.exe (unsigned) on windows-latest
           -> uploads it as the artifact "unsigned-installer"
           -> SignPath checks the run (GitHub-hosted, this repo) and waits for a person to approve
           -> the signed installer comes back
           -> scripts/refresh-update-files.mjs puts it in place and makes latest.yml, .blockmap and
              .sha256 again from the signed file (signing changes the bytes, so the old ones are wrong)
           -> the workflow checks the signature is Valid, then the draft release is made as usual
```

`scripts/refresh-update-files.mjs` uses the same block map code as electron-builder. Run on the released
v0.1.0-beta.2.1 installer, it gave a block map and `latest.yml` byte-for-byte identical to the released ones.

## Apply (the maintainer does this; nothing here is automated)

1. Read the [terms](https://signpath.org/terms) and check each condition against this repo (the PR that added this page
   lists them).
2. Turn on two-step sign-in (MFA) on GitHub, and again on SignPath once there is an account: the terms require it for
   every team member.
3. Submit the form at <https://signpath.org/apply>, using the text in the PR description.
4. Wait for the answer. The terms give no promised time and no appeal; SignPath may refuse.

## Switch it on (after SignPath accepts)

SignPath will have you create an organization and a project. Then:

1. In SignPath, add the trusted build system **GitHub.com** to the organization and link it to the project
   ([docs](https://docs.signpath.io/trusted-build-systems/github)).
2. In the project, add an artifact configuration with the contents of `.signpath/artifact-configuration.xml` and make it
   the default one. Add a signing policy that requires manual approval (the terms demand approval of every release).
3. Create an API token for a user that may submit requests to that project and policy.
4. In this repo, **Settings > Secrets and variables > Actions**:
   - secret `SIGNPATH_API_TOKEN`: the API token from step 3
   - variable `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`: the values from
     SignPath (none of them is a secret)
   - variable `SIGNPATH_SIGNING` = `true`, last: this is the switch
5. Push a tag as usual (`-beta.N` first). Approve the request on signpath.io within 90 minutes, or the build fails;
   re-run the workflow to ask again.
6. Install the draft's installer, check Properties > Digital Signatures, and that an older Kepler updates to it
   (`latest.yml` and the `.blockmap` were remade, so this is the thing to try) before publishing the draft.

Setting `SIGNPATH_SIGNING` back to anything else returns to unsigned releases.

## Known limits (not hidden)

- Only the installer is signed. Inside it, `Kepler.exe`, its `.dll` files and the uninstaller are not signed, because
  SignPath was asked to sign the installer file only. The SignPath documentation does not say whether it signs files
  inside an NSIS installer, so this is unverified. Signing the unpacked app before electron-builder packs it
  (`release/win-unpacked`) is a second stage that can be added later.
- Windows SmartScreen builds reputation over time; a new certificate or app can still warn at first.
- The metadata check in `.signpath/artifact-configuration.xml` (product name Kepler, product version and file version
  equal to the app version, company name Kepler) matches what electron-builder writes now. If SignPath rejects the
  first request on metadata, read its message and relax or correct that file; it is pasted into SignPath, so the
  workflow does not change.
- Optional, after the first signed release has been tried: add `publisherName` to `win` in `electron-builder.yml`
  (the certificate's subject name) so that an installed Kepler only accepts updates signed by that publisher. Not
  done here: a wrong name would stop every update.
