// Metro selects phone-mark.ios.ts for iPhone builds. Other platforms have no health store yet.
export const readPhoneMark = (): string | null => null;
export const keepPhoneMark = (_mark: string): void => {};
export const dropPhoneMark = (): void => {};
