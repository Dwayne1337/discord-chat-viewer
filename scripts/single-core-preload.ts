// Reproduce the one-core runner before zip.js initializes its default pool.
Object.defineProperty(navigator, 'hardwareConcurrency', { value: 1, configurable: true })
