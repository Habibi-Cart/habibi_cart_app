// Phase 2B.2 deliberately keeps provider UI inactive; the API contract remains in npm test.
// Retain the old command as a compatibility entry point for the current offline workflow.
console.log('Provider interfaces are inactive in Shipping. Running current offline ZIP UI regression scenarios.');
await import('./zip-autofill-smoke.mjs');
