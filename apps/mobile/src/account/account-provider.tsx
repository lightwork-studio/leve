import { ClerkProvider } from "@clerk/expo";
import { resourceCache } from "@clerk/expo/resource-cache";
import { tokenCache } from "@clerk/expo/token-cache";
import type { ReactNode } from "react";
import { useAccountKnown } from "./account-known.ts";
import { clerkPublishableKey } from "./clerk-key.ts";

function KeepAccountKnown() {
  useAccountKnown();
  return null;
}

/**
 * Makes the signed-in account available to the screens. It never holds them back: the app opens
 * and logs workouts the same signed in or out, online or offline. The session is kept in the
 * device's keychain, so it survives restarts.
 */
export function AccountProvider({ children }: { children: ReactNode }) {
  if (!clerkPublishableKey) return children;
  return (
    <ClerkProvider
      publishableKey={clerkPublishableKey}
      tokenCache={tokenCache}
      // Opening without a connection: Clerk starts from what it saved last time (a signed-in
      // person stays signed in) and keeps retrying, instead of giving up until the next launch.
      __experimental_resourceCache={resourceCache}
      // The app draws its own sign-in and never uses Clerk's native screens.
      __experimental_disableNativeClientSync
      updateRequiredViewEnabled={false}
    >
      <KeepAccountKnown />
      {children}
    </ClerkProvider>
  );
}
