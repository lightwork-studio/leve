/**
 * Why a picture couldn't be added to a problem report, in words written for the person. Anything
 * else the picker throws can quote a file's path or a system message, so it is never shown.
 */
export class ScreenshotProblem extends Error {
  override name = "ScreenshotProblem";
}

export const SCREENSHOT_TOO_LARGE = "That picture is too large. Choose a screenshot.";
export const SCREENSHOT_UNREADABLE = "That picture couldn't be read. Try another one.";
/** For anything that isn't a ScreenshotProblem. */
export const SCREENSHOT_FAILED = "That picture couldn't be added. Try another one.";
