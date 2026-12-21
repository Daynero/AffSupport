// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TARIFF_PLANS } from '../apps/web/src/lib/tariff-plans';

vi.mock('../apps/web/src/auth/AuthContext', () => ({ useAuth: () => ({ session: null }) }));
vi.mock('../apps/web/src/components/ThemeToggle', () => ({ ThemeToggle: () => null }));
vi.mock('../apps/web/src/components/LanguageSwitch', () => ({ LanguageSwitch: () => null }));

const allowedPrices = new Set(
  Object.values(TARIFF_PLANS).flatMap(plan => [plan.priceMonthUsd, plan.extraSeatUsd])
);

describe('the open pages', () => {
  it('renders the home page with its heading and no plan the public may not see', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    render(<Home />);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.queryByText(/student|учень/iu)).toBeNull();
  });

  it('renders three plans and only prices that tariff-plans.ts holds', async () => {
    const { default: Pricing } = await import('../apps/web/src/public/PricingPage');
    const { container } = render(<Pricing />);
    expect(container.querySelectorAll('.public-plan')).toHaveLength(3);
    expect(screen.queryByText(/student|учень/iu)).toBeNull();
    for (const [, amount] of (container.textContent ?? '').matchAll(/\$(\d+)/gu))
      expect(allowedPrices.has(Number(amount))).toBe(true);
  });
});
