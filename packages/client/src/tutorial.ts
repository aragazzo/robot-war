// Onboarding tutorial (spec 10, M5): a short guided tour of the build-fight-review loop.
// Each step highlights one element with a spotlight and a card. "click" steps move on when the
// player does the thing (so the tour teaches by doing); the others have a Next button.
// The tour never blocks the page: everything stays clickable, and Skip ends it at any point.

export type View = 'build' | 'garage' | 'ranked' | 'fight';

interface Step {
  view?: View; // switch to this screen first
  target?: string; // CSS selector to highlight; none = a centred card
  title: string;
  text: string;
  advance: 'next' | 'click';
}

const STEPS: Step[] = [
  {
    title: 'Welcome to Robot Battle Maze',
    text: 'You never steer your robot in a fight. You build its brain and its loadout, then watch it fight in a maze. Losses teach: every replay shows what the brain did. This tour takes about a minute.',
    advance: 'next',
  },
  {
    view: 'build',
    target: '.root-list > li > .row',
    title: 'The brain',
    text: 'Twenty times a second, your robot starts here at the root and does the first step that applies, top to bottom.',
    advance: 'next',
  },
  {
    view: 'build',
    target: '.root-list > li > .gl > li:first-child > .row',
    title: 'A condition',
    text: '"If enemy visible" only lets its steps run when it is true. Enemy visible means Aware: your robot has seen the enemy for its whole reaction time. Tap any step to change it, or "+ Add step" to add one.',
    advance: 'next',
  },
  {
    view: 'build',
    target: '.ed-meter',
    title: 'Processor budget',
    text: 'Every step costs a node. A new robot has 8. Upgrading the Processor in the Garage buys a bigger brain.',
    advance: 'next',
  },
  {
    view: 'build',
    target: '#b-fight',
    title: 'Try it',
    text: 'Press Practice to run a fight against a bot. Practice is instant and pays nothing.',
    advance: 'click',
  },
  {
    view: 'fight',
    target: '#game',
    title: 'Watch the fight',
    text: 'Each robot\'s vision cone turns from grey to yellow when it spots the enemy, then red once it can act. That delay is reaction time, and it decides most fights. After 2 minutes the maze starts burning from the outside in.',
    advance: 'next',
  },
  {
    view: 'fight',
    target: '.tab[data-tab="trace"]',
    title: 'Review',
    text: 'Open Trace to see which part of the brain was in control at every moment, plus damage dealt and time spent blind.',
    advance: 'click',
  },
  {
    view: 'fight',
    target: '.view-tab[data-view="garage"]',
    title: 'The Garage',
    text: 'Upgrades, guns and equipment live in the Garage. Open it.',
    advance: 'click',
  },
  {
    view: 'garage',
    target: '.ch-list .ch:first-child [data-challenge]',
    title: 'Your first challenge',
    text: 'Challenges pay XP and credits, win or lose. Fight the Rookie Camper with the brain you just saw.',
    advance: 'click',
  },
  {
    view: 'fight',
    target: '#scrub',
    title: 'Skip ahead',
    text: 'The result and your rewards appear when the replay reaches the end. Drag here to jump there. Spend the credits in the Garage.',
    advance: 'next',
  },
  {
    view: 'fight',
    target: '.view-tab[data-view="ranked"]',
    title: 'When you are ready',
    text: 'Ranked fights a locked copy of another player\'s build, and your build defends while you are away. That is the whole loop: build, fight, review, upgrade. Good luck!',
    advance: 'next',
  },
];

const DONE_KEY = 'rbm.tutorial.v1';

function doneFor(): string[] {
  try {
    return JSON.parse(localStorage.getItem(DONE_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export class Tutorial {
  private step = -1;
  private user = '';
  private readonly spot: HTMLDivElement;
  private readonly card: HTMLDivElement;
  private timer = 0;

  constructor(private readonly showView: (v: View) => void) {
    this.spot = document.createElement('div');
    this.spot.className = 'tut-spot';
    this.card = document.createElement('div');
    this.card.className = 'tut-card';
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-live', 'polite');
    this.spot.hidden = this.card.hidden = true;
    document.body.append(this.spot, this.card);
    this.card.addEventListener('click', (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (b?.dataset.tut === 'next') this.go(this.step + 1);
      else if (b?.dataset.tut === 'skip') this.finish();
    });
    // "click" steps: move on when the player presses the highlighted thing.
    document.addEventListener(
      'click',
      (ev) => {
        const s = STEPS[this.step];
        if (!s || s.advance !== 'click' || !s.target) return;
        const el = document.querySelector(s.target);
        if (el && el.contains(ev.target as Node)) setTimeout(() => this.go(this.step + 1), 150);
      },
      true,
    );
    window.addEventListener('resize', () => this.place());
    window.addEventListener('scroll', () => this.place(), true);
  }

  /** Start the tour for a player who has not finished it here yet. */
  maybeStart(username: string): void {
    this.user = username.toLowerCase();
    if (!doneFor().includes(this.user)) this.start();
  }

  start(): void {
    this.go(0);
  }

  private finish(): void {
    try {
      localStorage.setItem(DONE_KEY, JSON.stringify([...new Set([...doneFor(), this.user])]));
    } catch {
      // not remembered: the tour may show again next time
    }
    this.step = -1;
    this.spot.hidden = this.card.hidden = true;
    clearInterval(this.timer);
  }

  private go(i: number): void {
    if (i >= STEPS.length) {
      this.finish();
      return;
    }
    this.step = i;
    const s = STEPS[i];
    if (s.view) this.showView(s.view);
    this.card.innerHTML = `
      <div class="tut-head"><span class="muted small">${i + 1} of ${STEPS.length}</span>
        <button type="button" class="linkish small" data-tut="skip">Skip tour</button></div>
      <h3>${s.title}</h3>
      <p>${s.text}</p>
      ${s.advance === 'next' ? `<button type="button" class="btn primary" data-tut="next">${i === STEPS.length - 1 ? 'Done' : 'Next'}</button>` : '<p class="muted small">Tap the highlighted button to continue.</p>'}`;
    this.card.hidden = false;
    // The target may appear a moment later (a new screen, a replay starting), so keep placing.
    clearInterval(this.timer);
    let scrolled = false;
    this.timer = window.setInterval(() => {
      const el = s.target ? document.querySelector<HTMLElement>(s.target) : null;
      if (el && !scrolled) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        scrolled = true;
      }
      this.place();
    }, 250);
    this.place();
    this.card.querySelector<HTMLButtonElement>('button[data-tut="next"]')?.focus();
  }

  private place(): void {
    const s = STEPS[this.step];
    if (!s) return;
    const el = s.target ? document.querySelector<HTMLElement>(s.target) : null;
    const r = el?.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardW = Math.min(360, vw - 24);
    this.card.style.width = `${cardW}px`;
    if (!r || r.width === 0) {
      this.spot.hidden = true;
      this.card.style.left = `${(vw - cardW) / 2}px`;
      this.card.style.top = `${Math.max(12, vh / 2 - this.card.offsetHeight / 2)}px`;
      return;
    }
    const pad = 6;
    this.spot.hidden = false;
    Object.assign(this.spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
    const h = this.card.offsetHeight;
    const below = r.bottom + 14;
    const top = below + h < vh - 8 ? below : Math.max(8, r.top - 14 - h);
    this.card.style.top = `${top}px`;
    this.card.style.left = `${Math.min(vw - cardW - 12, Math.max(12, r.left + r.width / 2 - cardW / 2))}px`;
  }
}
