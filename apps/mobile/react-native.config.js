// App Store builds ship without PostHog's native code. Only TestFlight and development builds
// send diagnostics (src/diagnostics), and their JavaScript is the only code that loads it.
const production = process.env.LEVE_APP_VARIANT === "production";

module.exports = {
  dependencies: production
    ? { "@posthog/react-native-plugin": { platforms: { ios: null, android: null } } }
    : {},
};
