// The users' own API keys, in the operating system's credential store and nowhere else: never a
// file, never the database, never an error or a log. Environment keys are not looked at.
import { createRequire } from "node:module";
import { KeplerError } from "../errors.js";
import { type KeyProvider, PROVIDER_NAME } from "./types.js";

const SERVICE = "Memento";

export interface KeyStore {
  get(account: string): string | null;
  set(account: string, value: string): void;
  delete(account: string): void;
}

/** Loaded only on use, so a keyring that fails to load can't break what imports this file. */
function systemStore(): KeyStore {
  const { Entry } = createRequire(import.meta.url)(
    "@napi-rs/keyring",
  ) as typeof import("@napi-rs/keyring");
  const entry = (account: string) => new Entry(SERVICE, account);
  return {
    get: (account) => entry(account).getPassword(),
    set: (account, value) => entry(account).setPassword(value),
    delete: (account) => {
      entry(account).deletePassword();
    },
  };
}

let injected: KeyStore | undefined;

/** Tests only (test/setup.ts): a store in memory, so a test never touches the user's real one. */
export function setKeyStore(store: KeyStore | undefined): void {
  injected = store;
}

function keyStore(): KeyStore {
  if (injected) return injected;
  // For the processes tests start, which setKeyStore can't reach. It can only turn the store off.
  if (process.env.KEPLER_NO_KEYRING === "1") throw new Error("keyring turned off");
  return systemStore();
}

export function readKey(provider: KeyProvider): string | null {
  try {
    return keyStore().get(provider) || null;
  } catch {
    return null;
  }
}

export function hasKey(provider: KeyProvider): boolean {
  return readKey(provider) !== null;
}

/** No cause: the system's error could quote what it was given, and causes are logged. */
const refused = (what: string): KeplerError =>
  new KeplerError(
    "failed",
    `Memento couldn't ${what} in this computer's credential store. Nothing was saved anywhere else.`,
  );

export function writeKey(provider: KeyProvider, key: string): void {
  try {
    keyStore().set(provider, key);
  } catch {
    throw refused(`save the ${PROVIDER_NAME[provider]} key`);
  }
}

export function deleteKey(provider: KeyProvider): void {
  try {
    const store = keyStore();
    if (store.get(provider) !== null) store.delete(provider);
  } catch {
    throw refused(`remove the ${PROVIDER_NAME[provider]} key`);
  }
}
