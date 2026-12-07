import { isAppHidden, subscribeAppVisibility } from "./appVisibility";

/** Retry only incomplete index sources; hidden time does not consume the retry budget. */
export function pollSearchIndex<T>(
  read: () => Promise<T>,
  pending: (result: T) => boolean,
  publish: (result: T, retrying: boolean) => void,
  fail: (error: unknown) => void,
) {
  let active = true;
  let attempt = 0;
  let inFlight = false;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    if (!active || finished || inFlight || isAppHidden()) return;
    inFlight = true;
    try {
      const result = await read();
      if (!active) return;
      // Class indexes may need around 100 seconds on a cold workspace. Back off
      // to one request per five seconds and stop after 30 attempts (~133 seconds).
      const retrying = pending(result) && ++attempt < 30;
      finished = !retrying;
      publish(result, retrying);
      if (finished) unsubscribe();
      if (active && retrying && !isAppHidden()) timer = setTimeout(() => void run(), Math.min(500 * 2 ** (attempt - 1), 5000));
    } catch (error) {
      finished = true;
      unsubscribe();
      if (active) fail(error);
    } finally { inFlight = false; }
  };
  const unsubscribe = subscribeAppVisibility(() => {
    clearTimeout(timer);
    if (!isAppHidden()) void run();
  });
  void run();
  return () => { active = false; clearTimeout(timer); unsubscribe(); };
}
