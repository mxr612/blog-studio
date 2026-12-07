const pad = (value: number) => String(value).padStart(2, "0");

const NAIVE_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;

/**
 * Parse an API-supplied date-time into an instant. Values carrying an offset
 * (`Z`, `+08:00`) are honoured as written; values without one are read as UTC.
 */
export function parseDateTime(value: string): Date {
  const text = value.trim();
  return new Date(
    NAIVE_DATE_TIME.test(text) ? `${text.replace(" ", "T")}Z` : text,
  );
}

/**
 * Format a stored instant (UTC ISO string) for a `datetime-local` input in the viewer's timezone.
 */
export function toDateTimeInputValue(
  value: string | null | undefined,
): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  ].join("T");
}

/**
 * Inverse of {@link toDateTimeInputValue}: read a `datetime-local` value as wall-clock
 * time and return a UTC ISO string, or null when empty/invalid.
 */
export function fromDateTimeInputValue(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}
