// biome-ignore-all lint/complexity/useOptionalChain: plain ES2017, so the tag also runs in older browsers
/*! AdChanger site tag: https://adchanger.net/measure
 * Tells AdChanger what happened after someone clicked an AdChanger bar (the link carries ?mac=<click id>).
 * Sends only: the click id, the event's kind and time, for a few steps a number of seconds or how far down the
 * page was scrolled, and for a sale its order id, value and currency. adchanger('conversion') on a thank-you page
 * reports a sign-up or other goal (no value).
 * Stores nothing on the device unless the site grants consent; then one first-party cookie, _adchanger_mac,
 * holding the click id for 7 days. No localStorage, no fingerprinting, no third-party cookies. Never throws. */
((root) => {
  const ENDPOINT = "https://adidmymsbpzrumtytsmg.supabase.co/functions/v1/measure/event";
  // data-endpoint is for testing against a practice server on the same machine: only http(s)://localhost or
  // http(s)://127.0.0.1 (any port, a path, no user, query or fragment) is accepted; anything else is ignored and the
  // tag sends to ENDPOINT, so a snippet can never point visit data at another site (RUN-15, N-16).
  const LOCAL_ENDPOINT = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?(\/[^\s?#\\@]*)?$/;
  const COOKIE = "_adchanger_mac";
  const WEEK = 604800; // seconds: the 7-day attribution window
  const CLICK = /^[a-z0-9]{12,32}$/;
  const KEY = /^pk_[0-9a-f]{24}$/;
  const CURRENCIES = ["GBP", "USD", "EUR"];
  const BATCH = 10;
  const ENGAGED_MS = 30000;
  // seconds: our server counts at most 30 minutes, but needs the whole time to tell when the visit began
  const LEFT_CAP = 86400;

  /** The data-endpoint attribute → that address when it is on this machine (localhost / 127.0.0.1), else null. */
  const endpointFrom = (value) =>
    typeof value === "string" && value.length <= 200 && LOCAL_ENDPOINT.test(value) ? value : null;

  /** Is this link to another page of the same site (same origin, different path or query)? */
  const isSecondPage = (link, here) => {
    if (!link || !here || !link.href) return false;
    if (link.origin !== here.origin) return false;
    return link.pathname !== here.pathname || link.search !== here.search;
  };

  /** "?mac=abc…" → the click id, or null when it is missing or not a click id. */
  const clickFrom = (search) => {
    try {
      const id = new URLSearchParams(search || "").get("mac");
      return id && CLICK.test(id) ? id : null;
    } catch (_) {
      return null;
    }
  };

  /** document.cookie → the stored click id, or null. */
  const cookieClick = (cookies) => {
    for (const part of String(cookies || "").split(";")) {
      const pair = part.trim().split("=");
      if (pair[0] === COOKIE) return CLICK.test(pair[1] || "") ? pair[1] : null;
    }
    return null;
  };

  /** The cookie to write: the click id for 7 days, or (id null) the cookie that deletes it. */
  const cookieString = (id, secure) =>
    `${COOKIE}=${id || ""}; Max-Age=${id ? WEEK : 0}; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;

  /** 49.99 → 4999. Anything that is not a sum of money (negative, NaN, huge) → null. */
  const toMinor = (value) => {
    const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
    const minor = Math.round(n * 100);
    return Number.isSafeInteger(minor) ? minor : null;
  };

  /** "gbp" → "GBP"; anything but GBP, USD or EUR → null. */
  const currencyOf = (code) => {
    const c = typeof code === "string" ? code.trim().toUpperCase() : "";
    return CURRENCIES.indexOf(c) >= 0 ? c : null;
  };

  /** adchanger('purchase', {order_id, value, currency}) → the event; value only with a known currency. */
  const purchaseEvent = (details, at) => {
    const d = details && typeof details === "object" ? details : {};
    const event = { kind: "purchase", at };
    const order = typeof d.order_id === "number" ? String(d.order_id) : d.order_id;
    if (typeof order === "string" && order.trim() && order.trim().length <= 128) {
      event.order_id = order.trim();
    }
    const minor = toMinor(d.value);
    const currency = currencyOf(d.currency);
    if (minor !== null && currency) {
      event.value_minor = minor;
      event.currency = currency;
    }
    return event;
  };

  /** Scrolled from the top (0) to the bottom (1) of the page. */
  const scrollFraction = (top, viewport, height) => {
    const range = height - viewport;
    if (!(range > 0)) return 1;
    return Math.min(1, Math.max(0, Math.round((top / range) * 100) / 100));
  };

  /** The request bodies for these events: at most 10 events each. */
  const bodies = (key, mac, events) => {
    const out = [];
    for (let i = 0; i < events.length; i += BATCH) {
      out.push(JSON.stringify({ key, mac, events: events.slice(i, i + BATCH) }));
    }
    return out;
  };

  /**
   * The tag's state for one page view. `env` gives it the world: key, search, cookies, secure, consent,
   * now() (ms), send(body), setCookie(string).
   * Edge calls stay few: 'landed' and a sale go out at once, everything else waits for flush() (the page being hidden).
   */
  const createTracker = (env) => {
    const fromUrl = clickFrom(env.search);
    const mac = fromUrl || cookieClick(env.cookies);
    let consent = env.consent === true;
    let queue = [];
    const done = {};
    // Orders already sent from this page: a thank-you page that calls purchase twice sends the order once.
    const sold = {};
    const at = () => new Date(env.now()).toISOString();

    const flush = () => {
      if (!mac || !queue.length) return;
      const events = queue;
      queue = [];
      for (const body of bodies(env.key, mac, events)) env.send(body);
    };
    // Nothing is sent, now or later, without a click id.
    const push = (event) => {
      if (!mac) return;
      queue.push(event);
      if (queue.length >= BATCH) flush();
    };
    const once = (kind, extra) => {
      if (done[kind]) return;
      done[kind] = true;
      const event = { kind, at: at() };
      for (const name in extra) event[name] = extra[name];
      push(event);
    };
    const whole = (seconds, cap) => Math.min(cap, Math.max(0, Math.round(seconds)));
    // Only a click that arrived in this page's address is stored, so the 7 days run from the click.
    const remember = () => {
      if (consent && fromUrl) env.setCookie(cookieString(fromUrl, env.secure));
    };

    const command = (name, arg) => {
      if (name === "consent") {
        consent = arg === true;
        if (consent) remember();
        else env.setCookie(cookieString(null, env.secure));
      } else if (name === "add_to_cart") push({ kind: "added_to_cart", at: at() });
      else if (name === "conversion") {
        // A sign-up, trial or other goal on the thank-you page: once a page, sent at once like a sale.
        once("conversion");
        flush();
      } else if (name === "purchase") {
        const sale = purchaseEvent(arg, at());
        if (sale.order_id && sold[sale.order_id]) return;
        if (sale.order_id) sold[sale.order_id] = true;
        push(sale);
        flush(); // a sale is not left waiting for the page to be hidden
      }
    };

    remember();
    if (fromUrl) {
      once("landed");
      flush();
    } else if (mac) once("second_page"); // another page, known only through the stored cookie
    return {
      mac,
      command,
      flush,
      engaged: (seconds) => once("engaged_30s", { seconds: Math.round(seconds) }),
      // Only the page the click arrived on reports how long it was on screen, once.
      left: (seconds) => {
        if (fromUrl) once("left", { seconds: whole(seconds, LEFT_CAP) });
      },
      secondPage: () => {
        if (fromUrl) once("second_page");
      },
      interacted: (seconds) => once("interacted", { seconds: whole(seconds, 86400) }),
      scrolled: (fraction) => {
        if (fraction >= 0.5) once("looked_around", { scroll: fraction });
      },
    };
  };

  const api = {
    ENDPOINT,
    COOKIE,
    endpointFrom,
    clickFrom,
    cookieClick,
    cookieString,
    toMinor,
    currencyOf,
    purchaseEvent,
    scrollFraction,
    isSecondPage,
    bodies,
    createTracker,
  };

  // Outside a browser (the site's tests), hand over the helpers instead of running.
  if (!root || !root.document) {
    if (typeof module === "object" && module) module.exports = api;
    return;
  }

  try {
    const doc = root.document;
    const existing = root.adchanger;
    if (existing && existing.loaded) return;
    const script =
      doc.currentScript || doc.querySelector('script[src*="adchanger.net/tag.js"]') || null;
    const key = script && script.getAttribute("data-key");
    if (!key || !KEY.test(key)) return;
    const endpoint = endpointFrom(script.getAttribute("data-endpoint")) || ENDPOINT;

    const send = (body) => {
      try {
        const nav = root.navigator;
        if (nav && nav.sendBeacon && nav.sendBeacon(endpoint, body)) return;
        root
          .fetch(endpoint, {
            method: "POST",
            body,
            keepalive: true,
            mode: "no-cors",
            credentials: "omit",
            headers: { "content-type": "text/plain" },
          })
          .catch(() => {});
      } catch (_) {}
    };
    const tracker = createTracker({
      key,
      search: root.location.search,
      cookies: doc.cookie,
      secure: root.location.protocol === "https:",
      consent: script.getAttribute("data-consent") === "granted",
      now: () => Date.now(),
      send,
      setCookie: (value) => {
        doc.cookie = value;
      },
    });

    const adchanger = (name, arg) => {
      try {
        tracker.command(name, arg);
      } catch (_) {}
    };
    adchanger.loaded = true;
    // Calls made before the tag loaded (the snippet's stub queued them in adchanger.q), in order.
    const queued = (existing && existing.q) || [];
    for (let i = 0; i < queued.length; i++)
      adchanger(queued[i] && queued[i][0], queued[i] && queued[i][1]);
    root.adchanger = adchanger;
    if (!tracker.mac) return;

    // The time the page is visible (paused while hidden). The clock keeps running after 30 seconds, which only
    // sends engaged_30s once (re-audit W1, R3: it used to stop there, so "left" never went above 30).
    let shown = 0;
    let since = null;
    let wait = null;
    const onScreen = () => shown + (since === null ? 0 : Date.now() - since);
    const pause = () => {
      shown = onScreen();
      since = null;
      if (wait !== null) root.clearTimeout(wait);
      wait = null;
    };
    const resume = () => {
      if (since !== null) return;
      since = Date.now();
      if (shown < ENGAGED_MS)
        wait = root.setTimeout(() => {
          wait = null;
          tracker.engaged(onScreen() / 1000);
        }, ENGAGED_MS - shown);
    };
    const visible = () => doc.visibilityState !== "hidden";
    // Leaving (the page hidden or closed): report the seconds on screen once, then send everything held in one go.
    const leave = () => {
      pause();
      tracker.left(shown / 1000);
      tracker.flush();
    };
    doc.addEventListener("visibilitychange", () => {
      if (visible()) resume();
      else leave();
    });
    root.addEventListener("pagehide", leave);
    if (visible()) resume();

    // First click, key, touch or field focus: one 'interacted', with the seconds since the page opened.
    const opened = Date.now();
    let touched = false;
    const touch = (event) => {
      // A field focused by the page itself (autofocus) at load is not the visitor.
      if (touched || (event && event.type === "focusin" && Date.now() - opened < 500)) return;
      touched = true;
      tracker.interacted((Date.now() - opened) / 1000);
    };
    for (const type of ["click", "keydown", "touchstart", "focusin"]) {
      doc.addEventListener(type, touch, { capture: true, passive: true });
    }
    // Going on to another page of the site: a click on a link to it, or a single-page app changing the address.
    doc.addEventListener(
      "click",
      (event) => {
        try {
          const link = event.target && event.target.closest && event.target.closest("a[href]");
          if (isSecondPage(link, root.location)) tracker.secondPage();
        } catch (_) {}
      },
      { capture: true, passive: true },
    );
    // Only a change of page path counts: filters, modals and tracking code often push a state with the same path.
    const history = root.history;
    if (history && typeof history.pushState === "function") {
      const push = history.pushState;
      history.pushState = function (...args) {
        const before = root.location.pathname;
        const result = push.apply(this, args);
        try {
          if (root.location.pathname !== before && Date.now() - opened > 500) tracker.secondPage();
        } catch (_) {}
        return result;
      };
    }

    let ticking = false;
    root.addEventListener(
      "scroll",
      () => {
        if (ticking) return;
        ticking = true;
        root.setTimeout(() => {
          ticking = false;
          const page = doc.documentElement;
          tracker.scrolled(scrollFraction(root.scrollY, root.innerHeight, page.scrollHeight));
        }, 250);
      },
      { passive: true },
    );
  } catch (_) {}
})(typeof window === "undefined" ? undefined : window);
