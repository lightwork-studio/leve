import backSquat from "../../media/exercise-videos/back-squat.mp4";
import barbellBenchPress from "../../media/exercise-videos/barbell-bench-press.mp4";
import barbellCurl from "../../media/exercise-videos/barbell-curl.mp4";
import barbellFrontRaise from "../../media/exercise-videos/barbell-front-raise.mp4";
import barbellHackSquat from "../../media/exercise-videos/barbell-hack-squat.mp4";
import barbellRow from "../../media/exercise-videos/barbell-row.mp4";
import barbellStepUps from "../../media/exercise-videos/barbell-step-ups.mp4";
import bentOverTwoDumbbellRow from "../../media/exercise-videos/bent-over-two-dumbbell-row.mp4";
import bicepsCurl from "../../media/exercise-videos/biceps-curl.mp4";
import bodyweightSquat from "../../media/exercise-videos/bodyweight-squat.mp4";
import captainsChairLegRaise from "../../media/exercise-videos/captains-chair-leg-raise.mp4";
import closeGripStandingBarbellCurl from "../../media/exercise-videos/close-grip-standing-barbell-curl.mp4";
import crossBodyHammerCurl from "../../media/exercise-videos/cross-body-hammer-curl.mp4";
import deadlift from "../../media/exercise-videos/deadlift.mp4";
import declineDumbbellFlyes from "../../media/exercise-videos/decline-dumbbell-flyes.mp4";
import declineDumbbellTricepsExtension from "../../media/exercise-videos/decline-dumbbell-triceps-extension.mp4";
import dragCurl from "../../media/exercise-videos/drag-curl.mp4";
import dumbbellDeadlift from "../../media/exercise-videos/dumbbell-deadlift.mp4";
import dumbbellInclineRow from "../../media/exercise-videos/dumbbell-incline-row.mp4";
import dumbbellInclineYRaise from "../../media/exercise-videos/dumbbell-incline-y-raise.mp4";
import dumbbellLunges from "../../media/exercise-videos/dumbbell-lunges.mp4";
import dumbbellRomanianDeadlift from "../../media/exercise-videos/dumbbell-romanian-deadlift.mp4";
import dumbbellShoulderPress from "../../media/exercise-videos/dumbbell-shoulder-press.mp4";
import dumbbellSideBend from "../../media/exercise-videos/dumbbell-side-bend.mp4";
import dumbbellSplitSquat from "../../media/exercise-videos/dumbbell-split-squat.mp4";
import dumbbellSquat from "../../media/exercise-videos/dumbbell-squat.mp4";
import dumbbellSqueezePress from "../../media/exercise-videos/dumbbell-squeeze-press.mp4";
import ezBarCurl from "../../media/exercise-videos/ez-bar-curl.mp4";
import frontBarbellSquat from "../../media/exercise-videos/front-barbell-squat.mp4";
import frontDumbbellRaise from "../../media/exercise-videos/front-dumbbell-raise.mp4";
import goodMorning from "../../media/exercise-videos/good-morning.mp4";
import inclineDumbbellPress from "../../media/exercise-videos/incline-dumbbell-press.mp4";
import inclineHammerCurls from "../../media/exercise-videos/incline-hammer-curls.mp4";
import kettlebellSumoSquat from "../../media/exercise-videos/kettlebell-sumo-squat.mp4";
import kettlebellSwing from "../../media/exercise-videos/kettlebell-swing.mp4";
import lateralLunge from "../../media/exercise-videos/lateral-lunge.mp4";
import lateralRaise from "../../media/exercise-videos/lateral-raise.mp4";
import legCurl from "../../media/exercise-videos/leg-curl.mp4";
import legExtensions from "../../media/exercise-videos/leg-extensions.mp4";
import legPress from "../../media/exercise-videos/leg-press.mp4";
import oneArmDumbbellRow from "../../media/exercise-videos/one-arm-dumbbell-row.mp4";
import oneArmSideLaterals from "../../media/exercise-videos/one-arm-side-laterals.mp4";
import overheadPress from "../../media/exercise-videos/overhead-press.mp4";
import pullUp from "../../media/exercise-videos/pull-up.mp4";
import reverseBarbellCurl from "../../media/exercise-videos/reverse-barbell-curl.mp4";
import reverseGripBentOverRows from "../../media/exercise-videos/reverse-grip-bent-over-rows.mp4";
import romanianDeadlift from "../../media/exercise-videos/romanian-deadlift.mp4";
import seatedBentOverRearDeltRaise from "../../media/exercise-videos/seated-bent-over-rear-delt-raise.mp4";
import seatedCableRows from "../../media/exercise-videos/seated-cable-rows.mp4";
import seatedSideLateralRaise from "../../media/exercise-videos/seated-side-lateral-raise.mp4";
import sitUp from "../../media/exercise-videos/sit-up.mp4";
import standingBentOverTwoArmDumbbellTricepsExtension from "../../media/exercise-videos/standing-bent-over-two-arm-dumbbell-triceps-extension.mp4";
import standingDumbbellPress from "../../media/exercise-videos/standing-dumbbell-press.mp4";
import standingMilitaryPress from "../../media/exercise-videos/standing-military-press.mp4";
import stiffLeggedBarbellDeadlift from "../../media/exercise-videos/stiff-legged-barbell-deadlift.mp4";
import sumoDeadlift from "../../media/exercise-videos/sumo-deadlift.mp4";
import trapBarDeadlift from "../../media/exercise-videos/trap-bar-deadlift.mp4";
import tricepDumbbellKickback from "../../media/exercise-videos/tricep-dumbbell-kickback.mp4";
import tricepsPushdown from "../../media/exercise-videos/triceps-pushdown.mp4";
import tricepsPushdownRopeAttachment from "../../media/exercise-videos/triceps-pushdown-rope-attachment.mp4";
import uprightBarbellRow from "../../media/exercise-videos/upright-barbell-row.mp4";
import weightedBackExtension from "../../media/exercise-videos/weighted-back-extension.mp4";
import wideGripLatPulldown from "../../media/exercise-videos/wide-grip-lat-pulldown.mp4";
import wideGripStandingBarbellCurl from "../../media/exercise-videos/wide-grip-standing-barbell-curl.mp4";
import zercherSquats from "../../media/exercise-videos/zercher-squats.mp4";
import zottmanCurl from "../../media/exercise-videos/zottman-curl.mp4";

const VIDEOS: Record<string, number | string> = {
  "builtin:back-squat": backSquat,
  "builtin:barbell-bench-press": barbellBenchPress,
  "builtin:barbell-curl": barbellCurl,
  "builtin:barbell-front-raise": barbellFrontRaise,
  "builtin:barbell-hack-squat": barbellHackSquat,
  "builtin:barbell-row": barbellRow,
  "builtin:barbell-step-ups": barbellStepUps,
  "builtin:bent-over-two-dumbbell-row": bentOverTwoDumbbellRow,
  "builtin:biceps-curl": bicepsCurl,
  "builtin:bodyweight-squat": bodyweightSquat,
  "builtin:captains-chair-leg-raise": captainsChairLegRaise,
  "builtin:close-grip-standing-barbell-curl": closeGripStandingBarbellCurl,
  "builtin:cross-body-hammer-curl": crossBodyHammerCurl,
  "builtin:deadlift": deadlift,
  "builtin:decline-dumbbell-flyes": declineDumbbellFlyes,
  "builtin:decline-dumbbell-triceps-extension": declineDumbbellTricepsExtension,
  "builtin:drag-curl": dragCurl,
  "builtin:dumbbell-deadlift": dumbbellDeadlift,
  "builtin:dumbbell-incline-row": dumbbellInclineRow,
  "builtin:dumbbell-incline-y-raise": dumbbellInclineYRaise,
  "builtin:dumbbell-lunges": dumbbellLunges,
  "builtin:dumbbell-romanian-deadlift": dumbbellRomanianDeadlift,
  "builtin:dumbbell-shoulder-press": dumbbellShoulderPress,
  "builtin:dumbbell-side-bend": dumbbellSideBend,
  "builtin:dumbbell-split-squat": dumbbellSplitSquat,
  "builtin:dumbbell-squat": dumbbellSquat,
  "builtin:dumbbell-squeeze-press": dumbbellSqueezePress,
  "builtin:ez-bar-curl": ezBarCurl,
  "builtin:front-barbell-squat": frontBarbellSquat,
  "builtin:front-dumbbell-raise": frontDumbbellRaise,
  "builtin:good-morning": goodMorning,
  "builtin:incline-dumbbell-press": inclineDumbbellPress,
  "builtin:incline-hammer-curls": inclineHammerCurls,
  "builtin:kettlebell-sumo-squat": kettlebellSumoSquat,
  "builtin:kettlebell-swing": kettlebellSwing,
  "builtin:lateral-lunge": lateralLunge,
  "builtin:lateral-raise": lateralRaise,
  "builtin:leg-curl": legCurl,
  "builtin:leg-extensions": legExtensions,
  "builtin:leg-press": legPress,
  "builtin:one-arm-dumbbell-row": oneArmDumbbellRow,
  "builtin:one-arm-side-laterals": oneArmSideLaterals,
  "builtin:overhead-press": overheadPress,
  "builtin:pull-up": pullUp,
  "builtin:reverse-barbell-curl": reverseBarbellCurl,
  "builtin:reverse-grip-bent-over-rows": reverseGripBentOverRows,
  "builtin:romanian-deadlift": romanianDeadlift,
  "builtin:seated-bent-over-rear-delt-raise": seatedBentOverRearDeltRaise,
  "builtin:seated-cable-rows": seatedCableRows,
  "builtin:seated-side-lateral-raise": seatedSideLateralRaise,
  "builtin:sit-up": sitUp,
  "builtin:standing-bent-over-two-arm-dumbbell-triceps-extension":
    standingBentOverTwoArmDumbbellTricepsExtension,
  "builtin:standing-dumbbell-press": standingDumbbellPress,
  "builtin:standing-military-press": standingMilitaryPress,
  "builtin:stiff-legged-barbell-deadlift": stiffLeggedBarbellDeadlift,
  "builtin:sumo-deadlift": sumoDeadlift,
  "builtin:trap-bar-deadlift": trapBarDeadlift,
  "builtin:tricep-dumbbell-kickback": tricepDumbbellKickback,
  "builtin:triceps-pushdown": tricepsPushdown,
  "builtin:triceps-pushdown-rope-attachment": tricepsPushdownRopeAttachment,
  "builtin:upright-barbell-row": uprightBarbellRow,
  "builtin:weighted-back-extension": weightedBackExtension,
  "builtin:wide-grip-lat-pulldown": wideGripLatPulldown,
  "builtin:wide-grip-standing-barbell-curl": wideGripStandingBarbellCurl,
  "builtin:zercher-squats": zercherSquats,
  "builtin:zottman-curl": zottmanCurl,
};

export function exerciseVideo(id: string): number | string | null {
  return Object.hasOwn(VIDEOS, id) ? (VIDEOS[id] ?? null) : null;
}
