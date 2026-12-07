import type { Page } from "@playwright/test";

const CHANNEL = "internal-system:access-loss:v1";
export const ACCESS_LOSS_HINT_KEY = "e2e:case-access-loss:hint-received";
const SUMMARY_GETS_KEY = "e2e:case-access-loss:summary-gets";
const BEGIN_OBSERVATION_EVENT = "e2e:case-access-loss:begin";

type ObservationOptions = {
  caseId?: string;
  beginOnHint?: boolean;
  hideFromApp?: boolean;
  includeQuery?: boolean;
};

/** 概要 GET は、観測を始めてから最初の文書が置き換わるまでだけ数える。 */
export async function installCaseAccessLossObservation(
  page: Page,
  {
    caseId,
    beginOnHint = true,
    hideFromApp = false,
    includeQuery = false,
  }: ObservationOptions = {},
) {
  await page.addInitScript(
    ({
      channel,
      hintKey,
      summaryGetsKey,
      summaryPath,
      beginEvent,
      beginOnHint,
      hideFromApp,
      includeQuery,
    }) => {
      if (window !== window.top) return;

      let observing = false;
      if (beginOnHint) {
        const watcher = new BroadcastChannel(channel);
        watcher.addEventListener("message", () => {
          observing = true;
          sessionStorage.setItem(hintKey, "true");
        });
      } else {
        window.addEventListener(
          beginEvent,
          () => {
            observing = true;
          },
          { once: true },
        );
      }

      if (hideFromApp)
        Object.defineProperty(window, "BroadcastChannel", {
          configurable: true,
          writable: true,
          value: undefined,
        });

      // 読み込み直した文書の初回取得が、旧文書の件数に混ざらないようにする。
      if (
        summaryPath === null ||
        sessionStorage.getItem(summaryGetsKey) !== null
      )
        return;
      let summaryGets = 0;
      sessionStorage.setItem(summaryGetsKey, String(summaryGets));

      function isSummaryGet(method: string, url: string | URL): boolean {
        const address = new URL(url, document.baseURI);
        return (
          method.toUpperCase() === "GET" &&
          address.origin === location.origin &&
          address.pathname === summaryPath &&
          (includeQuery || address.search === "")
        );
      }

      function countObservedGet() {
        if (observing)
          sessionStorage.setItem(summaryGetsKey, String(++summaryGets));
      }

      const summaryRequests = new WeakSet<XMLHttpRequest>();
      XMLHttpRequest.prototype.open = new Proxy(XMLHttpRequest.prototype.open, {
        apply(
          open,
          xhr: XMLHttpRequest,
          args: [string, string | URL, ...unknown[]],
        ) {
          Reflect.apply(open, xhr, args);
          if (isSummaryGet(args[0], args[1])) summaryRequests.add(xhr);
          else summaryRequests.delete(xhr);
        },
      });
      XMLHttpRequest.prototype.send = new Proxy(XMLHttpRequest.prototype.send, {
        apply(send, xhr: XMLHttpRequest, args: unknown[]) {
          Reflect.apply(send, xhr, args);
          if (summaryRequests.has(xhr)) countObservedGet();
        },
      });

      const fetchFromPage = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const result = fetchFromPage(input, init);
        const request = input instanceof Request ? input : null;
        if (
          isSummaryGet(
            init?.method ?? request?.method ?? "GET",
            request?.url ?? String(input),
          )
        )
          countObservedGet();
        return result;
      };
    },
    {
      channel: CHANNEL,
      hintKey: ACCESS_LOSS_HINT_KEY,
      summaryGetsKey: SUMMARY_GETS_KEY,
      summaryPath: caseId === undefined ? null : `/api/cases/${caseId}`,
      beginEvent: BEGIN_OBSERVATION_EVENT,
      beginOnHint,
      hideFromApp,
      includeQuery,
    },
  );
}

export async function beginCaseAccessLossObservation(page: Page) {
  await page.evaluate((event) => {
    window.dispatchEvent(new Event(event));
  }, BEGIN_OBSERVATION_EVENT);
}

export async function readCaseAccessLossObservation(page: Page) {
  return page.evaluate(
    ({ hintKey, summaryGetsKey }) => {
      const count = sessionStorage.getItem(summaryGetsKey);
      return {
        received: sessionStorage.getItem(hintKey) === "true",
        summaryGets: count === null ? null : Number(count),
      };
    },
    { hintKey: ACCESS_LOSS_HINT_KEY, summaryGetsKey: SUMMARY_GETS_KEY },
  );
}
