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
import { type HealthWeights, SAVED_PREFIX } from "./health-weights.ts";

const WEIGHT = "HKQuantityTypeIdentifierBodyMass";
const PAGE = 500;
/** iOS 27 fails the request when the person declines on its second page, about past data. */
const DECLINED = /com\.apple\.healthkit Code=4\b/;

const appleHealth: HealthWeights = {
  async requestAccess() {
    try {
      await requestAuthorization({ toRead: [WEIGHT], toShare: [WEIGHT] });
    } catch (problem) {
      if (!DECLINED.test(String(problem))) throw problem;
    }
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
      deletedKeys: page.deletedSamples.flatMap(({ metadata }) => {
        const key = metadata?.HKSyncIdentifier;
        return typeof key === "string" ? [key] : [];
      }),
      anchor: page.newAnchor,
      more: page.samples.length + page.deletedSamples.length > 0 && page.newAnchor !== anchor,
    };
  },

  async oldest() {
    const [sample] = await queryQuantitySamples(WEIGHT, {
      limit: 1,
      ascending: true,
      unit: "kg",
      filter: { NOT: [{ sources: [currentAppSource()] }] },
    });
    return sample ? sample.startDate.getTime() : null;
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
