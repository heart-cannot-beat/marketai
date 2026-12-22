/**
 * Apart from `domain-errors`, so that the Jest setup, which runs before every
 * suite, does not load `lib/env` with it: `lib/env` reads the environment
 * when it is first imported, and some suites set theirs first.
 */
let missingErrorCode: (code: string) => void = () => undefined;

/**
 * Called with a code that has no `error-<code>` copy. The interface then
 * shows the code itself; the Jest setup makes it fail the test instead.
 */
export function onMissingErrorCode(handler: (code: string) => void) {
  missingErrorCode = handler;
}

export function reportMissingErrorCode(code: string) {
  missingErrorCode(code);
}
