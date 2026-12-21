// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TARIFF_ADDONS, TARIFF_PLANS, YEAR_MONTHS_CHARGED } from '../apps/web/src/lib/tariff-plans';

vi.mock('../apps/web/src/auth/AuthContext', () => ({ useAuth: () => ({ session: null }) }));
vi.mock('../apps/web/src/components/ThemeToggle', () => ({ ThemeToggle: () => null }));
vi.mock('../apps/web/src/components/LanguageSwitch', () => ({ LanguageSwitch: () => null }));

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
    // The first import in the file loads the whole public page graph cold.
  }, 20_000);

  it('says «beta» beside the Studio for as long as the Studio opens behind its gate', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    const { isProtected } = await import('../apps/web/src/lib/feature-flags');
    const { container } = render(<Home />);
    const cards = [...container.querySelectorAll('.public-card h3')];
    const marked = cards.filter(card => /бета|beta/iu.test(card.textContent ?? ''));
    // One switch for both: the day the gate is lifted, the mark leaves the page by itself.
    expect(marked.length).toBe(isProtected('studio') ? 1 : 0);
  });

  it('marks a picture that failed to load as missing, so its frame can be hidden', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    const { container } = render(<Home />);
    const shots = container.querySelectorAll('figure.public-shot');
    expect(shots.length).toBeGreaterThan(0);
    for (const shot of shots) {
      expect(shot.classList.contains('is-missing')).toBe(false);
      fireEvent.error(shot.querySelector('img') as HTMLImageElement);
      expect(shot.classList.contains('is-missing')).toBe(true);
    }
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

  it('lists the add-on packs from the module', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    expect(container.querySelectorAll('.public-addon-group')).toHaveLength(3);
    expect(container.querySelectorAll('.public-addon-group li')).toHaveLength(
      TARIFF_ADDONS.storage.length + TARIFF_ADDONS.cells.length + 1
    );
  });
});
