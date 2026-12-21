import type { Page } from 'playwright-core';

export interface DescribeOptions {
  // Named selectors reported as present/absent.
  extraSelectors?: Record<string, string>;
  // Log the page's visible text. Off for pages that show people's names
  // (the reservations page lists who is booked into each class).
  includeText?: boolean;
  // Which controls to list. Links can carry names too (profile, athletes).
  controlSelector?: string;
}

const ANY_EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;

// Hides the account email and any other email address in a log line.
export function maskEmails(value: string, email: string): string {
  const own = email ? value.split(email).join('<email>') : value;
  return own.replace(ANY_EMAIL, '<email>');
}

// What a page is showing, for the run log: address, title, visible text and
// control names only — never the page's HTML. This repo, and so its run logs,
// are public, so email addresses are masked and pages that list people's
// names leave their text out.
export async function describePage(
  page: Page,
  email: string,
  {
    extraSelectors = {},
    includeText = true,
    controlSelector = 'a, button, label, input[type=submit]',
  }: DescribeOptions = {}
): Promise<string> {
  const info = await page
    .evaluate(
      ({
        extra,
        withText,
        controlSel,
      }: {
        extra: Record<string, string>;
        withText: boolean;
        controlSel: string;
      }) => {
        const root = document.querySelector('form') ?? document.body;
        const text = withText
          ? (root?.innerText ?? '').replace(/\s+/g, ' ').trim()
          : '';
        const controls = Array.from(root?.querySelectorAll(controlSel) ?? [])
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
      },
      {
        extra: extraSelectors,
        withText: includeText,
        controlSel: controlSelector,
      }
    )
    .catch(() => null);
  if (!info) return 'page could not be inspected';

  const mask = (v: string) => maskEmails(v, email);
  const url = new URL(page.url());
  return [
    `at: ${url.host}${url.pathname}`,
    `title: "${info.title}"`,
    ...Object.entries(info.present).map(
      ([name, found]) => `${name}: ${found ? 'present' : 'absent'}`
    ),
    ...(includeText ? [`text: ${mask(info.text)}`] : []),
    `controls: ${info.controls.map(mask).join(' | ') || 'none'}`,
  ].join('\n   ');
}
