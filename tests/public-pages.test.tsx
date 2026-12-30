// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { homeSections } from '../apps/web/src/hive/destinations';
import { readGates } from '../apps/web/src/hive/gates';
import { setBillingOpenForTests } from '../apps/web/src/lib/billing-open';
import { featureFlags, unlockFeature } from '../apps/web/src/lib/feature-flags';
import {
  CELLS_EXAMPLE,
  TARIFF_ADDONS,
  TARIFF_PLANS,
  YEAR_MONTHS_CHARGED,
  cellsExample,
  publicTariffPlans
} from '../apps/web/src/lib/tariff-plans';
import { en } from '../apps/web/src/locales/en';
import { uk } from '../apps/web/src/locales/uk';
import { insertsJobPrice, translationPrice } from '../packages/shared/src/team/ai-credits';
import { TRANSLATION_UNITS_PER_MINUTE } from '../packages/shared/src/team/transcript-translation';
import { BILLING_CATALOG } from './fixtures/billing';

const auth = vi.hoisted(() => ({ session: null as object | null }));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useAuth: () => auth,
  useOptionalAuth: () => auth
}));
vi.mock('../apps/web/src/components/LanguageSwitch', () => ({ LanguageSwitch: () => null }));

// The referral surfaces follow the payment switch on the server; each case picks its state.
const referral = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/lib/referral-flag', () => ({
  referralUiEnabled: () => referral.on,
  useReferralUi: () => referral.on
}));

// Prices are written to two decimals, so the allowed set is too.
const cents = (n: number) => Math.round(n * 100) / 100;
const allowedPrices = new Set(
  [
    ...Object.values(TARIFF_PLANS).flatMap(plan => [
      plan.priceMonthUsd,
      plan.extraSeatUsd,
      plan.priceMonthUsd * YEAR_MONTHS_CHARGED,
      plan.extraSeatUsd * YEAR_MONTHS_CHARGED,
      plan.priceMonthUsd / plan.seatsIncluded,
      (plan.priceMonthUsd * YEAR_MONTHS_CHARGED) / plan.seatsIncluded
    ]),
    ...[...TARIFF_ADDONS.storage, ...TARIFF_ADDONS.cells].map(pack => pack.priceUsd)
  ].map(cents)
);

describe('the open pages', () => {
  it('renders the home page with its heading and no plan the public may not see', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    render(<Home />);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.queryByText(/student|учень/iu)).toBeNull();
    // The first import in the file loads the component library cold: 23 s on a busy laptop.
  }, 60_000);

  it.each([
    ['home', () => import('../apps/web/src/PublicHomePage')],
    ['pricing', () => import('../apps/web/src/public/PricingPage')]
  ])(
    'names the studio in the answer about plans on the %s page only when open',
    async (_, load) => {
      const { default: Page } = await load();
      localStorage.clear();
      const open = render(<Page />);
      expect([uk.publicFaqPlanA, en.publicFaqPlanA]).toContain(
        open.container.querySelector('#accordion-plan')?.textContent ?? ''
      );
      open.unmount();
      featureFlags.studio.protected = true;
      onTestFinished(() => {
        featureFlags.studio.protected = false;
      });
      const { container, unmount } = render(<Page />);
      const answer = () => container.querySelector('#accordion-plan')?.textContent ?? '';
      expect([uk.publicFaqPlanNoStudioA, en.publicFaqPlanNoStudioA]).toContain(answer());
      expect(answer()).not.toMatch(/Студі|Studio/u);
      act(() => unlockFeature('studio'));
      expect([uk.publicFaqPlanA, en.publicFaqPlanA]).toContain(answer());
      unmount();
      localStorage.clear();
    },
    60_000
  );

  it('shows the five tools behind tabs a keyboard can walk, and the parts of a space in a row', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    const { container } = render(<Home />);
    // Without an observer (as here) both sets of shows are fetched at once.
    const tabs = await screen.findAllByRole('tab', undefined, { timeout: 15_000 });
    expect(tabs).toHaveLength(5);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    act(() => tabs[0]!.focus());
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' });
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe(tabs[1]?.textContent));
    await vi.waitFor(() =>
      expect(container.querySelectorAll('#space article')).toHaveLength(
        homeSections(readGates()).length
      )
    );
  }, 30_000);

  it('sends a person who is signed in to their spaces, not to the sign-in', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const guest = render(<Pricing />);
    expect(guest.container.querySelector('header a[href="/login"]')).toBeTruthy();
    guest.unmount();

    auth.session = {};
    onTestFinished(() => {
      auth.session = null;
    });
    const { container } = render(<Pricing />);
    expect(container.querySelector('header a[href="/login"]')).toBeNull();
    expect(container.querySelector('header a[href="/team?all=1"]')).toBeTruthy();
  });

  it('links to its own parts, and every part is there', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    const { container } = render(<Home />);
    const parts = new Set(
      [...container.querySelectorAll('a[href^="/#"]')].map(link =>
        (link.getAttribute('href') ?? '').slice(2)
      )
    );
    expect(parts).toEqual(new Set(['tools', 'space']));
    for (const id of parts) expect(container.querySelector(`#${id}`)).toBeTruthy();
    // Prices, setup and the legal pages are other pages, one press away.
    for (const page of ['/pricing', '/install', '/privacy', '/terms', '/login'])
      expect(container.querySelector(`a[href="${page}"]`), page).toBeTruthy();
  });

  it('offers the start on the first screen and at the end, on a phone as a link to copy', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    const { container } = render(<Home />);
    for (const place of ['.hive-copy > .hive-cta', '.hive-end > .hive-cta']) {
      const offer = container.querySelector(place);
      expect(offer?.querySelector('a.hive-wide')?.getAttribute('href'), place).toBe('/login');
      expect(offer?.querySelector('.hive-narrow button'), place).not.toBeNull();
    }
  });

  it('names no price: those are the pricing page’s', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    const { container } = render(<Home />);
    // The landing drawn in the editor's show sells a watch: that price is the picture's.
    for (const drawn of container.querySelectorAll('.hs-landing')) drawn.remove();
    expect(container.textContent).not.toMatch(/\$\s?\d/u);
  });

  it('says how a plan is bought by whether paying is open', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    act(() => setBillingOpenForTests({ enabled: true, catalog: BILLING_CATALOG }));
    try {
      const { container } = render(<Home />);
      expect(container.querySelector('#accordion-getPaid')).not.toBeNull();
      expect(container.querySelector('#accordion-get')).toBeNull();
    } finally {
      act(() => setBillingOpenForTests(null));
    }
  });

  it('opens and closes an answer in place', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    const { container } = render(<Home />);
    const questions = [...container.querySelectorAll('.public-faq .ui-accordion-trigger')];
    expect(questions).toHaveLength(5);
    const panel = container.querySelector('#accordion-pay') as HTMLElement;
    expect(panel.hidden).toBe(true);
    fireEvent.click(questions[0] as Element);
    expect(panel.hidden).toBe(false);
    fireEvent.click(questions[0] as Element);
    expect(panel.hidden).toBe(true);
  });

  it('numbers the install steps as an ordered list', async () => {
    const { InstallStepsMac } = await import('../apps/web/src/components/InstallStepsMac');
    const { container } = render(<InstallStepsMac />);
    const list = container.querySelector('ol.install-steps');
    expect(list?.querySelectorAll('li')).toHaveLength(3);
  });

  it('renders three plans and only prices that tariff-plans.ts holds', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    expect(container.querySelectorAll('.public-plan')).toHaveLength(3);
    expect(screen.queryByText(/student|учень/iu)).toBeNull();
    // Tags become spaces: joined text nodes would read "$10." + "30 GB" as "$10.30".
    for (const [, amount] of container.innerHTML
      .replace(/<[^>]+>/gu, ' ')
      .matchAll(/\$(\d+(?:[.,]\d+)?)/gu))
      expect(allowedPrices.has(cents(Number(amount.replace(',', '.'))))).toBe(true);
  });

  it('marks Solo as recommended, and only Solo', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    const cards = [...container.querySelectorAll('.public-plan')];
    expect(cards.filter(card => card.querySelector('.ui-badge'))).toHaveLength(1);
    expect(cards[1]?.querySelector('.ui-badge')).toBeTruthy();
  });

  it('shows the yearly price as the monthly one times the months charged', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    const soloPrice = () =>
      container.querySelectorAll('.public-plan')[1]?.querySelector('.public-plan-price')
        ?.textContent ?? '';
    expect(soloPrice()).toContain(`$${TARIFF_PLANS.solo.priceMonthUsd}`);
    const year = container.querySelectorAll(
      '.public-billing [role="radio"], .public-billing button'
    )[1];
    fireEvent.click(year as Element);
    expect(soloPrice()).toContain(`$${TARIFF_PLANS.solo.priceMonthUsd * YEAR_MONTHS_CHARGED}`);
  });

  it('says what a day of cells buys, counted from the real prices and rounded down', async () => {
    // The copies in tariff-plans.ts are the price functions' own answers.
    expect(CELLS_EXAMPLE.insertsVideo).toBe(insertsJobPrice(60_000, 1));
    expect(CELLS_EXAMPLE.translationMinute).toBe(
      translationPrice(TRANSLATION_UNITS_PER_MINUTE, 'en')
    );
    expect(cellsExample(61)).toEqual({ videos: 30, minutes: 61 });

    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    const examples = [...container.querySelectorAll('.public-plan-example')].map(
      node => node.textContent ?? ''
    );
    const plans = publicTariffPlans();
    expect(examples).toHaveLength(plans.length);
    plans.forEach((plan, index) => {
      const { videos, minutes } = cellsExample(plan.cellsPerSeat);
      expect(examples[index]).toMatch(/^\(≈/u);
      expect(examples[index]).toContain(` ${videos} `);
      expect(examples[index]).toContain(` ${minutes} `);
    });
  });

  it('gives every plan card the same blocks, so the grid can line them up', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    const cards = [...container.querySelectorAll('.public-plan')];
    // Name, who it is for, price, the list, the team counter (or its empty place), note, action:
    // seven blocks, nine grid rows with the list's three.
    expect(cards.map(card => card.children.length)).toEqual([7, 7, 7]);
    // Storage, cells, people — three rows in each, in that order.
    expect(cards.map(card => card.querySelectorAll('.public-plan-list > li').length)).toEqual([
      3, 3, 3
    ]);
  });

  it('sells a seat on the Team plan only: Solo is one person', async () => {
    expect(TARIFF_PLANS.solo.extraSeatUsd).toBe(0);
    expect(TARIFF_PLANS.solo.seatsIncluded).toBe(1);
    expect(TARIFF_PLANS.lead.extraSeatUsd).toBeGreaterThan(0);
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    const notes = [...container.querySelectorAll('.public-plan > .public-plan-note')].map(
      node => node.textContent ?? ''
    );
    expect(notes[0]).toBe('');
    expect([uk.publicPlanAddonsHint, en.publicPlanAddonsHint]).toContain(notes[1]);
    expect([uk.publicPlanAddonsHintSeats, en.publicPlanAddonsHintSeats]).toContain(notes[2]);
    expect(uk.publicPlanAddonsHint).not.toMatch(/місц/u);
    expect(en.publicPlanAddonsHint).not.toMatch(/seat/iu);
  });

  it('keeps a guest’s friend code and shows what it gives on every card', async () => {
    localStorage.clear();
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    const field = container.querySelector('#public-code-input') as HTMLInputElement;
    const form = container.querySelector('form.public-code') as HTMLFormElement;
    const badges = () => container.querySelectorAll('.public-plan-list .ui-badge').length;
    expect(field).toBeTruthy();
    expect(badges()).toBe(0);

    // Not a code's shape: said at once, nothing kept.
    fireEvent.change(field, { target: { value: 'a b' } });
    fireEvent.submit(form);
    expect(container.querySelector('.public-code [role="alert"]')).toBeTruthy();
    expect(localStorage.getItem('soty.acquisition.code')).toBeNull();

    // A friend's code: kept for after sign-in, and the cells row of each plan says ×2.
    fireEvent.change(field, { target: { value: 'k7m2pq9x' } });
    fireEvent.submit(form);
    expect(container.querySelector('.public-code-note.is-applied')?.textContent).toContain(
      'K7M2PQ9X'
    );
    expect(localStorage.getItem('soty.acquisition.code')).toBe('K7M2PQ9X');
    expect(badges()).toBe(3);
    localStorage.clear();
  });

  it('keeps the referral program out of the pricing page while it is switched off', async () => {
    referral.on = false;
    localStorage.clear();
    localStorage.setItem('soty.acquisition.ref', 'K7M2PQ9X');
    try {
      const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
      const { container } = render(<Pricing />);
      expect(container.querySelector('.public-referral-banner')).toBeNull();
      const field = container.querySelector('#public-code-input') as HTMLInputElement;
      // A friend's link is still remembered for source tracking, but fills nothing.
      expect(field.value).toBe('');
      expect(container.querySelector('.public-code-note')).toBeNull();
      expect(container.querySelector('label.public-code-label')?.textContent).not.toMatch(
        /друг|friend/iu
      );
      fireEvent.change(field, { target: { value: 'k7m2pq9x' } });
      fireEvent.submit(container.querySelector('form.public-code') as HTMLFormElement);
      expect(container.querySelectorAll('.public-plan-list .ui-badge')).toHaveLength(0);
      expect(container.textContent).not.toMatch(/приведи|друга|bring a friend|friend/iu);
    } finally {
      referral.on = true;
      localStorage.clear();
    }
  });

  it('offers «Bring a friend» under the code field and opens the rules in a window', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    const banner = container.querySelector('.public-code-stack .public-referral-banner');
    expect(banner?.textContent).toContain('15%');
    fireEvent.click(banner as HTMLElement);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelectorAll('.referral-rules li')).toHaveLength(6);
    expect(dialog.textContent).toContain('$20');
    // A guest is sent to sign in, and comes back to the program.
    const cta = dialog.querySelector('a[href^="/login"]') as HTMLAnchorElement;
    expect(decodeURIComponent(cta.getAttribute('href') ?? '')).toContain('/referral');
  });

  it('says nothing of a friend while paying is open and the programme is not', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    referral.on = false;
    act(() => setBillingOpenForTests({ enabled: true, catalog: BILLING_CATALOG, referral: false }));
    try {
      const { container } = render(<Pricing />);
      expect(container.querySelector('.public-code-stack')).not.toBeNull();
      expect(container.querySelector('.public-referral-banner')).toBeNull();
    } finally {
      referral.on = true;
      act(() => setBillingOpenForTests(null));
    }
  });

  it('lists the add-on packs from the module', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    expect(container.querySelectorAll('.public-addon-group')).toHaveLength(3);
    expect(container.querySelectorAll('.public-addon-group li')).toHaveLength(
      TARIFF_ADDONS.storage.length + TARIFF_ADDONS.cells.length + 1
    );
  });
});
