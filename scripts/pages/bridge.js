// The parent serves synthetic responses only. Never fall through to the browser network.
window.fetch = (input, init) => window.parent.fetch(input, init);
