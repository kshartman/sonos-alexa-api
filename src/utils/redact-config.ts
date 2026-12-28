const SECRET_KEY = /password|secret|token|apikey|voicerss|headers/i;
const REDACTED = '[redacted]';

/** Returns a copy of a configuration value with every secret replaced. */
export function redactConfig(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactConfig);
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) =>
      [key, entry && SECRET_KEY.test(key) ? REDACTED : redactConfig(entry)])
  );
}
