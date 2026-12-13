<script lang="ts">
  import { onMount } from 'svelte';

  let canvas = $state<HTMLCanvasElement | null>(null);
  let ctx: CanvasRenderingContext2D | null = null;
  let animationFrameId = 0;

  const PADDLE_WIDTH = 10;
  const PADDLE_HEIGHT = 80;
  const BALL_SIZE = 10;
  const KEY_PADDLE_SPEED = 7;

  const width = 600;
  const height = 400;

  let playerY = 160;
  let aiY = 160;
  let ballX = 300;
  let ballY = 200;
  let ballSpeedX = 5;
  let ballSpeedY = 5;

  let playerScore = $state(0);
  let aiScore = $state(0);
  let playing = $state(false);
  // -1 up, 1 down, 0 idle: held arrow keys move the paddle every frame.
  let keyDirection = 0;

  function resetBall() {
    ballX = width / 2;
    ballY = height / 2;
    ballSpeedX = -ballSpeedX;
    ballSpeedY = (Math.random() > 0.5 ? 1 : -1) * 5;
  }

  // Imperfect tracking: only nudges toward the ball, never snaps to it.
  function updateAI() {
    const aiCenter = aiY + PADDLE_HEIGHT / 2;
    if (aiCenter < ballY - 10) {
      aiY += 4;
    } else if (aiCenter > ballY + 10) {
      aiY -= 4;
    }
    aiY = Math.max(0, Math.min(height - PADDLE_HEIGHT, aiY));
  }

  function movePlayerPaddle(y: number) {
    playerY = Math.max(0, Math.min(height - PADDLE_HEIGHT, y));
    if (!playing) playing = true;
  }

  function updateBallPosition() {
    if (playing) {
      ballX += ballSpeedX;
      ballY += ballSpeedY;
    }
  }

  function bounceOffWalls() {
    if (ballY <= 0 || ballY + BALL_SIZE >= height) {
      ballSpeedY = -ballSpeedY;
    }
  }

  // Shared by both paddles: reverse X, pin the ball to the paddle face, steer by hit position.
  function bounceOffPaddle(paddleY: number, clampedBallX: number) {
    ballSpeedX = -ballSpeedX;
    ballX = clampedBallX;
    const deltaY = ballY - (paddleY + PADDLE_HEIGHT / 2);
    ballSpeedY = deltaY * 0.2;
  }

  function checkPlayerPaddleCollision() {
    if (
      ballX <= PADDLE_WIDTH * 2 &&
      ballY + BALL_SIZE >= playerY &&
      ballY <= playerY + PADDLE_HEIGHT
    ) {
      bounceOffPaddle(playerY, PADDLE_WIDTH * 2);
    }
  }

  function checkAiPaddleCollision() {
    if (
      ballX + BALL_SIZE >= width - PADDLE_WIDTH * 2 &&
      ballY + BALL_SIZE >= aiY &&
      ballY <= aiY + PADDLE_HEIGHT
    ) {
      bounceOffPaddle(aiY, width - PADDLE_WIDTH * 2 - BALL_SIZE);
    }
  }

  function pauseAfterScore() {
    resetBall();
    playing = false;
    setTimeout(() => (playing = true), 1000);
  }

  function checkScoring() {
    if (ballX < 0) {
      aiScore++;
      pauseAfterScore();
    } else if (ballX > width) {
      playerScore++;
      pauseAfterScore();
    }
  }

  function drawPaddle(x: number, y: number, color: string) {
    if (!ctx) return;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, PADDLE_WIDTH, PADDLE_HEIGHT);
  }

  function draw() {
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(150, 150, 150, 0.2)';
    ctx.beginPath();
    ctx.setLineDash([10, 15]);
    ctx.moveTo(width / 2, 0);
    ctx.lineTo(width / 2, height);
    ctx.stroke();

    drawPaddle(PADDLE_WIDTH, playerY, '#10b981'); // player: tertiary/green
    drawPaddle(width - PADDLE_WIDTH * 2, aiY, '#ef4444'); // AI: error/red

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(
      ballX + BALL_SIZE / 2,
      ballY + BALL_SIZE / 2,
      BALL_SIZE / 2,
      0,
      Math.PI * 2,
    );
    ctx.fill();

    ctx.font = 'bold 48px monospace';
    ctx.fillStyle = 'rgba(150, 150, 150, 0.15)';
    ctx.textAlign = 'right';
    ctx.fillText(playerScore.toString(), width / 2 - 40, 60);
    ctx.textAlign = 'left';
    ctx.fillText(aiScore.toString(), width / 2 + 40, 60);
  }

  function gameLoop() {
    if (!ctx) return;

    if (keyDirection)
      movePlayerPaddle(playerY + keyDirection * KEY_PADDLE_SPEED);
    updateAI();
    updateBallPosition();
    bounceOffWalls();
    checkPlayerPaddleCollision();
    checkAiPaddleCollision();
    checkScoring();
    draw();

    animationFrameId = requestAnimationFrame(gameLoop);
  }

  function handleMouseMove(e: MouseEvent) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleY = canvas.height / rect.height;
    const mouseY = (e.clientY - rect.top) * scaleY;
    movePlayerPaddle(mouseY - PADDLE_HEIGHT / 2);
  }

  function handleTouchMove(e: TouchEvent) {
    const touch = e.touches[0];
    if (!canvas || !touch) return;
    e.preventDefault(); // prevent scrolling
    const rect = canvas.getBoundingClientRect();
    const scaleY = canvas.height / rect.height;
    const touchY = (touch.clientY - rect.top) * scaleY;
    movePlayerPaddle(touchY - PADDLE_HEIGHT / 2);
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    keyDirection = e.key === 'ArrowUp' ? -1 : 1;
    movePlayerPaddle(playerY);
  }

  function handleKeyup(e: KeyboardEvent) {
    if (
      (e.key === 'ArrowUp' && keyDirection === -1) ||
      (e.key === 'ArrowDown' && keyDirection === 1)
    )
      keyDirection = 0;
  }

  onMount(() => {
    if (!canvas) return;
    ctx = canvas.getContext('2d');

    canvas.width = width;
    canvas.height = height;

    // Svelte 5 has no event modifiers; register touchmove manually so preventDefault() works.
    canvas.addEventListener('touchmove', handleTouchMove, { passive: false });

    // The serve waits for the first input, so nothing moves on its own.
    resetBall();
    gameLoop();

    return () => {
      cancelAnimationFrame(animationFrameId);
      canvas?.removeEventListener('touchmove', handleTouchMove);
    };
  });
</script>

<div
  class="relative mx-auto mt-8 aspect-[3/2] w-full max-w-[600px] overflow-hidden rounded-xl border border-[var(--color-on-surface-muted)] bg-[var(--color-surface-container)] shadow-2xl"
>
  <div
    class="absolute inset-x-0 top-0 flex items-center justify-between px-6 py-3 text-xs font-semibold tracking-widest text-[var(--color-on-surface-muted)]"
  >
    <span>YOU</span>
    <span>SYS.AI</span>
  </div>

  <!-- application lets screen readers pass the arrow keys through to the game. -->
  <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
  <canvas
    bind:this={canvas}
    tabindex="0"
    role="application"
    aria-label="Pong against SYS.AI. Move your paddle with the mouse, touch, or the up and down arrow keys."
    onmousemove={handleMouseMove}
    onkeydown={handleKeydown}
    onkeyup={handleKeyup}
    onblur={() => (keyDirection = 0)}
    class="block h-full w-full cursor-none touch-none focus-visible:ring-2 focus-visible:ring-[var(--color-tertiary)] focus-visible:outline-none focus-visible:ring-inset"
  ></canvas>
  <p role="status" class="sr-only">You {playerScore}, SYS.AI {aiScore}</p>

  {#if !playing && playerScore === 0 && aiScore === 0}
    <div
      class="pointer-events-none absolute inset-0 flex items-center justify-center"
    >
      <span
        class="animate-pulse rounded bg-black/50 px-3 py-1 text-sm font-semibold text-white backdrop-blur"
      >
        Move the mouse or press ↑↓ to start
      </span>
    </div>
  {/if}
</div>
