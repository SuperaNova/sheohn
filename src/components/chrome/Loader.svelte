<script lang="ts">
  import { onMount } from 'svelte';
  import { fly } from '../../lib/reduced-motion';
  import { cubicOut } from 'svelte/easing';
  import type { BootInfo } from '../../lib/boot-info';
  import { buildLoaderLines } from '../../lib/dmesg';
  import { currentNotice } from '../../lib/stale-notice';

  // bootInfo is a build-time prop (see CommandDeck); defaulted so rendering without it is safe.
  let {
    bootInfo = {
      commitSha: 'dev',
      buildTimestamp: new Date().toISOString(),
      dependencyCount: 0,
    },
  }: { bootInfo?: BootInfo } = $props();

  let infoStale = $state(false);
  const lines = $derived.by(() =>
    buildLoaderLines(bootInfo, { reviewedOn: bootInfo.reviewedOn, infoStale }),
  );

  // Non-linear reveal cadence (bursts plus longer beats), deterministic for stable screenshots/e2e;
  // separate from each line's fake dmesg timestamp.
  const LINE_DELAYS_MS = [
    30, 20, 15, 20, 25, 60, 15, 20, 15, 50, 20, 40, 15, 40, 15, 110, 20, 15, 45,
    15, 120, 15, 15, 20, 15, 90, 15, 15, 15, 15, 15, 15, 15, 60, 15, 70, 15, 15,
    80, 20, 90, 20, 100, 60,
  ];
  const HOLD_MS = 200;
  const FAILSAFE_MS = 1500;

  let isLoading = $state(true);
  let lineCount = $state(0);
  let logEl = $state<HTMLElement | null>(null);
  let finished = false;

  function finish() {
    if (finished) return;
    finished = true;
    isLoading = false;
    document.body.style.overflow = '';
  }

  // Skippable on any key/click — instantly reveals every remaining line.
  function skip() {
    if (finished) return;
    lineCount = lines.length;
    finish();
  }

  $effect(() => {
    void lineCount;
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  });

  onMount(() => {
    infoStale = bootInfo.reviewedOn
      ? currentNotice(bootInfo.reviewedOn).show
      : false;
    if (
      typeof document !== 'undefined' &&
      document.documentElement.classList.contains('skip-loader')
    ) {
      finished = true;
      isLoading = false;
      return;
    }

    const connection = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    const slowLink =
      performance.now() > FAILSAFE_MS ||
      connection?.saveData === true ||
      ['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '');
    if (slowLink) {
      lineCount = lines.length;
      finish();
      return;
    }

    // Playing the full sequence: keep the CSS failsafe from hiding it early.
    if (logEl) logEl.style.animation = 'none';
    document.body.style.overflow = 'hidden';

    // Respect reduced motion: skip the boot animation, show the end state.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      lineCount = lines.length;
      const t = setTimeout(finish, HOLD_MS);
      return () => {
        clearTimeout(t);
        document.body.style.overflow = '';
      };
    }

    const timers: ReturnType<typeof setTimeout>[] = [];
    let elapsed = 0;
    lines.forEach((_, i) => {
      elapsed += LINE_DELAYS_MS[i] ?? 50;
      timers.push(
        setTimeout(() => {
          lineCount = i + 1;
        }, elapsed),
      );
    });
    timers.push(setTimeout(finish, elapsed + HOLD_MS));

    return () => {
      timers.forEach(clearTimeout);
      document.body.style.overflow = '';
    };
  });

  function handleKeydown(e: KeyboardEvent) {
    // Loader never unmounts (client:load), so this listener must no-op once finished or it would
    // swallow every keystroke (e.g. Enter in the deck).
    if (finished) return;
    // Prevent scroll and browser defaults (space, /, arrows) while the overlay is up.
    e.preventDefault();
    skip();
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if isLoading}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <div
    id="global-loader"
    role="log"
    aria-label="Boot sequence"
    aria-live="polite"
    bind:this={logEl}
    onclick={skip}
    out:fly={{ y: '-100%', duration: 500, easing: cubicOut }}
    class="fixed inset-0 z-[200] overflow-y-auto bg-[var(--color-console-surface)] p-4 font-mono text-[11px] leading-snug text-[var(--color-console-text)] sm:p-6 sm:text-[13px]"
  >
    {#each lines.slice(0, lineCount) as line (line.ts)}
      <div>
        <span class="whitespace-pre text-[var(--color-console-signal)]"
          >{line.ts}</span
        >
        {#if line.tag}
          <span class="text-[var(--color-console-warn)]">{line.tag}:</span>
        {/if}
        {line.text}
      </div>
    {/each}
  </div>
{/if}
