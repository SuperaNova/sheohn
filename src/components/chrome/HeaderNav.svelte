<script lang="ts">
  import { onMount } from 'svelte';
  import { prefersReducedMotion, slide } from '../../lib/reduced-motion';

  import ThemeToggle from './ThemeToggle.svelte';
  import { personalInfo } from '../../data/personalInfo';

  const { resumeUrl } = personalInfo;

  const navItems = [
    { id: 'home', label: 'home', path: '/' },
    { id: 'projects', label: 'projects', path: '/projects' },
    { id: 'about', label: 'about', path: '/about' },
    { id: 'now', label: 'now', path: '/now' },
    ...(resumeUrl
      ? [{ id: 'resume', label: 'resume', path: resumeUrl, external: true }]
      : []),
  ];

  let activeId = $state('');
  let isMenuOpen = $state(false);
  let menuButton = $state<HTMLButtonElement | null>(null);
  // Client-only (empty on the server) to avoid a hydration mismatch on the live clock.
  let clock = $state('');

  function computeActive() {
    const path = window.location.pathname;
    if (path === '/' || path === '/index.html') {
      activeId = 'home';
    } else if (path.startsWith('/projects')) {
      activeId = 'projects';
    } else if (path.startsWith('/about')) {
      activeId = 'about';
    } else if (path.startsWith('/now')) {
      activeId = 'now';
    } else {
      activeId = '';
    }
  }

  // GitHub-style local time, e.g. "19:39 (UTC+08:00)".
  function tickClock() {
    const d = new Date();
    const time = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: personalInfo.timezone,
    }).format(d);
    const offset = (
      new Intl.DateTimeFormat('en-US', {
        timeZone: personalInfo.timezone,
        timeZoneName: 'longOffset',
      })
        .formatToParts(d)
        .find((p) => p.type === 'timeZoneName')?.value ?? 'UTC'
    ).replace('GMT', 'UTC');
    clock = `${time} (${offset})`;
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !isMenuOpen) return;
    isMenuOpen = false;
    menuButton?.focus();
  }

  onMount(() => {
    computeActive();
    tickClock();
    const clockId = setInterval(tickClock, 30_000);
    // Recompute and close the menu on every navigation so the active marker tracks the page.
    const onPageLoad = () => {
      computeActive();
      isMenuOpen = false;
    };
    document.addEventListener('astro:page-load', onPageLoad);
    return () => {
      clearInterval(clockId);
      document.removeEventListener('astro:page-load', onPageLoad);
    };
  });
</script>

<svelte:window onkeydown={onWindowKeydown} />

<header
  class="fixed inset-x-0 top-0 z-50 border-b-2 border-[var(--color-on-surface-muted)] bg-[var(--color-surface)]/95 backdrop-blur-md"
>
  <div
    class="mx-auto flex h-16 w-full max-w-[90rem] items-center justify-between px-6 md:px-10"
  >
    <a
      href="/"
      onclick={(e) => {
        if (window.location.pathname === '/') {
          e.preventDefault();
          window.scrollTo({
            top: 0,
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          });
        }
      }}
      class="font-display text-xl font-bold tracking-wide text-[var(--color-on-surface)]"
    >
      sheohn<span class="text-[var(--color-tertiary)]">.dev</span>
    </a>

    <nav
      aria-label="Primary"
      class="hidden items-center gap-6 font-mono text-[13px] md:flex"
    >
      {#each navItems as section (section.id)}
        {@render navLink(section, 'tracking-wide transition')}
      {/each}
    </nav>

    <div class="hidden items-center gap-4 md:flex">
      {#if clock}
        {@render clockChip(
          'hidden min-w-[8.5rem] items-center justify-end gap-1.5 font-mono text-[11px] tracking-wide text-[var(--color-on-surface-muted)] lg:flex',
        )}
      {/if}
      <ThemeToggle compact />
    </div>

    <div class="flex items-center gap-3 md:hidden">
      <ThemeToggle compact />
      <button
        bind:this={menuButton}
        type="button"
        aria-label={isMenuOpen ? 'Close menu' : 'Open menu'}
        aria-expanded={isMenuOpen}
        aria-controls="mobile-nav"
        class="text-[var(--color-on-surface)] transition hover:text-[var(--color-tertiary)]"
        onclick={() => (isMenuOpen = !isMenuOpen)}
      >
        {#if isMenuOpen}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="h-6 w-6"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        {:else}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="h-6 w-6"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M4 6h16M4 12h16M4 18h16"
            />
          </svg>
        {/if}
      </button>
    </div>
  </div>

  {#if isMenuOpen}
    <nav
      id="mobile-nav"
      aria-label="Mobile"
      transition:slide={{ duration: 250 }}
      class="border-b-2 border-[var(--color-on-surface-muted)] bg-[var(--color-surface)]/95 font-mono backdrop-blur-md md:hidden"
    >
      <div class="mx-auto flex max-w-[90rem] flex-col gap-4 px-6 py-5">
        {#each navItems as section (section.id)}
          {@render navLink(
            section,
            'text-sm tracking-wide transition',
            () => (isMenuOpen = false),
          )}
        {/each}
        {#if clock}
          {@render clockChip(
            'mt-2 flex items-center gap-2 border-t border-[var(--color-outline-variant)] pt-4 font-mono text-[11px] tracking-wide text-[var(--color-on-surface-muted)]',
          )}
        {/if}
      </div>
    </nav>
  {/if}
</header>

{#snippet navLink(
  section: (typeof navItems)[number],
  linkClass: string,
  onNavigate?: () => void,
)}
  {@const isActive = activeId === section.id}
  <a
    href={section.path}
    target={section.external ? '_blank' : undefined}
    rel={section.external ? 'noreferrer' : undefined}
    aria-current={isActive ? 'page' : undefined}
    class="{linkClass} {isActive
      ? 'text-[var(--color-tertiary)] underline decoration-2 underline-offset-[6px]'
      : 'text-[var(--color-on-surface-muted)] hover:text-[var(--color-on-surface)]'}"
    onclick={onNavigate}
  >
    {section.label}
  </a>
{/snippet}

{#snippet clockChip(wrapperClass: string)}
  <div class={wrapperClass} title="Jared's local time">
    <svg
      class="h-3 w-3"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
    <span class="tabular-nums">{clock}</span>
  </div>
{/snippet}
