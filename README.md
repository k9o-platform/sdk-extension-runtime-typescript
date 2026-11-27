# @k9o/extension-runtime

Official runtime client for code running inside a [Kilimanjaro](#73-about-kilimanjaro) extension.

Use it from your extension's own code to read and write data, generate text and embeddings, and call the other platform services your manifest has been granted. Every call goes through the platform gateway with your extension's token, so it can do only what the manifest declares.

## Contents

**A. Get started**

1. [Links](#1-links)
2. [Install](#2-install)
3. [Choose the right package](#3-choose-the-right-package)
4. [Quick start](#4-quick-start)

**B. Use the runtime client**

5. [Calling a service with a credential](#5-calling-a-service-with-a-credential)

**C. Troubleshoot**

6. [Errors](#6-errors)

**D. Reference**

7. [Appendix](#7-appendix)
   - 7.1 [Requirements](#71-requirements)
   - 7.2 [Namespaces](#72-namespaces)
   - 7.3 [About Kilimanjaro](#73-about-kilimanjaro)
8. [License](#8-license)

## A. Get started

### 1. Links

- Website: <https://kilimanjaro.dev>
- Documentation / Developer Hub: <https://docs.kilimanjaro.dev>
- API: <https://api.k9o.io>
- Console: <https://console.k9o.io>
- Open source
  - Platform: <https://github.com/k9o-platform>
  - Community: <https://github.com/k9o-community>

### 2. Install

```bash
npm install @k9o/extension-runtime
```

```bash
bun add @k9o/extension-runtime
```

```bash
pnpm add @k9o/extension-runtime
```

The package ships TypeScript source and needs Bun 1.1 or later to run. Declare the grants you need in your manifest with [`@k9o/extension-manifest`](https://www.npmjs.com/package/@k9o/extension-manifest) as a development dependency. `k9o-ext init` creates a project with both already wired.

### 3. Choose the right package

| Package | Use it when you are… | Registry | Source |
| --- | --- | --- | --- |
| `@k9o/core` | Building a backend service that uses the platform's data, compute, governance and control features. | [npm](https://www.npmjs.com/package/@k9o/core) | [sdk-typescript](https://github.com/k9o-platform/sdk-typescript) |
| `@k9o/gate` | Implementing sign-up, sign-in, sessions, federation and end-user identity, or verifying a Gate token. | [npm](https://www.npmjs.com/package/@k9o/gate) | [sdk-gate-typescript](https://github.com/k9o-platform/sdk-gate-typescript) |
| `@k9o/extension-client` | Calling an extension installed in your project, by its slug, through typed bindings. To write an extension, use the extension runtime package instead. | [npm](https://www.npmjs.com/package/@k9o/extension-client) | [sdk-extension-client-typescript](https://github.com/k9o-platform/sdk-extension-client-typescript) |
| `@k9o/extension-runtime` | Writing an extension: reading and writing data, generating text and embeddings, and calling the platform services the extension's manifest grants. | [npm](https://www.npmjs.com/package/@k9o/extension-runtime) | [sdk-extension-runtime-typescript](https://github.com/k9o-platform/sdk-extension-runtime-typescript) |
| `@k9o/extension-manifest` | Declaring an extension's manifest: its permissions, surfaces and endpoints, checked the way the platform checks them at registration. | [npm](https://www.npmjs.com/package/@k9o/extension-manifest) | [sdk-extension-manifest-typescript](https://github.com/k9o-platform/sdk-extension-manifest-typescript) |
| `@k9o/kibo` | Keeping secrets in the vault, or encrypting and decrypting with a key you hold. | [npm](https://www.npmjs.com/package/@k9o/kibo) | [sdk-kibo-typescript](https://github.com/k9o-platform/sdk-kibo-typescript) |
| `@k9o/barbican` | Checking model input and redacting model output on your own machine, with no account. | [npm](https://www.npmjs.com/package/@k9o/barbican) | [sdk-barbican-typescript](https://github.com/k9o-platform/sdk-barbican-typescript) |
| `@k9o/cli` | Operating projects from a terminal or CI: migrations, functions, sign-in providers and secrets. | [npm](https://www.npmjs.com/package/@k9o/cli) | [k9o-cli](https://github.com/k9o-platform/k9o-cli) |

### 4. Quick start

The manifest needs `p.ai.generate()` for this call.

```ts
import { createExtensionClient } from "@k9o/extension-runtime";

const k9o = createExtensionClient();

const result = await k9o.ai.generate("Say hi in three words", { maxTokens: 20 });
console.log(`Output: ${result.data.content}`);
```

Illustrative output (a model's reply varies):

```text
Output: Hi there, friend!
```

The client reads its project, token and gateway address from the sandbox the platform runs your extension in. In tests, pass them yourself:

```ts
const k9o = createExtensionClient({ context, fetchFn });
```

## B. Use the runtime client

### 5. Calling a service with a credential

Declare `p.egress.authenticatedSend("openai-api")` and a `requires` entry for the role. The platform signs the request with the bound credential; your code never sees it.

```ts
const res = await k9o.credentials.send("openai-api", { method: "GET", url: "https://api.openai.com/v1/models" });
console.log(`Output: ${res.status} ${new TextDecoder().decode(res.body).length > 0}`);
```

Illustrative output:

```text
Output: 200 true
```

`body` is bytes (decoded from the route's base64). Without the grant, `send` throws the gateway's refusal as a `KError`.

## C. Troubleshoot

### 6. Errors

A refusal from the gateway, such as a missing grant, is thrown as a `KError` with a stable `code`.

```ts
try {
  await k9o.ai.embed("hello");
} catch (error) {
  console.log(`Output: ${(error as { code: string }).code}`);
}
```

Illustrative output, for a manifest without `p.ai.embed()`:

```text
Output: K9O_ACCESS_DENIED
```

## D. Reference

### 7. Appendix

#### 7.1 Requirements

| Requirement | Version |
| --- | --- |
| Bun | 1.1 or newer |
| `@k9o/extension-manifest` | The same version, as a development dependency |

#### 7.2 Namespaces

The client exposes these on the object `createExtensionClient()` returns: `documents`, `collections`, `attributes`, `identity`, `policy`, `kibo`, `audit`, `ai`, `workflow`, `fetch`, `credentials`, `bff`, `tables`, `streaming`, `vectors`, `functions`, `hooks`, `webhookIngress`, `compliance`, `analytics`, `files` and `authMigrations`. Each call is allowed only if the manifest holds the matching grant.

#### 7.3 About Kilimanjaro

Kilimanjaro is a modular developer platform for building secure enterprise applications. You define AI agents, functions and data pipelines
on the platform. The SDKs let you deploy and invoke them, read and write your data, publish to and subscribe to streams, sign users in, and
encrypt with keys you hold.

It provides four building blocks:

- **Keep**: AI security and governance. Guardrails and policy for the agents you run.
- **Pulse**: data intelligence and real-time stream processing. Streams, analytics and live feeds.
- **Gate**: customer identity and access management. Sign-in and sessions, and automatic data scoping so a signed-in user reaches only their own data.
- **Kibo**: cryptographic keys and secrets management. Client-side encryption with keys you hold, and a secrets vault.

### 8. License

Apache-2.0 © Formelo Inc. See `LICENSE` and `NOTICE`.
