import { Prisma, type PrismaClient } from "@prisma/client";

type RecordMap = Record<string, unknown>;

function matchWhere(row: RecordMap, where?: RecordMap): boolean {
  if (!where) return true;

  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;

    if (key === "OR" && Array.isArray(cond)) {
      if (!cond.some((sub) => matchWhere(row, sub as RecordMap))) return false;
      continue;
    }

    const rowVal = row[key];
    if (cond && typeof cond === "object" && !Array.isArray(cond)) {
      const obj = cond as RecordMap;
      if ("equals" in obj) {
        const expected = String(obj.equals ?? "");
        const actual = String(rowVal ?? "");
        const insensitive = obj.mode === "insensitive";
        if (
          insensitive
            ? actual.toLowerCase() !== expected.toLowerCase()
            : actual !== expected
        ) {
          return false;
        }
        continue;
      }
      if ("contains" in obj) {
        const needle = String(obj.contains ?? "");
        const actual = String(rowVal ?? "");
        const insensitive = obj.mode === "insensitive";
        if (
          insensitive
            ? !actual.toLowerCase().includes(needle.toLowerCase())
            : !actual.includes(needle)
        ) {
          return false;
        }
        continue;
      }
      if ("startsWith" in obj) {
        const prefix = String(obj.startsWith ?? "");
        const actual = String(rowVal ?? "");
        if (!actual.startsWith(prefix)) {
          return false;
        }
        continue;
      }
      if ("endsWith" in obj) {
        const suffix = String(obj.endsWith ?? "");
        const actual = String(rowVal ?? "");
        if (!actual.endsWith(suffix)) {
          return false;
        }
        continue;
      }
      if ("in" in obj && Array.isArray(obj.in)) {
        if (!obj.in.includes(rowVal)) return false;
        continue;
      }
    }

    if (rowVal !== cond) return false;
  }

  return true;
}

export function createInMemoryPrismaClient(): PrismaClient {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${seq++}`;

  const leads: RecordMap[] = [];
  const messages: RecordMap[] = [];
  const idempotencyKeys: RecordMap[] = [];
  const auditLogs: RecordMap[] = [];
  const deadLetterJobs: RecordMap[] = [];
  const humanFeedbacks: RecordMap[] = [];

  const removeMatching = (store: RecordMap[], where?: RecordMap) => {
    let count = 0;
    for (let i = store.length - 1; i >= 0; i -= 1) {
      if (matchWhere(store[i], where)) {
        store.splice(i, 1);
        count += 1;
      }
    }
    return { count };
  };

  const client: Record<string, unknown> = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(client),
    $disconnect: async () => undefined,
    idempotencyKey: {
      create: async ({ data }: { data: RecordMap }) => {
        if (idempotencyKeys.some((k) => k.key === data.key)) {
          throw new Prisma.PrismaClientKnownRequestError("Unique violation", {
            code: "P2002",
            clientVersion: "6.19.3",
          });
        }
        const rec: RecordMap = {
          leadId: null,
          responseSnapshot: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        idempotencyKeys.push(rec);
        return { ...rec };
      },
      findUnique: async ({ where }: { where: RecordMap }) =>
        idempotencyKeys.find((k) => matchWhere(k, where)) ?? null,
      findUniqueOrThrow: async ({ where }: { where: RecordMap }) => {
        const found = idempotencyKeys.find((k) => matchWhere(k, where));
        if (!found) throw new Error("IdempotencyKey not found");
        return found;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: RecordMap;
        data: RecordMap;
      }) => {
        let count = 0;
        for (const k of idempotencyKeys) {
          if (matchWhere(k, where)) {
            Object.assign(k, data, { updatedAt: new Date() });
            count += 1;
          }
        }
        return { count };
      },
      update: async ({
        where,
        data,
      }: {
        where: RecordMap;
        data: RecordMap;
      }) => {
        const k = idempotencyKeys.find((item) => matchWhere(item, where));
        if (!k) throw new Error("IdempotencyKey not found");
        Object.assign(k, data, { updatedAt: new Date() });
        return { ...k };
      },
      deleteMany: async ({ where }: { where?: RecordMap } = {}) =>
        removeMatching(idempotencyKeys, where),
    },
    lead: {
      findFirst: async ({ where }: { where?: RecordMap }) =>
        leads.find((l) => matchWhere(l, where)) ?? null,
      findMany: async ({ where }: { where?: RecordMap } = {}) =>
        leads.filter((l) => matchWhere(l, where)),
      findUnique: async ({
        where,
        include,
      }: {
        where: RecordMap;
        include?: { messages?: boolean };
      }) => {
        const l = leads.find((item) => matchWhere(item, where)) ?? null;
        if (!l) return null;
        if (include?.messages) {
          return {
            ...l,
            messages: messages.filter((m) => m.leadId === l.id),
          };
        }
        return { ...l };
      },
      create: async ({ data }: { data: RecordMap }) => {
        const rec: RecordMap = {
          id: nextId("lead"),
          fullName: null,
          email: null,
          phone: null,
          instagramHandle: null,
          companyName: null,
          location: null,
          extractedData: null,
          score: null,
          scoreReason: null,
          confidence: null,
          signalsUsed: null,
          owner: null,
          automatedMessagesCount: 0,
          clarificationRound: 0,
          optedOut: false,
          needsHumanReview: false,
          handoverReason: null,
          bookingChannel: null,
          bookingSlot: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        leads.push(rec);
        return { ...rec };
      },
      update: async ({
        where,
        data,
      }: {
        where: RecordMap;
        data: RecordMap;
      }) => {
        const l = leads.find((item) => matchWhere(item, where));
        if (!l) throw new Error("Lead not found");
        for (const [k, v] of Object.entries(data)) {
          if (
            v &&
            typeof v === "object" &&
            !Array.isArray(v) &&
            "increment" in (v as RecordMap)
          ) {
            l[k] = Number(l[k] ?? 0) + Number((v as RecordMap).increment);
          } else {
            l[k] = v;
          }
        }
        l.updatedAt = new Date();
        return { ...l };
      },
      deleteMany: async ({ where }: { where?: RecordMap } = {}) =>
        removeMatching(leads, where),
    },
    leadMessage: {
      create: async ({ data }: { data: RecordMap }) => {
        const rec: RecordMap = {
          id: nextId("msg"),
          createdAt: new Date(),
          ...data,
        };
        messages.push(rec);
        return { ...rec };
      },
      findMany: async ({ where }: { where?: RecordMap }) =>
        messages.filter((m) => matchWhere(m, where)),
      deleteMany: async ({ where }: { where?: RecordMap } = {}) =>
        removeMatching(messages, where),
    },
    auditLog: {
      create: async ({ data }: { data: RecordMap }) => {
        const rec: RecordMap = {
          id: nextId("aud"),
          createdAt: new Date(),
          ...data,
        };
        auditLogs.push(rec);
        return { ...rec };
      },
      findMany: async ({ where }: { where?: RecordMap }) =>
        auditLogs.filter((a) => matchWhere(a, where)),
      deleteMany: async ({ where }: { where?: RecordMap } = {}) =>
        removeMatching(auditLogs, where),
    },
    deadLetterJob: {
      create: async ({ data }: { data: RecordMap }) => {
        const rec: RecordMap = {
          id: nextId("dlq"),
          retryCount: 0,
          createdAt: new Date(),
          lastTriedAt: null,
          ...data,
        };
        deadLetterJobs.push(rec);
        return { ...rec };
      },
      deleteMany: async ({ where }: { where?: RecordMap } = {}) =>
        removeMatching(deadLetterJobs, where),
    },
    humanFeedback: {
      deleteMany: async ({ where }: { where?: RecordMap } = {}) =>
        removeMatching(humanFeedbacks, where),
    },
  };

  return client as unknown as PrismaClient;
}
