# @k9o/extension-runtime — Changelog

## 2.0.3

- No change; released with `@k9o/extension-cli`.

## 2.0.2

- No change; released with `@k9o/extension-manifest`.

## 2.0.1

- No change; released with `@k9o/extension-manifest`.

## 2.0.0

A major release: it speaks the platform's snake_case wire only.

### Added

- `k9o.extensions.get(slug).call(method, path, { body?, query? })`: call a route another extension declares with `auth: "extension"`. It returns the callee's own `{ status, body }`, including a 4xx or 5xx the callee chose; a refusal made by the gateway (no grant, route not declared, caller not admitted, role too low) throws a KError. The caller needs the grant `extensions` / `invoke` naming the callee.

### Fixed

- `k9o.fetch` works from a sandbox: it posts to the guest's egress listener (`/_k9o/v1/egress`) with the body in `bodyB64`. Before, every call was refused.
- A redirect followed by a `fetch` that ignores `redirect: "manual"` without setting `redirected` is refused when it reached another origin.
- The runtime reads and writes the platform's snake_case wire everywhere: the `/invoke` body, the BFF `caller` and `origin`, hook payloads including `call_decided`, the response envelope's `meta`, and every `k9o.*` request and response. The typed objects your handlers see keep their camelCase names; your own maps (payloads, metadata, config, table rows) are passed through as they are. Without this release an extension bundle cannot serve a current platform.
- `k9o.audit`'s project feed types `outcome` as `"ok" | "fail" | "denied"`, the values the platform sends, and `BffRequest.origin` includes the `service` and `end_user` kinds.

- The per-dispatch frame context is read with the gateway's snake_case keys (`plugin_token`, `base_url`, `project_id`, `project_slug`, `extension_slug`, `expires_at`, `hook_name`, `webhook_path`, `delivery_id`). It was read as camelCase, so every bff, hook and webhook dispatch from a gateway that sends snake_case failed with `dispatch context has no plugin_token`.
- A webhook delivery is read with the gateway's snake_case payload keys. The handler gets `deliveryId` (the frame's, never the payload's), `receivedAt`, `contentType` and `replayId`; a payload copy of the delivery id in either spelling, or of `webhook_path`, is dropped, and one that names a different delivery id is refused.

### Changed

- A redirect to another origin is refused (`K9O_REDIRECT_REFUSED`, reason `cross_origin`, naming the origin only) instead of followed without credentials. A same-origin hop keeps its headers.

## 1.7.0

### Added

- `k9o.audit.emit()`: an extension writes an audit event under its own name, with an optional `targetKind`, `targetId` and `eventId`. The name is checked before any request is sent, and a name that carries the `extensions.` prefix is refused.
- `k9o.vectors.upsert` options `alsoAbout`, to attribute a chunk to further end users when it is written from a read, and `sourceCollection`, to name the collection a chunk came from.

## 1.6.0

### Changed

- `vectors.upsert` returns `rows[{ id, contentHash }]`. `VectorRow` takes `text` and no longer carries `contentHash`.
- Plain `http` off loopback is refused unless the client is built with an explicit opt-in. Redirects are followed by hand, and credentials are dropped when a redirect leaves the origin.
- Requests follow a project's home region.
- `messaging.send` frames are routed to the function path.

### Added

- `k9o.vectors.delete`, and `k9o.vectors.hashes`, which pages through the content hashes of one source handle by cursor.
- `k9o.files.read`: object bytes through a raw-bytes transport method; the size is `null` when it is unknown.
- `k9o.authMigrations`: create a run, read a run and create users, for a sign-in migration extension.
- The `fromRead` option on `vectors.upsert`, refused client-side together with `subjectIds`.
- `credentials.send` forwards `deviceLease` for push sends.
- `BffRequest.caller` carries every kind the gateway sends: `event`, `erasure`, `extension`, `platform` (with the purposes `password_range` and `setting_verify`), `service_token` and `end_user`.

## 1.5.0

### Changed

- The package is renamed from `@k9o/extensions-sdk` to `@k9o/extension-runtime`, so its name says its job: what an extension's own code calls while it runs. The manifest package is `@k9o/extension-manifest`.
- Versions start again at 1.5.0 under the new name.
- README rewritten to describe what the package contains.
