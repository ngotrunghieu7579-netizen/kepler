import { useQuery } from "@tanstack/react-query";

/** The app version and where its folders are, from main. Asked once; it never changes while the app runs. */
export function useAppInfo() {
  return useQuery({ queryKey: ["appInfo"], queryFn: () => window.kepler.appInfo() });
}

/** Opens a folder in Explorer; a refusal is kept to show as its sentence. */
export function openFolderOrSay(path: string, onError: (error: unknown) => void): void {
  window.kepler.openFolder(path).catch(onError);
}
