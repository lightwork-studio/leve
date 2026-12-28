// Pins the pods that native modules ask for without an exact version. CocoaPods would take each from
// its public repository, at the newest release and from a git tag that can be moved. Every other pod
// comes from node_modules, which the pnpm lockfile pins. scripts/check-pods.sh stops a build with a
// pod that needs a pin and has none. To add or change one, see README.md.
const { withPodfile } = require("expo/config-plugins");

const pins = {
  // 5.2.4, for expo-updates.
  ReachabilitySwift:
    ":git => 'https://github.com/ashleymills/Reachability.swift.git', :commit => '21d1dc412cfecbe6e34f1f4c4eb88d3f912654a6'",
  // 3.98.2, for @posthog/react-native-plugin.
  PostHog:
    ":git => 'https://github.com/PostHog/posthog-ios.git', :commit => 'a4deb7222130189d7cab89682fd3475ee0ed6e2d'",
};
// react-native.config.js leaves PostHog's plugin out of App Store builds, and the pin alone would
// install PostHog there.
const unused = process.env.LEVE_APP_VARIANT === "production" ? ["PostHog"] : [];

module.exports = (config) =>
  withPodfile(config, (podfile) => {
    // Prebuild may run again on a Podfile that has pins, which may be old.
    const contents = podfile.modResults.contents.replace(
      new RegExp(`^ *pod '(${Object.keys(pins).join("|")})', :git => .*\\n`, "gm"),
      "",
    );
    // In the app's own target, which comes before the Live Activity's.
    const anchor = /^ *use_expo_modules!.*\n/m;
    if (!anchor.test(contents)) {
      throw new Error("pinned-pods: the Podfile has no use_expo_modules! to put the pins after.");
    }
    const lines = Object.entries(pins)
      .filter(([name]) => !unused.includes(name))
      .map(([name, source]) => `  pod '${name}', ${source}\n`);
    podfile.modResults.contents = contents.replace(anchor, (line) => line + lines.join(""));
    return podfile;
  });
