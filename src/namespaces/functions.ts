/**
 * k9o.functions — Platform-tier function handler registration namespace.
 *
 * Extension authors register function handlers via `k9o.functions.handle(name, handler)`.
 * This is the SDK counterpart to k9o-init's `:8081` reverse-proxy target
 * (`invoke-server.ts` wires this
 * namespace's `dispatch()` to an actual HTTP listener).
 *
 * `name` matches the manifest's `background_logic.functions[].name` (ch09
 * `FunctionDescriptor`) for Path A (`runtime_tier: "container"`)
 * extensions — the extension's own persistent process serves invocations
 * for however many function names it registers.
 *
 * Handler ergonomics are RPC-style (Lambda-like): return the result value on
 * success, throw on failure. `dispatch()` catches thrown errors and maps them
 * to the runtime-error status (500) — extension authors never
 * construct HTTP status codes themselves.
 */

export type FunctionInvocationRequest = {
  /** Matches the manifest-declared function name being invoked. */
  functionName: string;
  /** Caller-supplied payload — the function's argument. */
  payload: unknown;
  /** Unique per-invocation id, minted by the gateway. */
  invocationId: string;
  /** Function version, when the platform tracks per-function versioning. */
  version?: unknown;
  /**
   * inject-locus — the plugin-token context (when the invocation
   * carries an extension-scoped token for gateway callbacks).
   */
  context?: unknown;
};

export type FunctionHandler = (
  req: FunctionInvocationRequest,
) => Promise<unknown> | unknown;

export type FunctionDispatchResult = {
  /** 200 on success; 500 when the handler threw; 400 when `functionName` has no registered handler. */
  status: number;
  body: unknown;
};

export type FunctionsNamespace = {
  /**
   * Register a handler for a function name.
   * Registering the same name twice overwrites the first handler (last-write-wins).
   */
  handle(name: string, handler: FunctionHandler): void;
  /**
   * Invoke the registered handler for a function invocation request.
   * Used by `startInvokeServer()` to serve k9o-init's `:8081` reverse-proxy target.
   * Returns `{ status: 400, body: { error: "..." } }` when no handler is registered.
   */
  dispatch(req: FunctionInvocationRequest): Promise<FunctionDispatchResult>;
  /** Inspect the set of names that have a registered handler. Frozen snapshot. */
  registeredNames(): readonly string[];
};

export function makeFunctions(): FunctionsNamespace {
  const registry = new Map<string, FunctionHandler>();

  return {
    handle(name, handler) {
      registry.set(name, handler);
    },

    async dispatch(req) {
      const handler = registry.get(req.functionName);
      if (!handler) {
        return {
          status: 400,
          body: { error: `No function handler registered for: ${req.functionName}` },
        };
      }
      try {
        const result = await handler(req);
        return { status: 200, body: result ?? null };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { status: 500, body: { error: message } };
      }
    },

    registeredNames() {
      return Object.freeze([...registry.keys()]);
    },
  };
}
