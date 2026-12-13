import {
  fade as svelteFade,
  fly as svelteFly,
  scale as svelteScale,
  slide as svelteSlide,
  type TransitionConfig,
} from 'svelte/transition';

/**
 * Reduced-motion guard for JS-driven animations (rAF, springs, parallax), which the CSS media block
 * in global.css doesn't cover. SSR-safe: returns `false` without `window`/`matchMedia`.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Svelte transitions run on the Web Animations API, which global.css's reduced-motion rule can't reach.
function motionSafe<P>(
  transition: (node: Element, params?: P) => TransitionConfig,
) {
  return (node: Element, params?: P): TransitionConfig =>
    prefersReducedMotion() ? { duration: 0 } : transition(node, params);
}

export const fade = motionSafe(svelteFade);
export const fly = motionSafe(svelteFly);
export const scale = motionSafe(svelteScale);
export const slide = motionSafe(svelteSlide);
