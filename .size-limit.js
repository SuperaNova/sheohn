// Gzip budgets for dist/client/_astro/*.js: measured size + ~10% headroom.
// To grow a limit, remeasure — don't bump to silence CI. `gzip: true` is
// explicit because size-limit v12 defaults to brotli.
export default [
  // Svelte islands (client:load / client:idle / client:visible components)
  {
    name: 'CommandDeck',
    path: 'dist/client/_astro/CommandDeck.*.js',
    gzip: true,
    limit: '14.3 KB',
  },
  // Lazy chunk: AI SDK chat client + transport, loaded when the deck first opens.
  {
    name: 'agent-chat',
    path: 'dist/client/_astro/agent-chat.*.js',
    gzip: true,
    limit: '52 KB',
  },
  {
    name: 'HeaderNav',
    path: 'dist/client/_astro/HeaderNav.*.js',
    gzip: true,
    limit: '3 KB',
  },
  {
    name: 'HeroSection',
    path: 'dist/client/_astro/HeroSection.*.js',
    gzip: true,
    limit: '4.3 KB',
  },
  {
    name: 'ContactForm',
    path: 'dist/client/_astro/ContactForm.*.js',
    gzip: true,
    limit: '2.7 KB',
  },
  {
    name: 'WorkManifest',
    path: 'dist/client/_astro/WorkManifest.*.js',
    gzip: true,
    limit: '2.4 KB',
  },
  {
    name: 'PongGame',
    path: 'dist/client/_astro/PongGame.*.js',
    gzip: true,
    limit: '1.8 KB',
  },
  {
    name: 'Loader',
    path: 'dist/client/_astro/Loader.*.js',
    gzip: true,
    limit: '1.6 KB',
  },
  // Boot-log line data + builders, code-split because Loader and
  // CommandDeck (DeckBootLog) both import it.
  {
    name: 'dmesg-boot-lines',
    path: 'dist/client/_astro/dmesg.*.js',
    gzip: true,
    limit: '1.9 KB',
  },
  {
    name: 'Lightbox',
    path: 'dist/client/_astro/Lightbox.*.js',
    gzip: true,
    limit: '1.4 KB',
  },
  {
    name: 'PdfEmbed',
    path: 'dist/client/_astro/PdfEmbed.*.js',
    gzip: true,
    limit: '1.6 KB',
  },
  {
    name: 'TableOfContents',
    path: 'dist/client/_astro/TableOfContents.*.js',
    gzip: true,
    limit: '1.3 KB',
  },
  {
    name: 'ScenePilot',
    path: 'dist/client/_astro/ScenePilot.*.js',
    gzip: true,
    limit: '1.2 KB',
  },
  {
    name: 'ScrollProgress',
    path: 'dist/client/_astro/ScrollProgress.*.js',
    gzip: true,
    limit: '1.2 KB',
  },
  {
    name: 'RumCollector',
    path: 'dist/client/_astro/RumCollector.*.js',
    gzip: true,
    limit: '0.8 KB',
  },
  {
    name: 'ArchitectureDiagram',
    path: 'dist/client/_astro/ArchitectureDiagram.*.js',
    gzip: true,
    limit: '2.7 KB',
  },
  {
    name: 'ExperienceTimeline',
    path: 'dist/client/_astro/ExperienceTimeline.*.js',
    gzip: true,
    limit: '1 KB',
  },
  {
    name: 'StaleNotice',
    path: 'dist/client/_astro/StaleNotice.*.js',
    gzip: true,
    limit: '1 KB',
  },

  // Case-study content chunks (per-project MDX-derived data, code-split by
  // Astro/Vite because each project page dynamically imports its own).
  {
    name: 'case-study-crucible',
    path: 'dist/client/_astro/crucible.*.js',
    gzip: true,
    limit: '5 KB',
  },
  {
    name: 'case-study-animo',
    path: 'dist/client/_astro/animo.*.js',
    gzip: true,
    limit: '4.3 KB',
  },
  {
    name: 'case-study-lexicon',
    path: 'dist/client/_astro/lexicon.*.js',
    gzip: true,
    limit: '2.5 KB',
  },
  {
    name: 'personalInfo',
    path: 'dist/client/_astro/personalInfo.*.js',
    gzip: true,
    limit: '1.9 KB',
  },

  // Framework internals. `client.<hash>.js` is Svelte's runtime plus Astro's router
  // core; their hashed names can't be told apart, so they share one budget.
  {
    name: 'svelte-and-astro-runtime',
    path: 'dist/client/_astro/client.????????.js',
    gzip: true,
    limit: '25.7 KB',
  },
  {
    name: 'client-router-script',
    path: 'dist/client/_astro/ClientRouter.astro_astro_type_script_*.js',
    gzip: true,
    limit: '0.9 KB',
  },
  {
    name: 'prefetch',
    path: 'dist/client/_astro/prefetch.*.js',
    gzip: true,
    limit: '1.3 KB',
  },
  {
    // svelte/transition, wrapped to honour reduced motion.
    name: 'reduced-motion',
    path: 'dist/client/_astro/reduced-motion.*.js',
    gzip: true,
    limit: '1 KB',
  },
  {
    name: 'svelte-motion',
    path: 'dist/client/_astro/motion.*.js',
    gzip: true,
    limit: '1.5 KB',
  },
  {
    name: 'theme-store',
    path: 'dist/client/_astro/store.*.js',
    gzip: true,
    limit: '1.2 KB',
  },
  // Vercel Analytics bootstrap from index.astro, kept
  // external so the CSP script hashes stay stable across bundler bumps.
  {
    name: 'vercel-bootstraps',
    path: 'dist/client/_astro/index.astro_astro_type_script_*.js',
    gzip: true,
    limit: '1.5 KB',
  },

  // Aggregate safety net: all client JS combined, including chunks not
  // individually budgeted above.
  {
    name: 'total-client-js',
    path: 'dist/client/_astro/*.js',
    gzip: true,
    limit: '132 KB',
  },
];
