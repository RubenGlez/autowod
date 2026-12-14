import { Page } from 'puppeteer-core';

// What a page is showing, for the run log: address, title, visible text and
// control names only — never the page's HTML. This repo, and so its run logs,
// are public, so the account email is masked wherever it shows up.
export async function describePage(
  page: Page,
  email: string,
  extraSelectors: Record<string, string> = {}
): Promise<string> {
  const info = await page
    .evaluate((extra: Record<string, string>) => {
      const root = document.querySelector('form') ?? document.body;
      const text = (root?.innerText ?? '').replace(/\s+/g, ' ').trim();
      const controls = Array.from(
        root?.querySelectorAll('a, button, label, input[type=submit]') ?? []
      )
        .filter(el => !!(el as HTMLElement).offsetParent)
        .slice(0, 15)
        .map(el => {
          const label = (
            (el as HTMLElement).innerText ||
            (el as HTMLInputElement).value ||
            ''
          ).trim();
          const id = el.id ? `#${el.id}` : '';
          const cls = el.className
            ? `.${String(el.className).trim().split(/\s+/).join('.')}`
            : '';
          return `${el.tagName.toLowerCase()}${id}${cls} "${label.slice(0, 40)}"`;
        });
      const present: Record<string, boolean> = {};
      for (const [name, selector] of Object.entries(extra)) {
        present[name] = !!document.querySelector(selector);
      }
      return {
        title: document.title,
        present,
        text: text.slice(0, 400),
        controls,
      };
    }, extraSelectors)
    .catch(() => null);
  if (!info) return 'page could not be inspected';

  const mask = (v: string) => (email ? v.split(email).join('<email>') : v);
  const url = new URL(page.url());
  return [
    `at: ${url.host}${url.pathname}`,
    `title: "${info.title}"`,
    ...Object.entries(info.present).map(
      ([name, found]) => `${name}: ${found ? 'present' : 'absent'}`
    ),
    `text: ${mask(info.text)}`,
    `controls: ${info.controls.map(mask).join(' | ') || 'none'}`,
  ].join('\n   ');
}
