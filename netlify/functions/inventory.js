// ─────────────────────────────────────────────────────────────────────────────
// LJ Whiskey Family – Inventory Availability Check
//
// Loads form.jotform.com/202676614786163 in a headless Chromium browser,
// waits for every inventory widget iframe to render, then inspects each
// widget's DOM.  If the price element has CSS text-decoration:line-through
// the bottle is "sold-out"; otherwise it is "available".
//
// This matches exactly what a user sees:
//   Available  → price shown normally      ($119.99)
//   Sold out   → price shown crossed out   ($74.99 with strikethrough)
// ─────────────────────────────────────────────────────────────────────────────

const chromium  = require('@sparticuz/chromium');
const puppeteer = require('puppeteer-core');

const FORM_URL = 'https://form.jotform.com/202676614786163';

const CORS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

exports.handler = async event => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: CORS, body: '' };
  }

  let browser;
  try {
    browser = await puppeteer.launch({
      args: [
        ...chromium.args,
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
      defaultViewport: { width: 1280, height: 900 },
      executablePath: await chromium.executablePath(),
      headless: chromium.headless,
    });

    const page = await browser.newPage();

    // Block images / fonts / media to load faster
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (['image', 'font', 'media'].includes(req.resourceType())) {
        req.abort();
      } else {
        req.continue();
      }
    });

    // Load the form; networkidle2 waits until API calls from widgets settle
    await page.goto(FORM_URL, { waitUntil: 'networkidle2', timeout: 24000 });

    // Scroll through the page to trigger any lazy-loaded widget iframes
    await page.evaluate(() =>
      new Promise(resolve => {
        let y = 0;
        const id = setInterval(() => {
          window.scrollBy(0, 500);
          y += 500;
          if (y >= document.body.scrollHeight) { clearInterval(id); resolve(); }
        }, 120);
      })
    );

    // Let remaining widgets finish their API calls after scrolling
    await new Promise(r => setTimeout(r, 3000));

    // ── Read each inventory widget iframe ────────────────────────────────────
    const inventory = {};

    for (const frame of page.frames()) {
      const url = frame.url();

      // Both /inventory/ and /inventoryV2/ widget paths
      const qm = url.match(/\/inventory(?:V2)?\/.*[?&]qid=(\d+)/i);
      if (!qm) continue;

      const qid = parseInt(qm[1]);

      try {
        const status = await frame.evaluate(() => {
          const list = document.getElementById('gr_list');

          // Widget hasn't populated yet
          if (!list || !list.children.length) return 'unknown';

          // Walk every element inside the widget for a struck-through price
          for (const el of list.querySelectorAll('*')) {
            const cs = window.getComputedStyle(el);
            const td = cs.textDecorationLine || cs.textDecoration || '';
            if (
              td.includes('line-through') ||
              el.style.textDecoration === 'line-through' ||
              el.tagName === 'S' ||
              el.tagName === 'DEL'
            ) {
              return 'sold-out';
            }
          }

          return 'available';
        });

        inventory[qid] = status;
      } catch (_) {
        inventory[qid] = 'unknown';
      }
    }

    return {
      statusCode: 200,
      headers: CORS,
      body: JSON.stringify({
        status:    'ok',
        inventory,            // { "204": "available", "203": "sold-out", ... }
        checkedAt: new Date().toISOString(),
      }),
    };

  } catch (err) {
    return {
      statusCode: 500,
      headers: CORS,
      body: JSON.stringify({ status: 'error', message: err.message }),
    };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
};
