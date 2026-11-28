import { useSyncExternalStore } from "react";

/**
 * The server this phone is signed in to, for requests outside sync such as importing a routine
 * shared from Hevy. The sync host publishes it while someone is signed in; null otherwise (local
 * mode, signed out, or a browser, which never syncs).
 */
export interface ServerConnection {
  server: string;
  /** A session token for the account, or null without one. */
  token(): Promise<string | null>;
}

let current: ServerConnection | null = null;
const listeners = new Set<() => void>();

export function publishServerConnection(connection: ServerConnection | null): void {
  if (connection === current) return;
  current = connection;
  for (const listener of listeners) listener();
}

export function serverConnection(): ServerConnection | null {
  return current;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The signed-in server, kept current while the screen shows. */
export function useServerConnection(): ServerConnection | null {
  return useSyncExternalStore(subscribe, serverConnection, serverConnection);
}
