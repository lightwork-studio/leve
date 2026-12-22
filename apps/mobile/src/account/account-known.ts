import { useAuth } from "@clerk/expo";

let answered = false;

/**
 * Whether Clerk has said since the app started if anyone is signed in. Its own `isLoaded` turns
 * false again from a sign-out until that is done, and stays so when the server fails it. Someone
 * may sign in by then, so what is on screen stays, as for nobody signed in. AccountProvider keeps
 * track from the start: a sign-out can fail before Settings is ever opened.
 */
export function useAccountKnown(): boolean {
  const { isLoaded } = useAuth();
  if (isLoaded) answered = true;
  return answered;
}

/** For tests: as when the app starts. */
export function forgetAccountKnown(): void {
  answered = false;
}
