import { HIVE_CAPS, type HiveLang } from './hive/caps';
import { publicTariffPlans } from './lib/tariff-plans';
import { en } from './locales/en';
import { uk } from './locales/uk';
import { dataDeletion, privacy, terms, type LegalSection } from './pages/legal-content';

/**
 * The public pages as HTML a crawler can read without running the app.
 *
 * The sign-in provider's verification checks that the homepage links to the
 * Privacy Policy and that the policy is available as HTML. The app renders both only
 * after its script runs, so the build also writes `privacy.html` and
 * `terms.html` and `data-deletion.html` (Cloudflare Pages serves them at `/privacy`, `/terms`
 * and `/data-deletion`) and
 * gives every copy a `<noscript>` body. A browser with scripts never shows it;
 * the app mounts into `#root` exactly as before.
 */

export type StaticPublicPage = { fileName: string; html: string };

const SUPPORT_EMAIL_PATTERN = /[\w.+-]+@[\w-]+\.[\w.]+/u;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const PUBLIC_LINKS =
  '<nav aria-label="Pages"><a href="/pricing">Pricing</a> · <a href="/install">Install</a></nav>';

const LEGAL_LINKS =
  '<nav aria-label="Legal"><a href="/">Soty</a> · <a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Use</a></nav>';

function legalBody(title: string, sections: readonly LegalSection[], supportEmail: string): string {
  const content = sections
    .map(section => {
      const id = section.id ? ` id="${escapeHtml(section.id)}"` : '';
      const paragraphs = section.paragraphs.map(text => `<p>${escapeHtml(text)}</p>`).join('');
      return `<section${id}><h2>${escapeHtml(section.heading)}</h2>${paragraphs}</section>`;
    })
    .join('');
  return `<noscript><main><h1>${escapeHtml(title)} — Soty</h1>${content}<p>Contact: <a href="mailto:${escapeHtml(supportEmail)}">${escapeHtml(supportEmail)}</a></p>${LEGAL_LINKS}</main></noscript>`;
}

/** What a page is called in its tab and in the card of a shared link. */
type Head = { title: string; description: string };

function withBody(indexHtml: string, noscript: string, head?: Head): string {
  const root = '<div id="root"></div>';
  if (!indexHtml.includes(root))
    throw new Error('static-public-pages: #root not found in index.html');
  let html = indexHtml.replace(root, `${root}\n    ${noscript}`);
  if (!head) return html;
  html = html.replace(/<title>[^<]*<\/title>/u, `<title>${escapeHtml(head.title)}</title>`);
  // The home page's promise is not this page's: a link to it is shared under its own words.
  for (const part of ['title', 'description'] as const) {
    const tag = new RegExp(
      `(<meta (?:name|property)="(?:og:|twitter:)?${part}" content=")[^"]*`,
      'gu'
    );
    html = html.replace(tag, (_, start: string) => start + escapeHtml(head[part]));
  }
  return html;
}

export function staticPublicPages(indexHtml: string, supportEmail: string): StaticPublicPage[] {
  if (!SUPPORT_EMAIL_PATTERN.test(supportEmail)) {
    throw new Error('static-public-pages: the support email is not configured');
  }
  // Without scripts: the title and description the dictionaries give the page. They are shorter
  // words than its first screen shows, which live with the page's own code.
  const firstScreen = (words: Record<'publicHomeTitle' | 'publicHomeDescription', string>) =>
    `${escapeHtml(words.publicHomeTitle)} ${escapeHtml(words.publicHomeDescription)}`;
  // What the wall of the home page shows, less what waits behind a switch.
  const features = (language: HiveLang) =>
    HIVE_CAPS.filter(cap => !cap.gate)
      .map(cap => `<li>${escapeHtml(cap[language])}</li>`)
      .join('');
  const homepage = `<noscript><main><h1>Soty</h1><p>${firstScreen(en)} A plan is only for the space: storage, tasks and members.</p><ul>${features('en')}</ul><div lang="uk"><p>${firstScreen(uk)} Тариф потрібен лише для простору: сховища, завдань, учасників.</p><ul>${features('uk')}</ul></div>${PUBLIC_LINKS}${LEGAL_LINKS}</main></noscript>`;
  const plans = publicTariffPlans()
    .map(plan => {
      const each =
        plan.seatsIncluded > 1
          ? ` for ${plan.seatsIncluded}, then $${plan.extraSeatUsd} per extra person`
          : '';
      return `<li>${plan.code}: $${plan.priceMonthUsd} per month${each}; ${plan.storageGbPerSeat} GB of storage and ${plan.cellsPerSeat} credits per ${plan.cellsPeriod} per person</li>`;
    })
    .join('');
  const pricing = `<noscript><main><h1>Soty pricing</h1><p>Tools on your computer are available right after you sign in. A plan is for the space: storage, team, Studio and AI actions.</p><p lang="uk">Інструменти на комп’ютері доступні одразу після входу. Тариф потрібен для простору: сховища, команди, Студії та дій зі штучним інтелектом.</p><ul>${plans}</ul>${PUBLIC_LINKS}${LEGAL_LINKS}</main></noscript>`;
  const install = `<noscript><main><h1>Installing the Soty app</h1><p>The app processes video on your own computer. You install it once. Soty runs on Mac and on 64-bit Windows 10 and 11.</p><p lang="uk">Застосунок обробляє відео на вашому комп’ютері. Встановити потрібно один раз. Soty працює на Mac і на 64-бітній Windows 10 і 11.</p>${PUBLIC_LINKS}${LEGAL_LINKS}</main></noscript>`;
  return [
    { fileName: 'index.html', html: withBody(indexHtml, homepage) },
    {
      fileName: 'privacy.html',
      html: withBody(indexHtml, legalBody('Privacy Policy', privacy.en, supportEmail), {
        title: 'Privacy Policy — Soty',
        description: 'What data Soty uses and how it is kept.'
      })
    },
    {
      fileName: 'terms.html',
      html: withBody(indexHtml, legalBody('Terms of Use', terms.en, supportEmail), {
        title: 'Terms of Use — Soty',
        description: 'The rules of using Soty.'
      })
    },
    {
      fileName: 'data-deletion.html',
      html: withBody(indexHtml, legalBody('Delete your data', dataDeletion.en, supportEmail), {
        title: 'Delete your data — Soty',
        description: 'How to delete the data Soty keeps about you.'
      })
    },
    {
      fileName: 'pricing.html',
      html: withBody(indexHtml, pricing, {
        title: 'Pricing — Soty',
        description: 'Plans for a Soty space: storage, team, Studio and AI actions.'
      })
    },
    {
      fileName: 'install.html',
      html: withBody(indexHtml, install, {
        title: 'Install — Soty',
        description: 'The Soty app for Mac and Windows: it processes video on your own computer.'
      })
    }
  ];
}
