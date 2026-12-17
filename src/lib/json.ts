import { Prisma } from "@prisma/client";

export function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  if (value === undefined || value === null) {
    return {};
  }

  const seen = new WeakSet<object>();
  const serialized = JSON.stringify(value, (_key, item: unknown) => {
    if (item instanceof Error) {
      return {
        name: item.name,
        message: item.message,
        ...(item.stack ? { stack: item.stack } : {}),
      };
    }
    if (typeof item === "bigint") {
      return item.toString();
    }
    if (typeof item === "object" && item !== null) {
      if (seen.has(item)) {
        return "[Circular]";
      }
      seen.add(item);
    }
    return item;
  });

  if (serialized === undefined) {
    return {};
  }
  return JSON.parse(serialized) as Prisma.InputJsonValue;
}
