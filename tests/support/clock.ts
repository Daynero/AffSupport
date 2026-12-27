/**
 * Moves the clock of this process, and with it `now()` of the test databases, which ask `Date` for the time.
 * It goes on running from there, so rows still come one after another.
 */
const RealDate = globalThis.Date;

export function startClockAt(iso: string): void {
  const shift = RealDate.parse(iso) - RealDate.now();
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, self) =>
      Reflect.construct(target, args.length ? args : [target.now() + shift], self),
    apply: target => new target(target.now() + shift).toString(),
    get: (target, key) =>
      key === 'now' ? () => target.now() + shift : Reflect.get(target, key, target)
  });
}

export function restoreClock(): void {
  globalThis.Date = RealDate;
}
