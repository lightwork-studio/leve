import {
  AuthorizationStatus,
  authorizationStatusFor,
  currentAppSource,
  deleteObjects,
  isHealthDataAvailable,
  queryQuantitySamples,
  queryQuantitySamplesWithAnchor,
  requestAuthorization,
  saveQuantitySample,
} from "@kingstinct/react-native-healthkit";
import { File, Paths } from "expo-file-system";
import { type HealthWeights, SAVED_PREFIX } from "./health-weights.ts";

const WEIGHT = "HKQuantityTypeIdentifierBodyMass";
const PAGE = 500;
/** In the caches folder, which backups leave out. */
const placeFile = () => new File(Paths.cache, "leve-apple-health-place.json");

const appleHealth: HealthWeights = {
  async requestAccess() {
    await requestAuthorization({ toRead: [WEIGHT], toShare: [WEIGHT] });
  },

  canSave: () => authorizationStatusFor(WEIGHT) === AuthorizationStatus.sharingAuthorized,

  async changes(anchor) {
    const app = currentAppSource().bundleIdentifier;
    const page = await queryQuantitySamplesWithAnchor(WEIGHT, {
      limit: PAGE,
      unit: "kg",
      ...(anchor === null ? {} : { anchor }),
    });
    return {
      weights: page.samples.map((sample) => ({
        uuid: sample.uuid,
        at: sample.startDate.getTime(),
        kg: sample.quantity,
        // Leve Preview and the App Store app are different sources with the same kind of weights.
        ours:
          sample.sourceRevision.source.bundleIdentifier === app ||
          String(sample.metadata.HKSyncIdentifier ?? "").startsWith(SAVED_PREFIX),
      })),
      deleted: page.deletedSamples.map((sample) => sample.uuid),
      anchor: page.newAnchor,
      more: page.samples.length + page.deletedSamples.length > 0 && page.newAnchor !== anchor,
    };
  },

  place(reading) {
    try {
      const file = placeFile();
      const kept = file.exists ? JSON.parse(file.textSync()) : null;
      return kept?.reading === reading && typeof kept.anchor === "string" ? kept.anchor : null;
    } catch {
      return null;
    }
  },

  keepPlace(reading, anchor) {
    try {
      const file = placeFile();
      if (!file.exists) file.create();
      file.writeSync(JSON.stringify({ reading, anchor }));
    } catch {
      // The next pass reads from the place kept before, or everything again.
    }
  },

  async saved() {
    const samples = await queryQuantitySamples(WEIGHT, {
      limit: 0,
      unit: "kg",
      filter: { sources: [currentAppSource()] },
    });
    return samples.flatMap((sample) => {
      const key = sample.metadata.HKSyncIdentifier;
      const version = sample.metadata.HKSyncVersion;
      return typeof key === "string" && typeof version === "number"
        ? [
            {
              uuid: sample.uuid,
              at: sample.startDate.getTime(),
              kg: sample.quantity,
              key,
              version,
            },
          ]
        : [];
    });
  },

  async save({ key, version, at, kg }) {
    const date = new Date(at);
    const saved = await saveQuantitySample(WEIGHT, "kg", kg, date, date, {
      HKSyncIdentifier: key,
      HKSyncVersion: version,
      HKWasUserEntered: true,
    });
    if (!saved) throw new Error("Apple Health didn't save the weight.");
  },

  async remove(uuids) {
    await deleteObjects(WEIGHT, { uuids: [...uuids] });
  },
};

export const health: HealthWeights | null = isHealthDataAvailable() ? appleHealth : null;
