const EMAIL_IN_TEXT_REGEX =
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const PHONE_IN_TEXT_REGEX =
  /(?<![\d.])(?:\+\d[\d\s()-]{6,17}\d|\(?\d{3,5}\)?(?:[\s.-]\d{2,5}){1,3}|\d{10,15})(?![\d.])/g;

const SECRET_KEY_REGEX =
  /^(?:.*(?:password|secret|token|api[-_]?key|authorization|cookie)|pass|smtpPass)$/i;
const EMAIL_KEY_REGEX = /email/i;
const PHONE_KEY_REGEX = /(?:phone|mobile|whatsapp|tel)/i;

export function maskEmail(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0) {
    return "***";
  }

  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (!domain) {
    return "***";
  }

  if (local.length === 1) {
    return `*@${domain}`;
  }
  if (local.length === 2) {
    return `${local[0]}*@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

export function maskPhone(phone: string): string {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length <= 4) {
    return "****";
  }

  const prefix = trimmed.startsWith("+") ? "+" : "";
  return `${prefix}${"*".repeat(digits.length - 4)}${digits.slice(-4)}`;
}

export function maskTextPii(text: string): string {
  return text
    .replace(EMAIL_IN_TEXT_REGEX, (match) => maskEmail(match))
    .replace(PHONE_IN_TEXT_REGEX, (match) => {
      if (/^\d{4}[-/.]\d{2}[-/.]\d{2}$/.test(match)) {
        return match;
      }
      const digits = match.replace(/\D/g, "");
      const minDigits = match.startsWith("+") ? 8 : 10;
      if (digits.length < minDigits || digits.length > 15) {
        return match;
      }
      return maskPhone(match);
    });
}

function maskValue(
  value: unknown,
  seen: WeakSet<object>,
  keyHint?: string,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value === "string") {
    if (keyHint && SECRET_KEY_REGEX.test(keyHint)) {
      return value ? "[REDACTED]" : value;
    }
    if (keyHint && EMAIL_KEY_REGEX.test(keyHint)) {
      return value ? maskEmail(value) : value;
    }
    if (keyHint && PHONE_KEY_REGEX.test(keyHint)) {
      return value ? maskPhone(value) : value;
    }
    return maskTextPii(value);
  }

  if (typeof value !== "object") {
    if (keyHint && SECRET_KEY_REGEX.test(keyHint)) {
      return "[REDACTED]";
    }
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof RegExp) {
    return value.toString();
  }

  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: maskTextPii(value.message),
      ...(value.stack ? { stack: maskTextPii(value.stack) } : {}),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => maskValue(item, seen));
  }

  const masked: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    masked[key] = maskValue(entryValue, seen, key);
  }
  return masked;
}

export function maskObjectPii<T>(value: T): T {
  return maskValue(value, new WeakSet<object>()) as T;
}
