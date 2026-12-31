// Test-only replacement: the production AWS SDK is never loaded by these tests.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@aws-sdk/client-sesv2') return { url: new URL('./ses-stub.mjs', import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
}
