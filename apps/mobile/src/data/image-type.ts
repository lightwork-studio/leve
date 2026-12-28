/** The kinds of picture a problem report attaches, told apart by their first bytes. */
const KINDS = [
  { signature: [0xff, 0xd8, 0xff], contentType: "image/jpeg", extension: "jpg" },
  {
    signature: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    contentType: "image/png",
    extension: "png",
  },
] as const;

export type ImageType = (typeof KINDS)[number];

/** What the bytes are, from their content rather than a name or a claim, or null if neither. */
export function imageType(bytes: Uint8Array): ImageType | null {
  return (
    KINDS.find(({ signature }) => signature.every((byte, index) => bytes[index] === byte)) ?? null
  );
}
