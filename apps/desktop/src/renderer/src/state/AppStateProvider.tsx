import { type Dispatch, type ReactNode, useMemo, useReducer } from "react";
import { type Action, type AppState, AppStateContext, appReducer } from "./app-state";

export function AppStateProvider({
  initial,
  children,
}: {
  initial: AppState;
  children: ReactNode;
}) {
  const [state, dispatch] = useReducer(appReducer, initial);
  const value = useMemo<[AppState, Dispatch<Action>]>(() => [state, dispatch], [state]);
  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}
