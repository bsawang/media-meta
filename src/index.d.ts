export type FieldValue = string | number | boolean | Array<string | number | boolean>;

export interface MetaField {
  key: string;
  label: string;
  type: string;
  group: string;
  value: FieldValue;
}

export interface EnvelopeHit {
  version: number;
  flags: number;
  data: Record<string, unknown>;
}

export interface RangeSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array> | Uint8Array;
}

export const MAGIC: string;
export const ENVELOPE_VERSION: number;
export const HEADER_SIZE: number;
export const VDLM_UUID: Uint8Array;
export const ID3_OWNER: string;
export const VDLM_TS_PID: number;

export function encodeEnvelope(data: object, opts?: { version?: number; flags?: number }): Uint8Array;
export function isEnvelope(bytes: Uint8Array): boolean;
export function tryDecodeEnvelope(bytes: Uint8Array): EnvelopeHit | null;
export function decodeEnvelope(bytes: Uint8Array): EnvelopeHit;
export function normalizeFields(data: unknown): MetaField[];

export function detectFormat(bytes: Uint8Array): string | null;
export function readMeta(bytes: Uint8Array, format?: string): EnvelopeHit | null;
export function readMetaFromRange(source: RangeSource, format?: string): Promise<EnvelopeHit | null>;
export function writeMeta(bytes: Uint8Array, data: object, opts?: { format?: string; version?: number; flags?: number }): Uint8Array;
export function trailingMeta(format: string, data: object, opts?: { version?: number; flags?: number }): Uint8Array;
