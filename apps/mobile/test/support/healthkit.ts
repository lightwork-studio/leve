// Node stand-in for @kingstinct/react-native-healthkit, which needs the native module: body mass
// samples in memory, behaving as HealthKit documents. Tests drive it through `healthKit`.

export enum AuthorizationStatus {
  notDetermined = 0,
  sharingDenied = 1,
  sharingAuthorized = 2,
}

const APP = "app.leve.test";
const WEIGHT = "HKQuantityTypeIdentifierBodyMass";

interface Sample {
  uuid: string;
  startDate: Date;
  quantity: number;
  metadata: Record<string, unknown>;
  sourceRevision: { source: { bundleIdentifier: string; name: string } };
}

/** Everything that happened, in order; an anchor is how far into it a query got. */
let log: ({ added: Sample } | { deleted: string })[] = [];
let uuids = 0;

const samples = () => {
  const gone = new Set(log.flatMap((entry) => ("deleted" in entry ? [entry.deleted] : [])));
  return log.flatMap((entry) =>
    "added" in entry && !gone.has(entry.added.uuid) ? [entry.added] : [],
  );
};
/** What HealthKit keeps of a deleted sample's metadata. */
const syncMetadata = (uuid: string) => {
  const { HKSyncIdentifier, HKSyncVersion } =
    log.flatMap((entry) => ("added" in entry && entry.added.uuid === uuid ? [entry.added] : []))[0]
      ?.metadata ?? {};
  return HKSyncIdentifier === undefined ? {} : { HKSyncIdentifier, HKSyncVersion };
};
const own = (sample: Sample) => sample.sourceRevision.source.bundleIdentifier === APP;
const readable = (sample: Sample) =>
  own(sample) || (healthKit.mayRead && sample.startDate.getTime() >= healthKit.readFrom);
const only = (type: string) => {
  if (type !== WEIGHT) throw new Error(`Unexpected type ${type}`);
};

export const healthKit = {
  available: true,
  mayRead: true,
  /** With access limited to recent data (iOS 27), older weights are hidden. */
  readFrom: Number.NEGATIVE_INFINITY,
  maySave: true,
  asked: [] as unknown[],
  /** Why the permission request fails, if it does. */
  askFails: null as string | null,
  /** The next call fails, as while the phone is locked. */
  failNext: false,
  /** Weights that can't be saved. */
  refused: [] as number[],
  reset() {
    log = [];
    Object.assign(healthKit, {
      mayRead: true,
      readFrom: Number.NEGATIVE_INFINITY,
      maySave: true,
      asked: [],
      askFails: null,
      failNext: false,
      refused: [],
    });
  },
  /** A weight saved by another app or a scale. */
  add(
    kg: number,
    at: string,
    bundleIdentifier = "com.example.scale",
    metadata: Record<string, unknown> = {},
  ) {
    // HealthKit's UUIDs are upper case.
    const uuid = `5C3D8B1E-0F4A-4E57-9A53-${String(++uuids).padStart(12, "0")}`;
    log.push({
      added: {
        uuid,
        startDate: new Date(at),
        quantity: kg,
        metadata,
        sourceRevision: { source: { bundleIdentifier, name: "Scale" } },
      },
    });
    return uuid;
  },
  delete(uuid: string) {
    log.push({ deleted: uuid });
  },
  /** What Leve saved, oldest first. */
  saved: () =>
    samples()
      .filter(own)
      .map(({ uuid, startDate, quantity, metadata }) => ({
        uuid,
        at: startDate.toISOString(),
        kg: quantity,
        ...metadata,
      })),
};

const answer = async () => {
  if (!healthKit.failNext) return;
  healthKit.failNext = false;
  throw new Error("Protected health data is inaccessible");
};

export const isHealthDataAvailable = () => healthKit.available;
export const authorizationStatusFor = (type: string) => {
  only(type);
  return healthKit.maySave
    ? AuthorizationStatus.sharingAuthorized
    : AuthorizationStatus.sharingDenied;
};
export const currentAppSource = () => ({ bundleIdentifier: APP, name: "Leve" });
export const requestAuthorization = async (request: unknown) => {
  healthKit.asked.push(request);
  if (healthKit.askFails) throw new Error(healthKit.askFails);
  return true;
};

export async function queryQuantitySamplesWithAnchor(
  type: string,
  { anchor, limit, unit }: { anchor?: string; limit: number; unit: string },
) {
  only(type);
  await answer();
  if (unit !== "kg") throw new Error(`Unexpected unit ${unit}`);
  const from = Number(anchor ?? 0);
  // A sample deleted before this query isn't added by it, though its deletion is still reported.
  const live = new Set(samples());
  const page = log.slice(from, limit > 0 ? from + limit : undefined);
  return {
    samples: page.flatMap((entry) =>
      "added" in entry && live.has(entry.added) && readable(entry.added) ? [entry.added] : [],
    ),
    // Apple doesn't say whether reading from the start reports earlier deletions, so this doesn't.
    deletedSamples: page.flatMap((entry) =>
      "deleted" in entry && from > 0
        ? [{ uuid: entry.deleted, metadata: syncMetadata(entry.deleted) }]
        : [],
    ),
    newAnchor: String(from + page.length),
  };
}

interface FromSources {
  sources: { bundleIdentifier: string }[];
}

export async function queryQuantitySamples(
  type: string,
  {
    filter,
    limit,
    ascending = false,
  }: {
    limit: number;
    ascending?: boolean;
    unit: string;
    filter: Partial<FromSources> & { NOT?: FromSources[] };
  },
) {
  only(type);
  await answer();
  const from = (sample: Sample, { sources }: FromSources) =>
    sources.some(
      (source) => source.bundleIdentifier === sample.sourceRevision.source.bundleIdentifier,
    );
  const found = samples()
    .filter(
      (sample) =>
        readable(sample) &&
        (!filter.sources || from(sample, { sources: filter.sources })) &&
        !filter.NOT?.some((not) => from(sample, not)),
    )
    .sort((a, b) => (a.startDate.getTime() - b.startDate.getTime()) * (ascending ? 1 : -1));
  return limit > 0 ? found.slice(0, limit) : found;
}

export async function saveQuantitySample(
  type: string,
  _unit: string,
  kg: number,
  start: Date,
  _end: Date,
  metadata: Record<string, unknown>,
) {
  only(type);
  await answer();
  if (!healthKit.maySave || healthKit.refused.includes(kg)) throw new Error("Not authorized");
  const same = samples().find(
    (sample) => own(sample) && sample.metadata.HKSyncIdentifier === metadata.HKSyncIdentifier,
  );
  // A version no newer than the one saved is ignored. Apple doesn't say whether it still knows a
  // deleted one's, so this does.
  const newest = log.reduce(
    (version, entry) =>
      "added" in entry && entry.added.metadata.HKSyncIdentifier === metadata.HKSyncIdentifier
        ? Math.max(version, Number(entry.added.metadata.HKSyncVersion))
        : version,
    Number.NEGATIVE_INFINITY,
  );
  if (newest >= Number(metadata.HKSyncVersion)) return same;
  if (same) log.push({ deleted: same.uuid });
  healthKit.add(kg, start.toISOString(), APP, metadata);
  return samples().at(-1);
}

export async function deleteObjects(type: string, { uuids: gone }: { uuids: string[] }) {
  only(type);
  await answer();
  const mine = samples().filter((sample) => own(sample) && gone.includes(sample.uuid));
  for (const { uuid } of mine) log.push({ deleted: uuid });
  return mine.length;
}
