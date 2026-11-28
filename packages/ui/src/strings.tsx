import { createContext, useContext, type ReactNode } from 'react';

/** The few words the shared components say themselves. Each app passes its own translations. */
export interface UiStrings {
  readonly loading: string;
  readonly errorTitle: string;
  readonly retry: string;
  readonly close: string;
}

export const DEFAULT_UI_STRINGS: UiStrings = {
  loading: 'Loading…',
  errorTitle: 'Something went wrong.',
  retry: 'Try again',
  close: 'Close',
};

const Ctx = createContext<UiStrings>(DEFAULT_UI_STRINGS);

export function UiStringsProvider({ value, children }: { value: UiStrings; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUiStrings(): UiStrings {
  return useContext(Ctx);
}
