/**
 * k9o.files — read the bytes of an object in a project storage bucket.
 *
 * Needs the manifest's `files read` grant on the bucket; nothing else in the manifest changes. The gateway returns at most
 * 8 MiB per read: read a larger object in ranges with `offset` and `length`. Every read is recorded in the project's audit
 * log before any byte is sent, and the read's id (`readId`) is what `vectors.upsert(..., { fromRead })` takes when the
 * rows were derived from these bytes.
 *
 * An extension reads only an object whose data subject the platform recorded at upload; any other object is refused with
 * `K9O_OBJECT_SUBJECT_UNRESOLVED`. Other refusals reach the caller as the route gave them (`K9O_RATE_LIMITED` with
 * `context.retryAfter` when reads come too fast, `K9O_INVALID_FIELD_VALUE` for an offset past the end of the object,
 * `K9O_EXTENSION_PERMISSION_DENIED` without the grant or for a system bucket, a not-found error for a missing object).
 *
 * Gateway route:
 *   POST /@{projectSlug}/storage/buckets/{bucket}/objects/content   body { path, offset?, length? }, raw bytes back
 */

import type { Transport } from "../http.ts";
import { RuntimeKError } from "../kerror.ts";

/** The most bytes one read returns: 8 MiB. */
export const FILES_READ_MAX_LENGTH = 8 * 1024 * 1024;

export type FilesReadOptions = {
  /** The object's path in the bucket, 1 to 1024 characters. */
  path: string;
  /** The first byte to return, from 0 (default 0). */
  offset?: number;
  /** How many bytes to return, 1 to 8388608 (default: to the end of the object, at most 8 MiB). */
  length?: number;
};

export type FilesReadResult = {
  /** The bytes from `offset`, at most `length` of them. */
  bytes: Uint8Array;
  /** The id of this read's audit event (`evt_...`); pass it as `fromRead` when writing vectors derived from these bytes. */
  readId: string;
  /** The object's whole size in bytes, not the size of this range; `null` when the platform could not tell. */
  size: number | null;
  /** The object's content type as uploaded, or an empty string when none was recorded. */
  contentType: string;
};

export type FilesNamespace = {
  read(bucket: string, options: FilesReadOptions): Promise<FilesReadResult>;
};

const invalidField = (field: string, message: string, extra: Record<string, unknown> = {}): RuntimeKError =>
  new RuntimeKError("K9O_INVALID_FIELD_VALUE", message, { field, ...extra });

const invalidResponse = (header: string, message: string): RuntimeKError =>
  new RuntimeKError("K9O_INVALID_RESPONSE", message, { header });

export function makeFiles(transport: Transport, projectSlug: string): FilesNamespace {
  return {
    async read(bucket, options) {
      if (typeof bucket !== "string" || bucket.length === 0) throw invalidField("bucket", "bucket must be a non-empty string");
      const { path, offset, length } = options;
      if (typeof path !== "string" || path.length === 0) throw invalidField("path", "path must be a non-empty string");
      if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
        throw invalidField("offset", "offset must be a whole number of bytes, 0 or more");
      }
      if (length !== undefined) {
        if (!Number.isInteger(length) || length < 1) {
          throw invalidField("length", "length must be a whole number of bytes, 1 or more");
        }
        if (length > FILES_READ_MAX_LENGTH) {
          throw invalidField("length", `length is at most ${FILES_READ_MAX_LENGTH} bytes; read a larger object in ranges`, {
            max: FILES_READ_MAX_LENGTH,
          });
        }
      }
      const body: { path: string; offset?: number; length?: number } = { path };
      if (offset !== undefined) body.offset = offset;
      if (length !== undefined) body.length = length;
      const res = await transport.postBytes(
        `/@${projectSlug}/storage/buckets/${encodeURIComponent(bucket)}/objects/content`,
        body,
      );
      const readId = res.headers.get("K9O-Read-Id");
      if (readId === null || readId.length === 0) {
        throw invalidResponse("K9O-Read-Id", "The object read came back without a K9O-Read-Id header");
      }
      const sizeHeader = res.headers.get("K9O-Object-Size");
      if (sizeHeader === null || (sizeHeader !== "" && !/^\d+$/.test(sizeHeader))) {
        throw invalidResponse("K9O-Object-Size", "The object read came back without a usable K9O-Object-Size header");
      }
      return {
        bytes: res.bytes,
        readId,
        size: sizeHeader === "" ? null : Number(sizeHeader),
        contentType: res.headers.get("K9O-Object-Content-Type") ?? "",
      };
    },
  };
}
