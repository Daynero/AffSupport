/** How a value of a payment reply (099) is read. Not part of the package's surface. */
export const int = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;
