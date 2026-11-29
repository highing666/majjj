export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

export interface Mp4BoxSpan {
  readonly offset: number;
  readonly end: number;
}

export function readPngIhdrDimensions(filePath: string): ImageDimensions;
export function readWebpDimensions(filePath: string): ImageDimensions;
export function findMp4Box(
  buf: Buffer,
  start: number,
  end: number,
  targetType: string,
): Mp4BoxSpan | null;
export function readM4aDurationSecondsFromBuffer(buf: Buffer): number;
export function readM4aDurationSeconds(filePath: string): number;
