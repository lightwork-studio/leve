import backSquat from "../../media/exercise-videos/back-squat.mp4";
import barbellBenchPress from "../../media/exercise-videos/barbell-bench-press.mp4";
import barbellCurl from "../../media/exercise-videos/barbell-curl.mp4";
import barbellRow from "../../media/exercise-videos/barbell-row.mp4";
import bicepsCurl from "../../media/exercise-videos/biceps-curl.mp4";
import deadlift from "../../media/exercise-videos/deadlift.mp4";
import dumbbellShoulderPress from "../../media/exercise-videos/dumbbell-shoulder-press.mp4";
import inclineDumbbellPress from "../../media/exercise-videos/incline-dumbbell-press.mp4";
import lateralRaise from "../../media/exercise-videos/lateral-raise.mp4";
import legCurl from "../../media/exercise-videos/leg-curl.mp4";
import legExtensions from "../../media/exercise-videos/leg-extensions.mp4";
import legPress from "../../media/exercise-videos/leg-press.mp4";
import oneArmDumbbellRow from "../../media/exercise-videos/one-arm-dumbbell-row.mp4";
import overheadPress from "../../media/exercise-videos/overhead-press.mp4";
import pullUp from "../../media/exercise-videos/pull-up.mp4";
import romanianDeadlift from "../../media/exercise-videos/romanian-deadlift.mp4";
import seatedCableRows from "../../media/exercise-videos/seated-cable-rows.mp4";
import tricepsPushdown from "../../media/exercise-videos/triceps-pushdown.mp4";
import tricepsPushdownRopeAttachment from "../../media/exercise-videos/triceps-pushdown-rope-attachment.mp4";
import wideGripLatPulldown from "../../media/exercise-videos/wide-grip-lat-pulldown.mp4";

const VIDEOS: Record<string, number | string> = {
  "builtin:back-squat": backSquat,
  "builtin:barbell-bench-press": barbellBenchPress,
  "builtin:barbell-curl": barbellCurl,
  "builtin:barbell-row": barbellRow,
  "builtin:biceps-curl": bicepsCurl,
  "builtin:deadlift": deadlift,
  "builtin:dumbbell-shoulder-press": dumbbellShoulderPress,
  "builtin:incline-dumbbell-press": inclineDumbbellPress,
  "builtin:lateral-raise": lateralRaise,
  "builtin:leg-curl": legCurl,
  "builtin:leg-extensions": legExtensions,
  "builtin:leg-press": legPress,
  "builtin:one-arm-dumbbell-row": oneArmDumbbellRow,
  "builtin:overhead-press": overheadPress,
  "builtin:pull-up": pullUp,
  "builtin:romanian-deadlift": romanianDeadlift,
  "builtin:seated-cable-rows": seatedCableRows,
  "builtin:triceps-pushdown": tricepsPushdown,
  "builtin:triceps-pushdown-rope-attachment": tricepsPushdownRopeAttachment,
  "builtin:wide-grip-lat-pulldown": wideGripLatPulldown,
};

export function exerciseVideo(id: string): number | string | null {
  return Object.hasOwn(VIDEOS, id) ? (VIDEOS[id] ?? null) : null;
}
